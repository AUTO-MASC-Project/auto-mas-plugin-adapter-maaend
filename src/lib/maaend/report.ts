import type { AdapterTaskEvent, RunResult } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import type { NativeObservation } from '@auto-mas/plugin-sdk/server/native-program'
import { normalizeName } from './resources.ts'

/** What the run needs to know besides the log: names to map, and which details the account wants back. */
export type ReportOptions = {
  /** Display name (normalized) to MaaEnd task name, so events and daily records use stable ids. */
  taskNames?: Map<string, string>
  /** Task names whose drops count as protocol space materials. */
  inventoryTasks?: ReadonlySet<string>
  /** Upstream i18n text MaaEnd prints when colour matching fails (filters or HDR). */
  colorMatchFailed?: string
  /** Upstream i18n label of the account switch task. */
  accountSwitch?: string
  inventory?: boolean
  statistics?: boolean
  pushLogMode?: string
  notes?: string[]
  task?: (event: AdapterTaskEvent) => void
}

type TaskRecord = { name: string; label: string; status: 'started' | 'completed' | 'failed'; at: string }

const ignoredFailures = new Set(['停止任务', '⛔ 结束进程', '__MXU_KILLPROC__', 'StopTask'])
const noTasks = ['没有可以启动的任务', '没有启用的任务', '没有可执行任务', '没有可执行的任务']
const gainTitles = ['获得以下物品：', '獲得以下物品：', 'Gained items:', '獲得したアイテム：', '획득한 아이템:']
const scanTitles = ['识别到以下物品：', '識別到以下物品：', 'Found items:', '認識したアイテム：', '인식한 아이템:']
const pullFields: [string, string, RegExp, RegExp][] = [
  ['resource', '资源折算', /"ResourcePulls"\s*:\s*(\d+)/u, /资源折算[：:]\s*(\d+)\s*抽/u],
  ['carry', '可留到下版本的券', /"CarryToNextPulls"\s*:\s*(\d+)/u, /可留到下版本的券[：:]\s*(\d+)\s*抽/u],
  ['nextShop', '下版本商店', /"NextPoolShopPulls"\s*:\s*(\d+)/u, /下版本商店[：:]\s*(\d+)\s*抽/u],
  ['nextSignin', '下版本签到', /"NextPoolSigninPulls"\s*:\s*(\d+)/u, /下版本签到[：:]\s*(\d+)\s*抽/u],
  ['current', '当前池可用', /"CurrentPoolTotal"\s*:\s*(\d+)/u, /当前池可用[：:]\s*(\d+)\s*抽/u],
  ['next', '下版本池子总计', /"NextPoolTotal"\s*:\s*(\d+)/u, /下版本池子总计[：:]\s*(\d+)\s*抽/u],
]

