import { gameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import { anchorFromOrdinal, type PlanBody, type PlanSlot } from '@auto-mas/plugin-sdk/server/plans'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaEndClock, taskToggles, toggleKey } from './constants.ts'

const record = (value: unknown): Input | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
const oneOf = (value: unknown, allowed: string[]) => typeof value === 'string' && allowed.includes(value) ? value : undefined
const integer = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined

function put(output: Input, key: string, value: unknown) { if (value !== undefined) output[key] = value }

/**
 * Original MaaEndConfig / MaaEndUserConfig to this adapter's fields. Only values with a direct counterpart are returned:
 * accounts, passwords, notification channels and the Mirror 酱 CDK stay with the host or are not migrated.
 * The host binds the plan SanityMode refers to; AutoEssenceMode "Native" leaves the essence fields empty, plans decide essence days themselves.
 */
export function maaEndFromLegacy(legacy: { type: string; config: Input }, scope: 'script' | 'account'): Input {
  const data = legacy.config
  const output: Input = {}
  if (scope === 'script') {
    const info = record(data.Info) ?? {}
    const game = record(data.Game) ?? {}
    const run = record(data.Run) ?? {}
    if (typeof game.CloseOnFinish === 'boolean') output.closeMode = game.CloseOnFinish ? 'close' : 'keep'
    put(output, 'setResolution', typeof game.SetResolution === 'boolean' ? game.SetResolution : undefined)
    put(output, 'autoHdr', oneOf(game.AutoHDR, ['Unchanged', 'Disable', 'Enable']))
    put(output, 'restoreResolution', oneOf(game.RestoreResolution, ['Off', '1920x1080', '2560x1440', '3840x2160', 'Custom']))
    put(output, 'restoreWidth', integer(game.RestoreResolutionWidth, 1, 16384))
    put(output, 'restoreHeight', integer(game.RestoreResolutionHeight, 1, 16384))
    put(output, 'restoreDisplayType', oneOf(game.RestoreDisplayType, ['Window', 'Fullscreen']))
    put(output, 'restoreAutoHdr', oneOf(game.RestoreAutoHDR, ['Unchanged', 'Disable', 'Enable']))
    put(output, 'saveLogBundle', typeof run.IfSaveLogBundle === 'boolean' ? run.IfSaveLogBundle : undefined)
    if (typeof run.LogBundlePath === 'string' && run.LogBundlePath.trim() && !/[\u0000-\u001f]/u.test(run.LogBundlePath)) output.logBundlePath = run.LogBundlePath.trim()
    return output
  }
  const info = record(data.Info) ?? {}
  const task = record(data.Task) ?? {}
  const notify = record(data.Notify) ?? {}
  // Without the original's quick config every override stays empty, so the run keeps the instance as the original did.
  const overrides = info.Base !== 'native' && info.IfQuickConfig !== false
  if (overrides) {
    // The original's "Native" strategy and essence mode are an empty override here.
    put(output, 'sanityStrategy', oneOf(info.SanityStrategy, ['MAS', 'Inventory']))
    for (const { name } of taskToggles) {
      const value = task[`If${name}`] ?? (name === 'ProtocolSpace' ? task.IfSanity : undefined)
      if (typeof value === 'boolean') output[toggleKey(name)] = value
    }
    if (info.AutoEssenceMode !== 'Native') output.essenceMode = 'Fixed'
    put(output, 'sanityTaskType', oneOf(task.SanityTaskType, ['OperatorProgression', 'WeaponProgression', 'CrisisDrills', 'Essence']))
    put(output, 'operatorProgression', oneOf(task.OperatorProgression, ['OperatorEXP', 'Promotions', 'T-Creds', 'SkillUp']))
    put(output, 'weaponProgression', oneOf(task.WeaponProgression, ['WeaponEXP', 'WeaponTune']))
    if (typeof task.CrisisDrills === 'string' && /^[\w-]{1,80}$/u.test(task.CrisisDrills)) output.crisisDrills = task.CrisisDrills
    put(output, 'rewardsSet', oneOf(task.RewardsSetOption, ['RewardsSetA', 'RewardsSetB']))
    if (typeof task.SupplyPlanLimits === 'string' && task.SupplyPlanLimits.trim().startsWith('{')) output.inventoryLimits = task.SupplyPlanLimits
    if (typeof task.ProtocolSpaceObtainModeClaim === 'string' && /^\w{1,80}$/u.test(task.ProtocolSpaceObtainModeClaim)) output.obtainClaim = task.ProtocolSpaceObtainModeClaim
    if (info.AutoEssenceMode !== 'Native') {
      put(output, 'essenceMenu', oneOf(task.AutoEssenceMenu, ['Random', 'Location', 'Target']))
      if (typeof task.AutoEssenceSpecifiedLocation === 'string' && task.AutoEssenceSpecifiedLocation.trim()) output.essenceLocation = task.AutoEssenceSpecifiedLocation.trim()
      if (Array.isArray(task.AutoEssenceTargetWeapons)) output.essenceWeapons = task.AutoEssenceTargetWeapons.filter((item): item is string => typeof item === 'string')
    }
    put(output, 'collectMode', oneOf(task.AutoCollectMode, ['Distributed', 'Concentrated']))
    for (const [from, to] of [['AutoCollectRoutes', 'collectRoutes'], ['AutoCollectCommonRoutes', 'collectCommonRoutes']] as const) {
      const value = task[from]
      if (Array.isArray(value)) output[to] = value.filter((item): item is string => typeof item === 'string')
    }
    put(output, 'deliveryCommission', oneOf(task.SeizeDeliveryJobsCommissionSource, ['Unlimited', 'WulingCity', 'TestArea']))
    if (typeof task.SeizeDeliveryJobsReward === 'number' && task.SeizeDeliveryJobsReward >= 0 && task.SeizeDeliveryJobsReward <= 9999) output.deliveryReward = task.SeizeDeliveryJobsReward
    try {
      const once = typeof task.DailyOnceTasks === 'string' ? JSON.parse(task.DailyOnceTasks) as unknown : task.DailyOnceTasks
      if (Array.isArray(once)) output.dailyOnce = once.filter((item): item is string => typeof item === 'string' && taskToggles.some(toggle => toggle.name === item))
    } catch { /* an unreadable list stays empty */ }
  }
  put(output, 'notifyInventory', typeof notify.IfSendInventory === 'boolean' ? notify.IfSendInventory : undefined)
  put(output, 'notifyStatistics', typeof notify.IfSendStatistic === 'boolean' ? notify.IfSendStatistic : undefined)
  put(output, 'pushLogMode', oneOf(notify.PushLogMode, ['关闭', '逐条', '汇总']))
  return output
}

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** One original plan key (schema MaaEndPlanKey, normalised as normalize_maaend_plan_key does) as account field values. */
function planKeySlot(slot: unknown): PlanSlot {
  const data = record(record(slot)?.Key) ?? {}
  let type = data.SanityTaskType
  if (type === 'ProtocolSpace') type = data.ProtocolSpaceTab
  else if (type === 'Matrix' || type === 'AutoEssence') type = 'Essence'
  const account: Input = { sanityStrategy: 'MAS' }
  if (type === 'Essence') {
    const weapons = Array.isArray(data.AutoEssenceTargetWeapons) ? data.AutoEssenceTargetWeapons.filter((item): item is string => typeof item === 'string' && !!item) : []
    account.sanityTaskType = 'Essence'
    account.essenceMenu = oneOf(data.AutoEssenceMenu, ['Random', 'Location', 'Target']) ?? (weapons.length ? 'Target' : 'Location')
    if (typeof data.AutoEssenceSpecifiedLocation === 'string' && data.AutoEssenceSpecifiedLocation.trim()) account.essenceLocation = data.AutoEssenceSpecifiedLocation.trim()
    if (weapons.length) account.essenceWeapons = weapons
    return { account }
  }
  const sanityType = oneOf(type, ['OperatorProgression', 'WeaponProgression', 'CrisisDrills']) ?? 'OperatorProgression'
  account.sanityTaskType = sanityType
  if (sanityType === 'OperatorProgression') account.operatorProgression = oneOf(data.OperatorProgression, ['OperatorEXP', 'Promotions', 'T-Creds', 'SkillUp']) ?? 'OperatorEXP'
  if (sanityType === 'WeaponProgression') account.weaponProgression = oneOf(data.WeaponProgression, ['WeaponEXP', 'WeaponTune']) ?? 'WeaponEXP'
  if (sanityType === 'CrisisDrills') {
    account.crisisDrills = typeof data.CrisisDrills === 'string' && /^[\w-]{1,80}$/u.test(data.CrisisDrills) ? data.CrisisDrills : 'AdvancedProgression1'
  }
  account.rewardsSet = oneOf(data.RewardsSetOption, ['RewardsSetA', 'RewardsSetB']) ?? 'RewardsSetA'
  return { account }
}

