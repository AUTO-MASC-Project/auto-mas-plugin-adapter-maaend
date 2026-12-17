import type { Field, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'
import {
  closeModes, collectModes, commissionSources, displayTypes, essenceMenus, hdrModes, inventoryDefaults, operatorProgressions, pushLogModes,
  resolutions, rewardsSets, sanityStrategies, sanityTaskTypes, taskToggles, toggleKey, weaponProgressions,
} from './constants.ts'

type Choice = { value: string; label: string }
const select = (key: string, label: string, options: Choice[], extra: Partial<Field> = {}): Field => ({ key, label, kind: 'select', options, default: options[0]?.value, ...extra })
const sourced = (key: string, label: string, source: string, extra: Partial<Field> = {}): Field => ({ key, label, kind: 'select', source, sourceBy: 'scriptId', ...extra })
const whole = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback
const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
const pick = (value: unknown, options: Choice[], fallback = options[0].value) => typeof value === 'string' && options.some(item => item.value === value) ? value : fallback
const stringList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item) : []

/** Sentinel of the plan fields: use the fixed settings of the account rather than a saved plan. */
const fixedPlan = { value: 'Fixed', label: '固定（使用账号里的设置）' }

const essenceOrder = [essenceMenus[1], essenceMenus[2], essenceMenus[0]]

export const quickConfigGate = { key: 'quickConfig', equals: true } as const

const launchSection = '启动与关闭'
const restoreSection = '关闭后恢复'
const logSection = '故障日志'
const quickSection = '常规配置覆写'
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

export const accountSections: FormSection[] = [
  { title: quickSection, description: '开启后运行前改写实例的任务勾选与选项，结束后还原。' },
  { title: sanitySection, description: '协议空间的刷取策略与计划表。' },
  { title: essenceSection, description: '基质刷取的计划、模式和目标。' },
  { title: routineSection, description: '自动采集路线和抢委托送货。' },
  { title: noticeSection, description: '随运行结果带回的统计和任务状态。', collapsed: true },
]

/** Script level: what the original keeps in Game.* and Run.* that MASC can still honour on a native MXU instance. */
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

const gated = (field: Field): Field => ({ ...field, visibleWhen: field.visibleWhen ? { and: [quickConfigGate, field.visibleWhen] } : quickConfigGate })

