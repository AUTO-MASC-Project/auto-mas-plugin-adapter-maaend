import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { gameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import type { OptionContext, OptionSourceSpec } from '@auto-mas/plugin-sdk/server/option-sources'
import { loadProject } from '../../shared/maa/project.ts'
import type { RunOptions } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { releaseUpdater, type InstallationProvider, type InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import { compareMirrorVersions, hostMirrorPlatform } from '@auto-mas/plugin-sdk/server/mirrorchyan'
import { assertWindowsProgramIdle, closeRunningPrograms, existingPath, runObservedProcess, windowsOnly, type NativeObservation } from '@auto-mas/plugin-sdk/server/native-program'
import { nativeConfigurationComponents, readNativeConfigurationFile } from '@auto-mas/plugin-sdk/server/native-config'
import { errorText, runLogger, type RunLogger } from '@auto-mas/plugin-sdk/server/logging'
import { gameScriptFields, quickAccountFields, noticeAccountFields, scriptSections, accountSections, gameSettings, accountSettings, validateAccountSettings, validateGameSettings } from '../maaend/settings.ts'
import { maaEndClock } from '../maaend/constants.ts'
import { maaEndFromLegacy, maaEndPlanFromLegacy } from '../maaend/legacy.ts'
import { loadResources } from '../maaend/resources.ts'
import { overlayConfig } from '../maaend/overlay.ts'
import { maaEndReport } from '../maaend/report.ts'
import { bundleFailedFor, completedToday, noteBundle, recordCompleted, resourceOptionNames, resourceOptions, runtime, saveLogBundle } from '../maaend/runtime.ts'

type Program = Pick<InstallationSnapshot, 'path'> | undefined

/** MaaEnd.exe and the installation folder of the script program the script runs (`script.installation`). */
export async function maaEndProgram(installation: Program) {
  if (!installation?.path) throw new Error('请选择 MaaEnd（在「脚本程序」页登记）')
  return { command: await existingPath(join(installation.path, 'MaaEnd.exe'), 'MaaEnd.exe'), installRoot: installation.path }
}

export const maaEndKind = 'maaend'

/** MaaEnd 脚本程序类型：版本、Mirror酱资源和 GitHub 仓库都来自安装目录的 interface.json。 */
export const maaEndProvider: InstallationProvider = {
  label: 'MaaEnd', pathKind: 'directory', pathHint: '包含 MaaEnd.exe 的 MaaEnd 安装目录。',
  async inspect(path) {
    const exe = await stat(join(path, 'MaaEnd.exe')).catch(() => undefined)
    if (!exe?.isFile()) throw new Error('目录中没有 MaaEnd.exe')
    const project = await loadProject(join(path, 'interface.json'), { confined: true }).catch(() => undefined)
    return { version: project?.version, name: 'MaaEnd' }
  },
  catalog: [{ id: 'maaend', label: 'MaaEnd', description: '终末地小助手',
    mirrorchyan: { rid: 'MaaEnd', platform: hostMirrorPlatform() },
    github: { repository: 'MaaEnd/MaaEnd', asset: name => /win/iu.test(name) && /x64|x86[_-]64|amd64/iu.test(name) && /\.zip$/iu.test(name) } }],
  updater: releaseUpdater({
    async mirrorchyan(installation) {
      const { rid } = await interfaceMeta(installation.path)
      return { rid: rid ?? 'MaaEnd', platform: hostMirrorPlatform() }
    },
    async github(installation) {
      const slug = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/iu.exec((await interfaceMeta(installation.path)).github ?? '')?.[1]
      return slug ? { repository: slug, asset: name => /win/iu.test(name) && /x64|x86[_-]64|amd64/iu.test(name) && /\.zip$/iu.test(name) } : undefined
    },
    compareVersions: compareMirrorVersions,
    // MXU's own settings, instances and logs.
    preserve: ['config', 'debug', 'cache'],
    async install(installation, artifact, context) {
      await assertWindowsProgramIdle(join(installation.path, 'MaaEnd.exe'), context.signal)
      await context.installArchive(artifact.file, artifact.type)
    },
  }),
}

async function interfaceMeta(root: string) {
  const document = object(JSON.parse((await readFile(join(root, 'interface.json'), 'utf8').catch(() => '{}')).replace(/^\uFEFF/u, '') || '{}'))
  const value = (key: string) => typeof document?.[key] === 'string' && (document[key] as string).trim() ? (document[key] as string).trim() : undefined
  return { rid: value('mirrorchyan_rid'), github: value('github') }
}

const configuration = (root: string) => ({ directory: join(root, 'config'), file: 'mxu-MaaEnd.json' })

export async function maaEndNativeConfiguration(_config: Input, _input: Input, installation?: InstallationSnapshot) {
  const { command, installRoot: root } = await maaEndProgram(installation)
  return { root, ...configuration(root), command }
}

function object(value: unknown): Input | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
}

function decodeInstances(raw: string) {
  const config = object(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  if (!config || !Array.isArray(config.instances)) throw new Error('MaaEnd 原生配置缺少实例列表')
  const names = new Set<string>()
  const instances = config.instances.map(value => {
    const item = object(value)
    const name = item?.name
    if (!item || typeof name !== 'string' || !name.trim() || /[\u0000-\u001f]/u.test(name)) throw new Error('MaaEnd 实例名称无效')
    if (names.has(name)) throw new Error(`MaaEnd 实例名称重复：${name}`)
    names.add(name)
    const { customName } = item
    const label = typeof customName === 'string' && customName.trim() ? `${customName}（${name}）` : name
    return { value: name, label, item }
  })
  return { config, instances }
}

async function savedInstances(root: string) {
  try { return decodeInstances(await readNativeConfigurationFile({ root, ...configuration(root) })).instances }
  catch (error) { throw new Error('无法读取 MaaEnd 原生配置。请先在 MaaEnd 中建立实例并保存。', { cause: error }) }
}

function nativeTasks(raw: string, name: unknown) {
  const { config, instances } = decodeInstances(raw)
  const item = instances.find(instance => instance.value === name)?.item
  if (!item || !Array.isArray(item.tasks) || item.tasks.length > 1000) throw new Error('所选 MaaEnd 实例的任务列表无法读取')
  const controller = typeof item.controllerName === 'string' && item.controllerName ? item.controllerName : undefined
  const tasks = item.tasks.map((value, index) => {
    const task = object(value)
    if (!task || typeof task.taskName !== 'string' || !task.taskName.trim() || typeof task.enabled !== 'boolean') {
      throw new Error('MaaEnd 原生任务格式无效')
    }
    return { task, index, enabled: task.enabled, label: displayName(task.customName) ?? displayName(task.taskName)! }
  })
  const revision = createHash('sha256').update(JSON.stringify([name, raw])).digest('hex')
  return { config, controller, tasks, revision }
}

export function maaEndTaskChoices(raw: string, name: string) {
  const { tasks, revision } = nativeTasks(raw, name)
  return tasks.map(({ index, label, enabled }) => ({
    value: `${revision}:${index}`, label: `${index + 1}. ${label} · ${enabled ? '已启用' : '已停用'}`,
  }))
}

export function updateMaaEndTask(raw: string, input: Input) {
  const { config, controller, tasks, revision } = nativeTasks(raw, input.instance)
  if (input.taskEnabled !== 'on' && input.taskEnabled !== 'off') throw new Error('请选择 MaaEnd 任务的新状态')
  const selected = input.taskSelections ?? (input.task === undefined ? [] : [input.task])
  if (!Array.isArray(selected) || !selected.length) throw new Error('请选择要修改的 MaaEnd 任务')
  if (selected.length > tasks.length || new Set(selected).size !== selected.length) throw new Error('请选择不同的任务')
  const entries = selected.map(value => {
    const choice = typeof value === 'string' && /^([a-f0-9]{64}):(0|[1-9]\d{0,3})$/u.exec(value)
    if (!choice || choice[1] !== revision) throw new Error('MaaEnd 原生任务已变化，请刷新后保存')
    const entry = tasks[Number(choice[2])]
    if (!entry) throw new Error('所选 MaaEnd 原生任务不存在')
    return entry
  })
  const enabled = input.taskEnabled === 'on'
  for (const { task } of entries) {
    task.enabled = enabled
    if (controller) task.enabledByController = { ...object(task.enabledByController), [controller]: enabled }
  }
  return JSON.stringify(config, null, 2) + '\n'
}

export async function maaEndInstances(installRoot: string) {
  return (await savedInstances(installRoot)).map(({ value, label }) => ({ value, label }))
}

async function savedInstance(root: string, name: unknown) {
  const found = (await savedInstances(root)).find(item => item.value === name)
  if (!found) throw new Error('所选 MaaEnd 实例不存在，请在 MaaEnd 中确认实例名称')
  return found
}

export async function maaEndLaunch(installation: Program, config: Input, account: Input) {
  const { command, installRoot: cwd } = await maaEndProgram(installation)
  const selected = await savedInstance(cwd, account.instance || config.instance)
  return { command, cwd, args: ['--autostart', `--instance=${selected.value}`, '--quit-after-run'], instance: selected.value }
}

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const scheduleTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
const displayName = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 180) : undefined

// MXU SavedTask / SavedInstance / SchedulePolicy. Show recorded values only; a changed shape makes the preview unavailable.
export async function maaEndNativePlan(installation: Program, config: Input, instance?: string) {
  const { installRoot } = await maaEndProgram(installation)
  const { item, label } = await savedInstance(installRoot, instance || config.instance)
  if (!Array.isArray(item.tasks) || item.tasks.length > 1000) throw new Error('MaaEnd 实例任务列表格式无效')
  const policies = item.schedulePolicies ?? []
  if (!Array.isArray(policies) || policies.length > 1000) throw new Error('MaaEnd 实例定时策略格式无效')
  let project: Awaited<ReturnType<typeof loadProject>> | undefined
  try { project = await loadProject(join(installRoot, 'interface.json'), { confined: true }) }
  catch {
    // Instance tasks remain recognizable by their saved task names when the release catalog is unavailable.
  }
  const titles = new Map(project?.tasks.map(task => [task.name, project?.translate(task.label, task.name)]))
  const controller = typeof item.controllerName === 'string' ? item.controllerName : undefined
  const tasks = item.tasks.map((value, index) => {
    const task = object(value)
    if (!task || typeof task.taskName !== 'string' || !task.taskName.trim() || typeof task.enabled !== 'boolean') {
      throw new Error(`MaaEnd 第 ${index + 1} 项原生任务格式无效`)
    }
    const choices = object(task.enabledByController)
    const selected = controller && choices && Object.hasOwn(choices, controller) ? choices[controller] : undefined
    if (selected !== undefined && typeof selected !== 'boolean') throw new Error(`MaaEnd 第 ${index + 1} 项任务勾选状态无效`)
    return {
      instance: label, type: `任务 ${index + 1}`, name: displayName(task.customName) ?? displayName(titles.get(task.taskName)) ?? displayName(task.taskName),
      status: task.enabled ? '已勾选' : '未勾选', details: controller,
    }
  })
  const schedules = policies.map((value, index) => {
    const policy = object(value)
    const name = displayName(policy?.name)
    if (!policy || !name || typeof policy.enabled !== 'boolean' || !Array.isArray(policy.weekdays)
      || !policy.weekdays.every(day => Number.isInteger(day) && day >= 0 && day < weekdays.length)
      || !Array.isArray(policy.times) || !policy.times.every(time => typeof time === 'string' && scheduleTime.test(time))) {
      throw new Error(`MaaEnd 第 ${index + 1} 项定时策略格式无效`)
    }
    const details = [policy.weekdays.map(day => weekdays[day]).join('、'), policy.times.join('、')].filter(Boolean).join(' · ')
    return { instance: label, type: '定时策略', name, status: policy.enabled ? '已启用' : '已停用', details }
  })
  const notes = !project && tasks.length ? [{ instance: label, type: '任务目录', name: '使用保存的任务名称', status: '目录不可读' }] : []
  return [...notes, ...tasks, ...schedules]
}

export function maaEndObservation(): NativeObservation {
  const tasks = new Map<string, number>()
  let completed = 0
  let terminal = false
  let failure: string | undefined
  return {
    consume(line, source) {
      if (/kind:\s*tasks-completed\s*$/u.test(line)) terminal = true
      if (/没有(?:可以启动|启用|可执行)的?任务|任务启动失败|资源加载失败|resolution check failed/iu.test(line)) {
        failure ??= line.slice(0, 400)
      }
      if (source === 'file') return
      const match = /任务(开始|完成|失败)[:：]\s*(.+?)\s*$/u.exec(line)
      if (!match) return
      const [, action, name] = match
      const pending = tasks.get(name) ?? 0
      if (action === '开始') tasks.set(name, pending + 1)
      if (action === '完成' && pending) {
        if (pending === 1) tasks.delete(name)
        else tasks.set(name, pending - 1)
        completed++
      }
      if (action === '失败') failure ??= `MaaEnd 任务失败：${name}`
    },
    get complete() { return terminal || failure !== undefined },
    finish(processError) {
      if (failure) throw new Error(failure)
      if (processError) throw processError
      if (tasks.size) throw new Error(`MaaEnd 未报告以下任务的完成结果：${[...tasks.keys()].join('、')}`)
      if (!terminal || !completed) throw new Error('MaaEnd 未报告本轮任务结果或队列结束')
    },
  }
}

const installRoot = async ({ installation }: OptionContext) => (await maaEndProgram(installation)).installRoot
const nativeFile = async (context: OptionContext) => {
  const { directory, file } = configuration(await installRoot(context))
  return join(directory, file)
}
const instanceName = ({ config }: OptionContext) => typeof config.instance === 'string' ? config.instance : ''
const optionSourceNames = resourceOptionNames.map(name => `maaend.opt.${name}`)

/** Option sources (docs/contracts/options.md §3.2): instances and tasks from the MaaEnd configuration, option lists from interface.json. */
const optionSources: Record<string, OptionSourceSpec> = {
  'maaend.instances': {
    cache: { key: installRoot, watch: async context => [await nativeFile(context)] },
    resolve: async context => maaEndInstances(await installRoot(context)),
  },
  'maaend.native.tasks': {
    cache: { key: async context => JSON.stringify([await installRoot(context), instanceName(context)]), watch: async context => [await nativeFile(context)] },
    async resolve(context) {
      const root = await installRoot(context)
      return maaEndTaskChoices(await readNativeConfigurationFile({ root, ...configuration(root) }), instanceName(context))
    },
  },
  ...Object.fromEntries(resourceOptionNames.map(name => [`maaend.opt.${name}`, {
    localFormat: true,
    cache: { key: installRoot, watch: async context => [join(await installRoot(context), 'interface.json')] },
    resolve: async context => resourceOptions(await installRoot(context), name),
  } satisfies OptionSourceSpec])),
}

/** Changes left by a crashed run are undone only while no MaaEnd of that installation is running. */
async function maaEndIdle(files: string[]): Promise<true | string> {
  for (const root of new Set(files.map(file => dirname(dirname(file))))) {
    try { await assertWindowsProgramIdle(join(root, 'MaaEnd.exe'), AbortSignal.timeout(10_000)) }
    catch (error) { return error instanceof Error ? error.message : String(error) }
  }
  return true
}

/** MaaEnd starts the game through its launcher only, by the full path of `Launcher.exe`. */
function gameLauncher({ target }: RunOptions, logger: RunLogger) {
  if (target?.kind !== 'pc') return undefined
  const { executable = '' } = target.game
  const launcher = isAbsolute(executable) && /[\\/]launcher\.exe$/iu.test(executable) ? executable : undefined
  if (!launcher) logger.warn('所选游戏配置的启动程序不是 Launcher.exe，沿用 MaaEnd 自己的启动器设置')
  if (target.game.args.length) logger.warn('MaaEnd 不接收游戏启动参数，游戏配置中的参数未使用')
  return launcher
}

export const maaend: AdapterSpec = {
  id: 'maaend', title: '明日方舟：终末地 · MaaEnd', group: '游戏专项', supports: windowsOnly,
  description: '运行已在 MaaEnd 中建好的原生实例。所选实例是模板：账号里填写的任务开关、区服与任务选项在运行时逐项覆盖实例，留空的项沿用实例，结束后还原；游戏、控制器与登录账号沿用实例的设置。选择模拟器时 MASuzuran 只负责启动并占用该设备，MaaEnd 仍按实例自己的设备设置连接，两者须指向同一设备；选择桌面游戏时游戏由 MaaEnd 按自身配置的路径启动，游戏配置应指向同一个游戏，仅用于互斥和结束后的关闭。',
  scriptFields: [{ key: 'instance', label: '默认 MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'installationId', required: true }, ...gameScriptFields],
  scriptSections,
  accountFields: [{ key: 'instance', label: 'MaaEnd 实例覆盖（可选）', level: 3, kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId' }, ...quickAccountFields, ...noticeAccountFields],
  accountSections,
  runDefaults: { attempts: 3, idleMinutes: 10 },
  isolation: { mode: 'managed', idle: maaEndIdle },
  installation: { kinds: [maaEndKind], required: true },
  targets: { supports: [{ kind: 'emulator' }, { kind: 'pc', launch: 'script' }, { kind: 'other' }], games: ['endfield'], desktopSession: true },
  exceptions: [{
    kind: 'isolation.tool-state',
    summary: '开启「失败时保存日志包」后，运行期间临时打开 MaaEnd 的「启动时清理日志」，MaaEnd 启动时会清掉此前的日志；上次打包失败时改为关闭，保留未保存的日志。运行结束后该开关恢复原值。',
    reason: '与原版 AUTO-MAS 一致：每次尝试的日志包只应包含这一轮的日志，MaaEnd 只提供启动时整体清理日志的开关。',
    scope: ['mxu-MaaEnd.json#settings.autoClearLogsOnLaunch'],
  }, {
    kind: 'target.self-launch',
    summary: 'PC 版游戏由 MaaEnd 的「启动游戏」前置任务经启动器启动。MASuzuran 把游戏配置中 Launcher.exe 的路径交给它，启动参数无法交接',
    reason: 'MaaEnd 的 LaunchGamePC 前置任务在启动时设置区服、HDR 和分辨率并绑定窗口，宿主直接启动会绕过这些设置',
    scope: ['pc'],
  }, {
    kind: 'option.local-format',
    summary: '服务器、危境预演、领取方式、基质地点、目标武器和采集路线的下拉选项读取 MaaEnd interface.json 中 MaaEnd 专有的选项名',
    reason: '这些选项名是 MaaEnd 自己的约定而非 ProjectInterface 的公开格式，MaaEnd 更新改名后可能读不出来，此时沿用上次读到的选项',
    scope: optionSourceNames,
  }],
  optionSources,
  gameClock: maaEndClock,
  fromLegacy: maaEndFromLegacy,
  plans: { fromLegacy: maaEndPlanFromLegacy },
  detailComponents: script => [{
    type: 'table', title: 'MaaEnd 原生任务计划', query: 'maaend.native.plan', queryInput: { scriptId: script.id },
    fixed: { scriptId: script.id }, initial: { instance: (script.adapterConfig as Input | undefined)?.instance }, submitLabel: '查看实例计划',
    fields: [{ key: 'instance', label: 'MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId' }],
    columns: [{ key: 'instance', label: '实例' }, { key: 'type', label: '计划项' }, { key: 'name', label: '名称' },
      { key: 'status', label: '已保存状态' }, { key: 'details', label: '控制器或执行时间' }],
  }, {
    type: 'form', title: '编辑 MaaEnd 原生任务', action: 'maaend.native.edit', fixed: { scriptId: script.id },
    initial: { instance: (script.adapterConfig as Input | undefined)?.instance }, submitLabel: '保存原生任务状态',
    fields: [
      { key: 'instance', label: '要编辑的 MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId', required: true },
      { key: 'taskSelections', label: '实例中的任务', kind: 'multiselect', ordered: false,
        source: 'maaend.native.tasks', sourceBy: 'instance', sourceInputs: ['scriptId'], required: true },
      { key: 'taskEnabled', label: '当前控制器的任务状态', kind: 'select', required: true,
        options: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }] },
      { key: 'confirmed', label: '确认修改此原生实例', kind: 'boolean', hint: '使用该实例的账号下次运行时会采用此设置。' },
    ],
  }, ...nativeConfigurationComponents('maaend', script)],
  prepare: async (input, _previous, context) => {
    const launch = await maaEndLaunch(context?.installation, input, {})
    validateGameSettings(gameSettings(input))
    return { ...input, instance: launch.instance }
  },
  async validateAccount(_script, config) { validateAccountSettings(accountSettings(config)) },
  async validateRun(script) {
    await maaEndLaunch(script.installation, script.adapterConfig as Input, script.accountConfig as Input ?? {})
    validateGameSettings(gameSettings(script.adapterConfig as Input))
    validateAccountSettings(accountSettings(script.accountConfig as Input))
  },
  async run(script, options) {
    const managed = options.files
    if (!managed) throw new Error('宿主未提供托管文件会话，无法写入 MaaEnd 实例配置，请更新 MASuzuran')
    const config = script.adapterConfig as Input ?? {}
    const account = script.accountConfig as Input ?? {}
    const launch = await maaEndLaunch(script.installation, config, account)
    const logger = runLogger(options)
    await closeRunningPrograms([launch.command], { signal: options.signal, logger, executionTarget: script.executionTarget })
    const game = gameSettings(config)
    const settings = accountSettings(account)
    validateGameSettings(game)
    validateAccountSettings(settings)
    const now = new Date()
    const day = script.day ?? gameDay(maaEndClock, now)
    const root = launch.cwd
    const file = join(root, 'config', 'mxu-MaaEnd.json')
    const resources = await loadResources(root)
    const owner = script.accountId ?? script.id
    const raw = await readFile(file, 'utf8')
    const overlay = overlayConfig(raw, { instance: launch.instance, game, launcher: gameLauncher(options, logger), account: settings, resources, day,
      done: await completedToday(owner, day.date), bundleFailed: bundleFailedFor(root) })
    const report = maaEndReport({
      taskNames: resources?.taskNames(), inventoryTasks: new Set(['ProtocolSpace']), colorMatchFailed: resources?.colorMatchFailed(),
      inventory: settings.notifyInventory, statistics: settings.notifyStatistics, pushLogMode: settings.pushLogMode, notes: overlay.notes, task: options.task,
    })
    for (const note of overlay.notes) logger.info(`运行前调整：${note}`)
    if (overlay.leaves.length) await managed.patch(file, overlay.leaves)
    logger.debug(`实例：${launch.instance}，临时覆盖 ${overlay.leaves.length} 项配置`)
    const files = { directory: join(root, 'debug'), filenames: /^\d{4}-\d{2}-\d{2}-[1-9]\d*\.log$/u }
    let failure: unknown
    try { await runObservedProcess({ ...script, ...launch }, options, files, report.observation, { closeOnCompletion: true }) }
    catch (error) { failure = error ?? new Error('MaaEnd 运行失败') }
    // Restore before the log bundle, as before; the host's own restore afterwards only reports the same result.
    finally { await managed.restore() }
    if (!failure) await recordCompleted(owner, [...overlay.dailyOnce].filter(name => report.completedNames.has(name)), day.date)
    if (failure && game.saveLogBundle && !options.signal.aborted) {
      try {
        const name = await saveLogBundle(root, game.logBundlePath || join(runtime.dataDir ?? root, 'debug', 'maaend'), now)
        noteBundle(root, true)
        if (name) logger.info(`已保存失败日志包：${name}`)
      } catch (error) { noteBundle(root, false); logger.warn(`保存日志包失败：${errorText(error)}`) }
    }
    if (!options.signal.aborted || !failure) options.result?.(report.result(failure))
    if (failure) throw failure
  },
}