/**
 * Original MaaEndPlanConfig (docs/contracts/plans.md §2.9): every day slot becomes the account values its key stood for.
 * A rotation keeps today's day number; a one-day rotation is the same every day.
 */
export function maaEndPlanFromLegacy(legacy: { type: string; config: Input }, scope: 'plan' | 'account'): PlanBody | undefined {
  if (scope !== 'plan' || (legacy.type !== 'MaaEndPlanConfig' && legacy.type !== 'MaaEndPlan')) return undefined
  const data = legacy.config
  const info = record(data.Info) ?? {}
  const mode = oneOf(info.Mode, ['ALL', 'Weekly', 'Rotate']) ?? 'ALL'
  const length = integer(info.RotateDays, 1, 31) ?? 7
  if (mode === 'Weekly') {
    return { cycle: { kind: 'weekly' }, base: {}, dates: {},
      days: Object.fromEntries(weekdayNames.map((name, weekday) => [String(weekday), planKeySlot(data[name])])) }
  }
  if (mode === 'Rotate' && length > 1) {
    return { cycle: { kind: 'rotate', length, anchor: anchorFromOrdinal(length, gameDay(maaEndClock)) }, base: {}, dates: {},
      days: Object.fromEntries(Array.from({ length }, (_, index) => [String(index + 1), planKeySlot(data[`Day${index + 1}`])])) }
  }
  return { cycle: { kind: 'fixed' }, base: planKeySlot(data[mode === 'Rotate' ? 'Day1' : 'ALL']), days: {}, dates: {} }
}