const plain = (line: string) => line.replace(/<[^>]*>/gu, '').replace(/&(lt|gt|amp|quot|#39);/gu, (_, name: string) =>
  ({ lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" })[name] ?? '').trim()
const stamp = (text: string) => /^\[([^\]]+)\]\s*/u.exec(text)

function gainItems(text: string): [string, number][] | undefined {
  const items: [string, number][] = []
  for (const part of text.replace(/^本次获得：/u, '').split(/[、，；;]|,(?![0-9]{3}(?:[,\s]|$))/u)) {
    if (!part.trim()) continue
    const match = /^(?<name>[^、，,；;×]+?)\s*×\s*(?<count>\d+(?:,\d{3})*)$/u.exec(part.trim())
    if (!match) return undefined
    items.push([match.groups!.name, Number(match.groups!.count.replaceAll(',', ''))])
  }
  return items.length ? items : undefined
}

/**
 * Follows one MaaEnd run the way the original's check_log and log_box do: task start and end lines from stdout,
 * fatal markers from either stream, and the statistics the original pushes (materials, essence filtering, pull counts).
 */
export function maaEndReport(options: ReportOptions = {}) {
  const pending = new Map<string, number>()
  const records: TaskRecord[] = []
  const failed: string[] = []
  const completedNames = new Set<string>()
  const gains = new Map<string, [number, number]>()
  const upstream: string[] = []
  const matrix = new Map<string, string>()
  let matrixPending = new Map<string, string>()
  let matrixSkill = ''
  let matrixFlow = false
  let matrixLocked = 0
  const pulls = new Map<string, number>()
  let current = ''
  let inInventory = false
  let gainSection = false
  let completed = 0
  let terminal = false
  let fatal: string | undefined

  const taskId = (label: string) => options.taskNames?.get(normalizeName(label)) ?? label
  const event = (label: string, status: TaskRecord['status'], at: string) => {
    const id = taskId(label)
    records.push({ name: id, label, status, at })
    try { options.task?.({ id: `maaend:${id}`.slice(0, 200), label: label.slice(0, 200), status }) } catch { /* the host drops invalid events */ }
  }

  function fatalMarker(text: string) {
    if (text.includes('资源加载失败')) return 'MaaEnd 资源加载失败'
    if (noTasks.some(message => text.includes(message))) return 'MaaEnd 没有可执行任务，请检查任务配置'
    if (text.includes('快捷键开始任务：失败') || text.includes('任务启动失败')) return 'MaaEnd 任务启动失败'
    if (/resolution check failed/iu.test(text)) return '游戏分辨率设置错误，请重设分辨率比例为16:9'
    if (options.colorMatchFailed && text.includes(options.colorMatchFailed)) return 'MaaEnd 颜色识别失败，请关闭滤镜或 HDR'
    return undefined
  }

  function statistics(text: string) {
    if (/任务(?:开始|完成|失败)[:：]/u.test(text)) { matrixPending = new Map(); matrixSkill = ''; return }
    const skill = /OCR到技能[:：]\s*(.+)/u.exec(text)
    if (skill) { matrixSkill = skill[1].trim(); return }
    const weapon = /匹配到武器[:：]\s*(.+)/u.exec(text)
    const rule = /扩展规则命中并锁定[:：]\s*(.+)/u.exec(text)
    if (matrixSkill && (weapon || rule)) {
      matrixPending.set(matrixSkill, weapon ? weapon[1].trim() : `扩展规则：${rule![1].trim()}`)
      matrixSkill = ''
      return
    }
    if (text.includes('未匹配到目标技能组合') || text.includes('扩展规则命中（不操作）')) { matrixSkill = ''; return }
    const done = /筛选完成[！!]\s*(?:共[历遍]+物品[:：]\s*\d+[，,]\s*)?确认锁定物品[:：]\s*(\d+)/u.exec(text)
    if (done) {
      matrixFlow = true
      const locked = Number(done[1])
      matrixLocked += locked
      if (locked > 0) for (const [key, value] of matrixPending) matrix.set(key, value)
      matrixPending = new Map()
      matrixSkill = ''
    }
    for (const [key, , json, chinese] of pullFields) {
      const match = json.exec(text) ?? chinese.exec(text)
      if (match) pulls.set(key, Number(match[1]))
    }
  }

  function inventory(text: string) {
    if (!inInventory) return
    if (scanTitles.some(title => text.includes(title))) { gainSection = false; return }
    const title = gainTitles.find(item => text.includes(item))
    let body = text
    if (title) { gainSection = true; body = text.split(title, 2)[1].trim() }
    else if (/(?:目标.*(?:不足|满足|达标|切换)|理智.*不足|扫描.*失败)/u.test(text)) {
      gainSection = false
      if (upstream.length < 50 && !upstream.includes(text)) upstream.push(text)
      return
    } else if (!/×\s*\d+/u.test(text)) { gainSection = false; return }
    if (!gainSection || !body) return
    for (const [name, count] of gainItems(body) ?? []) {
      const total = gains.get(name) ?? [0, 0]
      gains.set(name, [total[0] + count, total[1] + 1])
    }
  }

  const observation: NativeObservation = {
    consume(line, source) {
      const text = plain(line)
      if (/kind:\s*tasks-completed\s*$/u.test(text)) terminal = true
      fatal ??= fatalMarker(text)
      if (source === 'file') return
      const head = stamp(text)
      const body = head ? text.slice(head[0].length) : text
      const at = head?.[1] ?? new Date().toISOString()
      statistics(body)
      const match = /任务(开始|完成|失败)[:：]\s*(.+?)\s*$/u.exec(body)
      if (!match) { inventory(body); return }
      const [, action, label] = match
      const count = pending.get(label) ?? 0
      if (action === '开始') {
        pending.set(label, count + 1)
        current = label
        inInventory = !!options.inventoryTasks?.has(taskId(label))
        gainSection = false
        event(label, 'started', at)
        return
      }
      inInventory = false
      gainSection = false
      if (count === 1) pending.delete(label)
      else if (count > 1) pending.set(label, count - 1)
      if (action === '完成') {
        if (count) { completed++; completedNames.add(taskId(label)) }
        event(label, 'completed', at)
      } else {
        if (options.accountSwitch && label === options.accountSwitch) fatal ??= 'MaaEnd 账号切换失败'
        if (!ignoredFailures.has(label) && !failed.includes(label)) failed.push(label)
        event(label, 'failed', at)
      }
      if (current === label) current = ''
    },
    get complete() { return terminal || fatal !== undefined },
    finish(processError) {
      if (fatal) throw new Error(fatal)
      if (processError) throw processError
      if (failed.length) throw new Error(`MaaEnd 部分任务执行失败：${failed.join('、')}`)
      if (pending.size) throw new Error(`MaaEnd 未报告以下任务的完成结果：${[...pending.keys()].join('、')}`)
      if (!terminal || !completed) throw new Error('MaaEnd 未加载任何任务或未报告队列结束')
    },
  }

  function result(error?: unknown): RunResult {
    const sections: RunResult['sections'] = []
    const mode = options.pushLogMode ?? '汇总'
    const statusLabel = { started: '未完成', completed: '✅ 成功', failed: '❌ 失败' } as const
    const finals = new Map<string, TaskRecord>()
    for (const record of records) finals.set(record.label, record)
    if (mode === '逐条' && records.length) {
      sections.push({ title: '任务节点', rows: records.filter(item => item.status !== 'started').slice(-200)
        .map(item => ({ label: item.at.slice(0, 100), value: `${statusLabel[item.status]}: ${item.label}`.slice(0, 500) })) })
    } else if (mode === '汇总' && finals.size) {
      const grouped = new Map<string, string[]>()
      for (const item of finals.values()) grouped.set(statusLabel[item.status], [...grouped.get(statusLabel[item.status]) ?? [], item.label])
      sections.push({ title: '任务结果', rows: [...grouped].map(([label, names]) => ({ label, value: names.join('、').slice(0, 500) })) })
    }
    if (options.inventory && (gains.size || upstream.length)) {
      sections.push({ title: '协议空间材料', rows: [
        ...[...gains].slice(0, 150).map(([name, [count, times]]) => ({ label: name.slice(0, 100), value: `×${count}（${times} 次）` })),
        ...upstream.slice(0, 50).map(text => ({ label: '上游报告', value: text.slice(0, 500) })),
      ] })
    }
    if (options.statistics) {
      if (matrixFlow) {
        sections.push({ title: '基质筛选', rows: matrixLocked
          ? [{ label: '锁定数量', value: matrixLocked }, ...[...matrix].slice(0, 150).map(([skill, target]) => ({ label: skill.slice(0, 100), value: target.slice(0, 500) }))]
          : [{ label: '锁定数量', value: 0 }] })
      }
      if (pullFields.every(([key]) => pulls.has(key))) {
        sections.push({ title: '抽数统计', rows: pullFields.map(([key, label]) => ({ label, value: `${pulls.get(key)} 抽` })) })
      }
    }
    if (options.notes?.length) sections.push({ title: '运行前调整', rows: options.notes.slice(0, 50).map(note => ({ label: '说明', value: note.slice(0, 500) })) })
    const done = [...finals.values()].filter(item => item.status === 'completed').length
    const summary = error ? (error instanceof Error ? error.message : String(error)).slice(0, 1000)
      : `MaaEnd 已完成 ${done} 项任务`
    return { outcome: error ? 'failed' : 'completed', summary, fields: { 完成任务: done, 失败任务: failed.length }, sections: sections.slice(0, 20) }
  }

  return { observation, result, completedNames }
}