export const quickAccountFields: Field[] = [
  ...grouped(quickSection, [
    { key: 'quickConfig', label: '覆写常规配置', kind: 'boolean', default: false,
      hint: '运行前按下列设置改写所选实例，结束后还原。关闭则完全沿用实例。' },
    gated(sourced('server', '游戏服务器', 'maaend.opt.servers', { hint: '留空沿用实例。写入“启动游戏”预任务的区服选项。' })),
    ...taskToggles.map(task => gated({ key: toggleKey(task.name), label: `${task.group} · ${task.label}`, kind: 'boolean', default: task.default })),
  ]),
  ...grouped(sanitySection, [
    gated(select('sanityStrategy', '协议空间策略', sanityStrategies)),
    { key: 'sanityPlan', label: '协议空间计划表', kind: 'select', options: [fixedPlan], source: 'maaend.plans', default: 'Fixed',
      visibleWhen: { key: 'sanityStrategy', equals: 'MAS' }, hint: '“固定”使用下方设置；选择计划表则按其当天的安排（以 UTC+4 计日）。' },
    select('sanityTaskType', '理智任务类型', sanityTaskTypes.filter(item => item.value !== 'Essence'), { visibleWhen: { key: 'sanityStrategy', equals: 'MAS' } }),
    select('operatorProgression', '干员养成任务', operatorProgressions, { visibleWhen: { key: 'sanityTaskType', equals: 'OperatorProgression' } }),
    select('weaponProgression', '武器养成任务', weaponProgressions, { visibleWhen: { key: 'sanityTaskType', equals: 'WeaponProgression' } }),
    sourced('crisisDrills', '危境预演任务', 'maaend.opt.crisis', { visibleWhen: { key: 'sanityTaskType', equals: 'CrisisDrills' }, default: 'AdvancedProgression1' }),
    select('rewardsSet', '奖励组', rewardsSets, { visibleWhen: { key: 'sanityStrategy', equals: 'MAS' } }),
    { key: 'inventoryLimits', label: '库存目标（JSON）', kind: 'json', default: JSON.stringify(inventoryDefaults, null, 2), visibleWhen: { key: 'sanityStrategy', equals: 'Inventory' },
      hint: '键为 MaaEnd 声明的 SupplyPlanLimit_*，值为目标数量文本；缺省的材料使用默认值，至少一项大于 0。' },
    sourced('obtainClaim', '库存任务领取方式', 'maaend.opt.claim', { visibleWhen: { key: 'sanityStrategy', equals: 'Inventory' }, default: 'ObtainScaling2' }),
  ]),
  ...grouped(essenceSection, [
    gated({ key: 'essencePlan', label: '基质刷取配置', kind: 'select', options: [fixedPlan, { value: 'Native', label: '沿用 MaaEnd 实例' }], source: 'maaend.plans', default: 'Fixed', hint: '“固定”使用下方设置，“沿用实例”不改写基质选项，或选择当天为基质的计划表。' }),
    select('essenceMenu', '基质刷取模式', essenceOrder, { visibleWhen: { key: 'essencePlan', equals: 'Fixed' } }),
    sourced('essenceLocation', '基质刷取地点', 'maaend.opt.locations', { visibleWhen: { key: 'essenceMenu', equals: 'Location' } }),
    { key: 'essenceWeapons', label: '基质目标武器', kind: 'multiselect', source: 'maaend.opt.weapons', sourceBy: 'scriptId', visibleWhen: { key: 'essenceMenu', equals: 'Target' } },
  ]),
  ...grouped(routineSection, [
    gated(select('collectMode', '自动采集路线安排', collectModes)),
    gated({ key: 'collectRoutes', label: '自动采集区域资源路线（空为默认）', kind: 'multiselect', source: 'maaend.opt.collect.rare', sourceBy: 'scriptId' }),
    gated({ key: 'collectCommonRoutes', label: '自动采集通用资源路线（空为默认）', kind: 'multiselect', source: 'maaend.opt.collect.common', sourceBy: 'scriptId' }),
    gated(select('deliveryCommission', '抢委托送货接收点', commissionSources)),
    gated({ key: 'deliveryReward', label: '抢委托送货最低接取价格（万）', kind: 'number', default: 15.9, min: 0, max: 9999 }),
  ]),
  ...grouped(quickSection, [
    gated({ key: 'dailyOnce', label: '每日只做一次的任务', kind: 'multiselect', options: taskToggles.map(task => ({ value: task.name, label: task.label })),
      hint: '当天正常完成后跳过。抢委托送货与自动采集固定每日一次。' }),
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

export type AccountSettings = {
  quickConfig: boolean; server: string; toggles: Record<string, boolean>
  sanityStrategy: string; sanityPlan: string; sanityTaskType: string; operatorProgression: string; weaponProgression: string
  crisisDrills: string; rewardsSet: string; inventoryLimits: string; obtainClaim: string
  essencePlan: string; essenceMenu: string; essenceLocation: string; essenceWeapons: string[]
  collectMode: string; collectRoutes?: string[]; collectCommonRoutes?: string[]
  deliveryCommission: string; deliveryReward: number; dailyOnce: string[]
  notifyInventory: boolean; notifyStatistics: boolean; pushLogMode: string
}

export function accountSettings(config: Input | undefined): AccountSettings {
  const value = config ?? {}
  const routes = (item: unknown) => Array.isArray(item) && item.length ? stringList(item) : undefined
  return {
    quickConfig: flag(value.quickConfig, false), server: text(value.server).trim(),
    toggles: Object.fromEntries(taskToggles.map(task => [task.name, flag(value[toggleKey(task.name)], task.default)])),
    sanityStrategy: pick(value.sanityStrategy, sanityStrategies), sanityPlan: text(value.sanityPlan, 'Fixed') || 'Fixed',
    sanityTaskType: pick(value.sanityTaskType, sanityTaskTypes), operatorProgression: pick(value.operatorProgression, operatorProgressions),
    weaponProgression: pick(value.weaponProgression, weaponProgressions), crisisDrills: text(value.crisisDrills, 'AdvancedProgression1') || 'AdvancedProgression1',
    rewardsSet: pick(value.rewardsSet, rewardsSets), inventoryLimits: text(value.inventoryLimits, JSON.stringify(inventoryDefaults)),
    obtainClaim: text(value.obtainClaim, 'ObtainScaling2') || 'ObtainScaling2',
    essencePlan: text(value.essencePlan, 'Fixed') || 'Fixed', essenceMenu: pick(value.essenceMenu, essenceOrder),
    essenceLocation: text(value.essenceLocation).trim(), essenceWeapons: stringList(value.essenceWeapons),
    collectMode: pick(value.collectMode, collectModes), collectRoutes: routes(value.collectRoutes), collectCommonRoutes: routes(value.collectCommonRoutes),
    deliveryCommission: pick(value.deliveryCommission, commissionSources),
    deliveryReward: typeof value.deliveryReward === 'number' && value.deliveryReward >= 0 && value.deliveryReward <= 9999 ? value.deliveryReward : 15.9,
    dailyOnce: stringList(value.dailyOnce),
    notifyInventory: flag(value.notifyInventory, false), notifyStatistics: flag(value.notifyStatistics, false), pushLogMode: pick(value.pushLogMode, pushLogModes, '汇总'),
  }
}

/** Rejects values a run could never use, so the form says so on save instead of at 4 a.m. */
export function validateAccountSettings(settings: AccountSettings) {
  let limits: unknown
  try { limits = JSON.parse(settings.inventoryLimits) } catch { throw new Error('库存目标不是有效的 JSON') }
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('库存目标必须是 JSON 对象')
  for (const [name, amount] of Object.entries(limits)) {
    if (!/^SupplyPlanLimit_[A-Z0-9_]+$/u.test(name)) throw new Error(`库存目标含无法识别的材料键：${name}`)
    if (typeof amount !== 'string' || !/^\d{1,9}$/u.test(amount)) throw new Error(`库存目标「${name}」必须是数量文本`)
  }
  if (settings.quickConfig && settings.sanityStrategy === 'Inventory' && settings.toggles.ProtocolSpace) {
    const merged = { ...inventoryDefaults, ...limits as Record<string, string> }
    if (!Object.values(merged).some(amount => Number(amount) > 0)) throw new Error('库存目标尚未设置，请至少填写一项大于 0 的目标')
  }
}

export function validateGameSettings(settings: GameSettings) {
  if (settings.restoreResolution !== 'Off' && settings.closeMode !== 'close') throw new Error('关闭游戏时恢复分辨率需要将“游戏关闭方式”设为“结束后关闭游戏”')
  if (settings.restoreAutoHdr !== 'Unchanged' && settings.closeMode !== 'close') throw new Error('关闭游戏时恢复自动 HDR 需要将“游戏关闭方式”设为“结束后关闭游戏”')
}
