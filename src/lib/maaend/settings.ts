import type { Field, FieldOf, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'
import {
  closeModes, collectModes, commissionSources, displayTypes, essenceMenus, hdrModes, inventoryDefaults, operatorProgressions, pushLogModes,
  resolutions, rewardsSets, sanityStrategies, sanityTaskTypes, taskToggles, toggleKey, weaponProgressions,
} from './constants.ts'

type Choice = { value: string; label: string }
const select = (key: string, label: string, options: Choice[], extra: Omit<FieldOf<'select'>, 'key' | 'label' | 'kind'> = {}): Field => ({ key, label, kind: 'select', options, default: options[0]?.value, ...extra })
const sourced = (key: string, label: string, source: string, extra: Omit<FieldOf<'select'>, 'key' | 'label' | 'kind'> = {}): Field => ({ key, label, kind: 'select', source, sourceBy: 'scriptId', ...extra })
const whole = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback
const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
const pick = (value: unknown, options: Choice[], fallback = options[0].value) => typeof value === 'string' && options.some(item => item.value === value) ? value : fallback
const stringList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item) : []

const essenceModes = [{ value: 'Fixed', label: '固定' }]
/** Account fields a plan may set per day (docs/contracts/plans.md). */
const plannable = (field: Field): Field => ({ ...field, plannable: true })

const essenceOrder = [essenceMenus[1], essenceMenus[2], essenceMenus[0]]

const launchSection = '启动与关闭'
const restoreSection = '关闭后恢复'
const logSection = '故障日志'
const quickSection = '任务与区服'
const sanitySection = '协议空间'
const essenceSection = '基质刷取'
const routineSection = '采集与送货'
const noticeSection = '结果推送'
const grouped = (section: string, fields: Field[]): Field[] => fields.map(field => ({ ...field, section }))

export const scriptSections: FormSection[] = [
  { title: launchSection, description: '运行时如何启动和关闭游戏。' },
  { title: restoreSection, description: '结束后关闭游戏时，把显示设置改回日常使用的状态。', collapsed: true },
  { title: logSection, description: '运行失败时导出日志，便于提交问题。', collapsed: true },
]

const overrideNote = '填写的项在运行时覆盖所选实例，留空沿用实例，结束后还原。'

export const accountSections: FormSection[] = [
  { title: quickSection, level: 2, description: overrideNote },
  { title: sanitySection, level: 2, description: `协议空间的刷取策略。${overrideNote}` },
  { title: essenceSection, level: 2, description: `基质刷取的模式和目标。${overrideNote}` },
  { title: routineSection, level: 2, description: `自动采集路线和抢委托送货。${overrideNote}` },
  { title: noticeSection, level: 2, description: '随运行结果带回的统计和任务状态。', collapsed: true },
]

/** Script level: what the original keeps in Game.* and Run.* that MASuzuran can still honour on a native MXU instance. */
export const gameScriptFields: Field[] = [
  ...grouped(launchSection, [
    select('closeMode', '游戏关闭方式', closeModes, { hint: '“沿用”时由实例的“关闭游戏”任务决定；选择关闭或保留会临时改写实例任务列表，运行后还原。' }),
    { key: 'setResolution', label: '启动游戏时设置分辨率', kind: 'boolean', default: false, hint: '启用实例“启动游戏”预任务里的游戏设置，需实例用该预任务启动游戏。' },
    select('autoHdr', '启动时的自动 HDR', hdrModes),
  ]),
  ...grouped(restoreSection, [
    select('restoreResolution', '关闭游戏时恢复分辨率', resolutions, { hint: '需要“游戏关闭方式”选择“结束后关闭游戏”。' }),
    { key: 'restoreWidth', label: '自定义恢复宽度', kind: 'number', default: 1920, min: 1, max: 16384, step: 1, visibleWhen: { key: 'restoreResolution', equals: 'Custom' } },
    { key: 'restoreHeight', label: '自定义恢复高度', kind: 'number', default: 1080, min: 1, max: 16384, step: 1, visibleWhen: { key: 'restoreResolution', equals: 'Custom' } },
    select('restoreDisplayType', '恢复的显示模式', displayTypes),
    select('restoreAutoHdr', '关闭游戏时的自动 HDR', hdrModes),
  ]),
  ...grouped(logSection, [
    { key: 'saveLogBundle', label: '失败时自动打包日志', kind: 'boolean', default: false, hint: '按 MXU 的导出规则保存分卷 ZIP，用于提交问题。' },
    { key: 'logBundlePath', label: '日志包保存目录', kind: 'hostpath', directory: true, visibleWhen: { key: 'saveLogBundle', equals: true }, hint: '留空时保存到插件数据目录下的 debug/maaend。' },
  ]),
]

const inherit = '沿用 MaaEnd 实例'
/** An override field: left empty, the run keeps what the selected instance has. */
const override = ({ default: _, ...field }: Field): Field => ({ ...field, inherit })
// A child override stays visible while its parent is empty, since the parent then keeps the instance's own choice.
const notInventory = { not: { key: 'sanityStrategy', equals: 'Inventory' } }
const notByCount = { not: { key: 'sanityStrategy', equals: 'MAS' } }
const otherType = (type: string) => ({ not: { key: 'sanityTaskType', in: sanityTaskTypes.map(item => item.value).filter(value => value !== type) } })
const otherMenu = (menu: string) => ({ not: { key: 'essenceMenu', in: essenceMenus.map(item => item.value).filter(value => value !== menu) } })

export const quickAccountFields: Field[] = [
  ...grouped(quickSection, [
    override(sourced('server', '游戏服务器', 'maaend.opt.servers', { hint: '写入“启动游戏”预任务的区服选项。' })),
    ...taskToggles.map(task => override({ key: toggleKey(task.name), label: `${task.group} · ${task.label}`, kind: 'boolean' })),
  ]),
  ...grouped(sanitySection, [
    override(plannable(select('sanityStrategy', '协议空间策略', sanityStrategies))),
    override(plannable(select('sanityTaskType', '理智任务类型', sanityTaskTypes, { visibleWhen: notInventory,
      hint: '“当天改刷基质”跳过协议空间，按下方基质刷取的设置刷基质；可在计划表里按天切换。' }))),
    override(plannable(select('operatorProgression', '干员养成任务', operatorProgressions, { visibleWhen: { and: [notInventory, otherType('OperatorProgression')] } }))),
    override(plannable(select('weaponProgression', '武器养成任务', weaponProgressions, { visibleWhen: { and: [notInventory, otherType('WeaponProgression')] } }))),
    override(plannable(sourced('crisisDrills', '危境预演任务', 'maaend.opt.crisis', { visibleWhen: { and: [notInventory, otherType('CrisisDrills')] } }))),
    override(plannable(select('rewardsSet', '奖励组', rewardsSets, { visibleWhen: notInventory }))),
    override(plannable({ key: 'inventoryLimits', label: '库存目标（JSON）', kind: 'json', visibleWhen: notByCount,
      hint: '键为 MaaEnd 声明的 SupplyPlanLimit_*，值为目标数量文本；未列出的材料沿用实例，实例中也没有的使用默认值，至少一项大于 0。' })),
    override(plannable(sourced('obtainClaim', '库存任务领取方式', 'maaend.opt.claim', { visibleWhen: notByCount }))),
  ]),
  ...grouped(essenceSection, [
    override(plannable(select('essenceMode', '基质刷取配置', essenceModes, { hint: '“固定”时由 MASuzuran 安排基质刷取任务，实例中没有该任务时自动补上。' }))),
    override(plannable(select('essenceMenu', '基质刷取模式', essenceOrder))),
    override(plannable(sourced('essenceLocation', '基质刷取地点', 'maaend.opt.locations', { visibleWhen: otherMenu('Location') }))),
    override(plannable({ key: 'essenceWeapons', label: '基质目标武器', kind: 'multiselect', source: 'maaend.opt.weapons', sourceBy: 'scriptId', visibleWhen: otherMenu('Target') })),
  ]),
  ...grouped(routineSection, [
    override(select('collectMode', '自动采集路线安排', collectModes, { hint: '留空时不轮换，每天运行所选路线。' })),
    override(plannable({ key: 'collectRoutes', label: '自动采集区域资源路线', kind: 'multiselect', source: 'maaend.opt.collect.rare', sourceBy: 'scriptId' })),
    override(plannable({ key: 'collectCommonRoutes', label: '自动采集通用资源路线', kind: 'multiselect', source: 'maaend.opt.collect.common', sourceBy: 'scriptId' })),
    override(select('deliveryCommission', '抢委托送货接收点', commissionSources)),
    override(plannable({ key: 'deliveryReward', label: '抢委托送货最低接取价格（万）', kind: 'number', min: 0, max: 9999 })),
  ]),
  ...grouped(quickSection, [
    { key: 'dailyOnce', label: '每日只做一次的任务', kind: 'multiselect', options: taskToggles.map(task => ({ value: task.name, label: task.label })),
      hint: '当天正常完成后跳过。抢委托送货与自动采集固定每日一次。' },
  ]),
]

export const noticeAccountFields: Field[] = grouped(noticeSection, [
  { key: 'notifyInventory', label: '推送材料收获', kind: 'boolean', default: false, hint: '把本轮获得的材料与协议空间的上游提示写入运行结果。' },
  { key: 'notifyStatistics', label: '推送抽数与基质统计', kind: 'boolean', default: false, hint: '包含抽数计算与基质筛选的统计。' },
  select('pushLogMode', '节点详情', pushLogModes, { default: '汇总', hint: '随运行结果带回每个任务的最终状态：逐条带时间，汇总按状态聚合。' }),
])

export type GameSettings = {
  closeMode: string; setResolution: boolean; autoHdr: string
  restoreResolution: string; restoreWidth: number; restoreHeight: number; restoreDisplayType: string; restoreAutoHdr: string
  saveLogBundle: boolean; logBundlePath: string
}

export function gameSettings(config: Input | undefined): GameSettings {
  const value = config ?? {}
  return {
    closeMode: pick(value.closeMode, closeModes), setResolution: flag(value.setResolution, false), autoHdr: pick(value.autoHdr, hdrModes),
    restoreResolution: pick(value.restoreResolution, resolutions), restoreWidth: whole(value.restoreWidth, 1, 16384, 1920),
    restoreHeight: whole(value.restoreHeight, 1, 16384, 1080), restoreDisplayType: pick(value.restoreDisplayType, displayTypes),
    restoreAutoHdr: pick(value.restoreAutoHdr, hdrModes), saveLogBundle: flag(value.saveLogBundle, false), logBundlePath: text(value.logBundlePath).trim(),
  }
}

/** Overrides on the selected instance; `undefined` keeps what the instance has. */
export type AccountSettings = {
  server?: string; toggles: Record<string, boolean | undefined>
  sanityStrategy?: string; sanityTaskType?: string; operatorProgression?: string; weaponProgression?: string
  crisisDrills?: string; rewardsSet?: string; inventoryLimits?: string; obtainClaim?: string
  essenceMode?: string; essenceMenu?: string; essenceLocation?: string; essenceWeapons?: string[]
  collectMode?: string; collectRoutes?: string[]; collectCommonRoutes?: string[]
  deliveryCommission?: string; deliveryReward?: number; dailyOnce: string[]
  notifyInventory: boolean; notifyStatistics: boolean; pushLogMode: string
}

const given = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
const chosen = (value: unknown, options: Choice[]) => typeof value === 'string' && options.some(item => item.value === value) ? value : undefined
const optionalFlag = (value: unknown) => typeof value === 'boolean' ? value : undefined
const optionalList = (value: unknown) => { const list = stringList(value); return list.length ? list : undefined }

export function accountSettings(config: Input | undefined): AccountSettings {
  const value = config ?? {}
  return {
    server: given(value.server),
    toggles: Object.fromEntries(taskToggles.map(task => [task.name, optionalFlag(value[toggleKey(task.name)])])),
    sanityStrategy: chosen(value.sanityStrategy, sanityStrategies),
    sanityTaskType: chosen(value.sanityTaskType, sanityTaskTypes), operatorProgression: chosen(value.operatorProgression, operatorProgressions),
    weaponProgression: chosen(value.weaponProgression, weaponProgressions), crisisDrills: given(value.crisisDrills),
    rewardsSet: chosen(value.rewardsSet, rewardsSets), inventoryLimits: given(value.inventoryLimits), obtainClaim: given(value.obtainClaim),
    essenceMode: chosen(value.essenceMode, essenceModes), essenceMenu: chosen(value.essenceMenu, essenceOrder),
    essenceLocation: given(value.essenceLocation), essenceWeapons: optionalList(value.essenceWeapons),
    collectMode: chosen(value.collectMode, collectModes), collectRoutes: optionalList(value.collectRoutes), collectCommonRoutes: optionalList(value.collectCommonRoutes),
    deliveryCommission: chosen(value.deliveryCommission, commissionSources),
    deliveryReward: typeof value.deliveryReward === 'number' && value.deliveryReward >= 0 && value.deliveryReward <= 9999 ? value.deliveryReward : undefined,
    dailyOnce: stringList(value.dailyOnce),
    notifyInventory: flag(value.notifyInventory, false), notifyStatistics: flag(value.notifyStatistics, false), pushLogMode: pick(value.pushLogMode, pushLogModes, '汇总'),
  }
}

/** Rejects values a run could never use, so the form says so on save instead of at 4 a.m. */
export function validateAccountSettings(settings: AccountSettings) {
  if (settings.inventoryLimits === undefined) return
  let limits: unknown
  try { limits = JSON.parse(settings.inventoryLimits) } catch { throw new Error('库存目标不是有效的 JSON') }
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('库存目标必须是 JSON 对象')
  for (const [name, amount] of Object.entries(limits)) {
    if (!/^SupplyPlanLimit_[A-Z0-9_]+$/u.test(name)) throw new Error(`库存目标含无法识别的材料键：${name}`)
    if (typeof amount !== 'string' || !/^\d{1,9}$/u.test(amount)) throw new Error(`库存目标「${name}」必须是数量文本`)
  }
  if (settings.sanityStrategy === 'Inventory' && settings.toggles.ProtocolSpace !== false) {
    const merged = { ...inventoryDefaults, ...limits as Record<string, string> }
    if (!Object.values(merged).some(amount => Number(amount) > 0)) throw new Error('库存目标尚未设置，请至少填写一项大于 0 的目标')
  }
}

export function validateGameSettings(settings: GameSettings) {
  if (settings.restoreResolution !== 'Off' && settings.closeMode !== 'close') throw new Error('关闭游戏时恢复分辨率需要将“游戏关闭方式”设为“结束后关闭游戏”')
  if (settings.restoreAutoHdr !== 'Unchanged' && settings.closeMode !== 'close') throw new Error('关闭游戏时恢复自动 HDR 需要将“游戏关闭方式”设为“结束后关闭游戏”')
}
