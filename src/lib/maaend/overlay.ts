import type { KeyPath } from '@auto-mas/plugin-sdk/server/adapters'
import type { GameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import {
  closeTask, collectTask, deliveryTask, launchPretask, pretaskPrefix, pythonOrdinal, rewardsSetCases, stagesWithRewardsSet, inventoryDefaults, taskToggles,
} from './constants.ts'
import type { CollectGroup, Resources } from './resources.ts'
import type { AccountSettings, GameSettings } from './settings.ts'

type Json = Record<string, unknown>
type Task = Json & { taskName?: unknown; enabled?: unknown; optionValues?: Json }

export type OverlayContext = {
  instance: string
  game: GameSettings
  /** `Launcher.exe` of the selected pc game, which MaaEnd starts the game through. */
  launcher?: string
  account: AccountSettings
  resources?: Resources
  /** The game day of this run. */
  day: GameDay
  /** Tasks already finished today that the account wants done once a day. */
  done: ReadonlySet<string>
  /** A previous log bundle could not be saved, so keep the old logs instead of clearing them on launch. */
  bundleFailed?: boolean
}
/** `leaves` are the managed keys of the instance file and their values for this run. */
export type OverlayResult = { leaves: [KeyPath, unknown][]; notes: string[]; enabled: string[]; disabled: string[]; dailyOnce: ReadonlySet<string> }

const object = (value: unknown): Json | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined
const sanityTasks = ['ProtocolSpace', 'AutoEssence']
const sanityTasksSet = new Set(sanityTasks)
const toggled = new Set(taskToggles.map(task => task.name))

function options(task: Task) {
  const values = object(task.optionValues) ?? {}
  task.optionValues = values
  return values
}
const select = (caseName: string) => ({ type: 'select', caseName })

function setEnabled(task: Task, enabled: boolean, controller: string) {
  task.enabled = enabled
  if (controller) task.enabledByController = { ...object(task.enabledByController), [controller]: enabled }
}

function naturalOrder(left: string, right: string) {
  const split = (value: string) => { const match = /^(.*?)(\d*)$/u.exec(value)!; return [match[1], Number(match[2] || 0)] as const }
  const [a, x] = split(left), [b, y] = split(right)
  return a < b ? -1 : a > b ? 1 : x - y
}

const caseOf = (value: unknown) => { const name = object(value)?.caseName; return typeof name === 'string' ? name : undefined }
const caseNames = (value: unknown) => { const names = object(value)?.caseNames; return Array.isArray(names) ? names.filter((item): item is string => typeof item === 'string') : undefined }
const medication = (on: boolean) => select(on ? 'UseMedication' : 'EndTask')

/**
 * Which routes run today. `selections` are the routes wanted per kind, the account's or else the instance's.
 * With a mode, rare and common routes rotate over a three day cycle as the original does; without one every wanted route runs.
 */
export function selectCollectRoutes(mode: string | undefined, selections: Record<CollectGroup['configKey'], string[] | undefined>, groups: CollectGroup[], day: GameDay) {
  const cycle = pythonOrdinal(day) % 3
  const chosen = {} as Record<CollectGroup['configKey'], Set<string>>
  for (const key of ['AutoCollectRoutes', 'AutoCollectCommonRoutes'] as const) {
    const members = groups.filter(group => group.configKey === key)
    const ordered = [...new Set(members.flatMap(group => group.options.map(option => option.value)))].sort(naturalOrder)
    const wanted = new Set(selections[key] ?? members.flatMap(group => group.defaults))
    const today = (index: number) => !mode || (mode === 'Concentrated' ? cycle === 0 : index % 3 === cycle)
    chosen[key] = new Set(ordered.filter((route, index) => wanted.has(route) && today(index)))
  }
  return Object.fromEntries(groups.map(group => [group.value, group.options.map(option => option.value).filter(route => chosen[group.configKey].has(route))]))
}

function writeCollect(task: Task, routes: Record<string, string[]>, groups: CollectGroup[], resources: Resources, rotated: boolean) {
  const values = options(task)
  const names = new Set(groups.map(group => group.value))
  for (const name of Object.keys(values)) if (name.startsWith('AutoCollect') && /(?:Routes|RareItems|CommonItems)$/u.test(name) && !names.has(name)) delete values[name]
  for (const group of groups) values[group.value] = { type: 'checkbox', caseNames: routes[group.value] ?? [] }
  for (const region of new Set(groups.map(group => group.region).filter(Boolean))) {
    values[region] = { type: 'switch', value: groups.some(group => group.region === region && routes[group.value]?.length) }
  }
  // MASuzuran's rotation decides the day, so MaaEnd's own weekly schedule must not skip it.
  const schedule = rotated ? resources.cases('AutoCollectSchedule') : []
  if (schedule.length) values.AutoCollectSchedule = { type: 'checkbox', caseNames: schedule.map(item => item.value) }
}

/** `chosen` is set when the account picked the inventory strategy itself; otherwise only the filled inventory fields are written. */
function writeInventory(task: Task, account: AccountSettings, resources: Resources, chosen: boolean) {
  const inputs = resources.inventoryInputs()
  if (!inputs) throw new Error('当前 MaaEnd 不支持库存计划，请更新 MaaEnd 或改用其他协议空间策略')
  const values = options(task)
  const written: Json = chosen ? { ProtocolSpaceMode: select('TargetInventory') } : {}
  if (account.inventoryLimits !== undefined) {
    const supplied = JSON.parse(account.inventoryLimits) as Record<string, unknown>
    const known = new Set(inputs.map(item => item.name))
    const unknown = Object.keys(supplied).filter(name => !known.has(name))
    if (unknown.length) throw new Error(`库存目标包含当前 MaaEnd 不支持的材料：${unknown.join('、')}`)
    const current = object(object(values.SupplyPlanLimits)?.values) ?? {}
    const limits: Record<string, string> = {}
    for (const input of inputs) {
      const value = supplied[input.name] ?? current[input.name] ?? inventoryDefaults[input.name] ?? '0'
      if (typeof value !== 'string' || !new RegExp(input.verify, 'u').test(value)) throw new Error(`库存目标「${input.label || input.name}」的格式或范围不符合当前 MaaEnd 的要求`)
      limits[input.name] = value
    }
    if (!Object.values(limits).some(value => Number(value) > 0)) throw new Error('库存目标尚未设置，请至少填写一项大于 0 的目标')
    written.SupplyPlanLimits = { type: 'input', values: limits }
  }
  if (account.obtainClaim !== undefined) {
    if (!resources.claimModes().some(item => item.value === account.obtainClaim)) throw new Error('库存任务的领取方式已不受当前 MaaEnd 支持，请重新选择')
    written.ProtocolSpaceObtainModeClaim = select(account.obtainClaim)
  }
  Object.assign(values, written)
}

/** `chosen` is set when the account picked "指定任务" itself; otherwise only the filled task fields are written. */
function writeSanity(task: Task, account: AccountSettings, resources: Resources | undefined, chosen: boolean) {
  const values = options(task)
  const supports = (option: string) => !resources || resources.optionSupported('ProtocolSpace', option)
  if (chosen) {
    // "指定任务" is the original's by-count run: it claims at scaling 2 instead of using permits or a success action.
    if (supports('ProtocolSpaceMode')) values.ProtocolSpaceMode = select('ByCount')
    const claim = supports('ProtocolSpaceObtainModeClaim') && !!resources?.option('ProtocolSpaceObtainModeClaim')
    const legacy = supports('ProtocolSpaceObtainMode') && !!resources?.option('ProtocolSpaceObtainMode')
    if (legacy) delete values.ProtocolSpaceSuccessAction
    if (claim) delete values.ProtocolSpaceUsePermit
    if (legacy) values.ProtocolSpaceObtainMode = select('ObtainScaling2')
    if (claim) values.ProtocolSpaceObtainModeClaim = select('ObtainScaling2')
  }
  if (account.sanityTaskType) values.ProtocolSpaceTab = select(account.sanityTaskType)
  if (account.crisisDrills && resources && !resources.crisisDrills().some(item => item.value === account.crisisDrills)) {
    throw new Error('当前 MaaEnd 不支持所选高阶培养任务，请更新 MaaEnd 或重新选择')
  }
  if (account.operatorProgression) values.OperatorProgression = select(account.operatorProgression)
  if (account.weaponProgression) values.WeaponProgression = select(account.weaponProgression)
  if (account.crisisDrills) values.CrisisDrills = select(account.crisisDrills)
  // The reward set belongs to the detailed task the run ends up with, the account's or else the instance's.
  const type = caseOf(values.ProtocolSpaceTab)
  const detail = type === 'OperatorProgression' ? caseOf(values.OperatorProgression) : type === 'WeaponProgression' ? caseOf(values.WeaponProgression) : undefined
  const rewards = detail ? rewardsSetCases[detail] : undefined
  if (account.rewardsSet && rewards && stagesWithRewardsSet.has(detail!)) values[rewards[0]] = select(account.rewardsSet === 'RewardsSetB' ? rewards[2] : rewards[1])
}

function writeEssence(task: Task, account: AccountSettings, resources: Resources | undefined) {
  const values = options(task)
  const supports = (option: string) => !resources || resources.optionSupported('AutoEssence', option)
  const hasMenu = !!resources?.option('AutoEssenceMenu')
  const location = account.essenceLocation
  const weapons = account.essenceWeapons
  if (hasMenu && account.essenceMenu) values.AutoEssenceMenu = select(account.essenceMenu)
  const menu = hasMenu ? caseOf(values.AutoEssenceMenu) : undefined
  if (menu === 'Target' && weapons) {
    for (const name of Object.keys(values)) if (name.startsWith('AutoEssenceWeapons') || name.startsWith('AutoEssenceWeaponType')) delete values[name]
    const selected = new Set(weapons)
    const matched = new Set<string>()
    for (const group of resources?.weaponGroups() ?? []) {
      const members = new Set(group.options.map(item => item.value))
      const chosen = group.options.map(item => item.value).filter(value => selected.has(value))
      chosen.forEach(value => matched.add(value))
      if (supports(group.name)) values[group.name] = { type: 'checkbox', caseNames: chosen }
      if (supports(`AutoEssenceWeaponType${group.value}`)) values[`AutoEssenceWeaponType${group.value}`] = { type: 'switch', value: [...selected].some(value => members.has(value)) }
    }
    const unknown = [...selected].filter(value => !matched.has(value))
    if (unknown.length) throw new Error(`目标武器包含当前 MaaEnd 资源中不存在的选项：${unknown.join('、')}`)
    if (resources?.option('AutoEssenceObtainModeClaimOnlyForcedFilter')) values.AutoEssenceObtainModeClaimOnlyForcedFilter = select('ObtainScaling2')
  } else if (menu === 'Location' && location) {
    if (resources?.option('AutoEssenceSelectLocation')) values.AutoEssenceSelectLocation = select(location)
  } else if (!hasMenu && location && resources?.option('AutoEssenceChooseLocation')) values.AutoEssenceChooseLocation = { type: 'checkbox', caseNames: [location] }
}

/** The option inside each sanity task that decides whether emergency sanity potions are used. */
const medicationOptions: Record<string, string> = { ProtocolSpace: 'ProtocolSpaceUseSpMedication', AutoEssence: 'AutoUseSpMedication' }

/** Writes the 应急理智加强剂 switch into a sanity task's own option. False when this MaaEnd has no such option. */
function writeMedication(task: Task, on: boolean, resources: Resources | undefined) {
  const option = medicationOptions[String(task.taskName)]
  if (!option) return false
  if (resources && !(resources.optionSupported(String(task.taskName), option) && resources.cases(option).some(item => item.value === 'EndTask'))) return false
  options(task)[option] = medication(on)
  return true
}

function ensureTask(tasks: Task[], name: string, controller: string) {
  const found = tasks.find(task => task.taskName === name)
  if (found) return found
  const task: Task = { id: `automas-${name.toLowerCase()}`, taskName: name, enabled: false, expanded: false, optionValues: {}, ...controller ? { enabledByController: { [controller]: true } } : {} }
  tasks.push(task)
  return task
}

function placeManaged(tasks: Task[], name: string, id: string, controller: string, enabled: boolean) {
  const found = tasks.find(task => task.taskName === name)
  const task: Task = found ?? { id, taskName: name, expanded: false, optionValues: {} }
  setEnabled(task, enabled, controller)
  if (enabled && controller) task.enabledByController = { ...object(task.enabledByController), [controller]: true }
  tasks.splice(0, tasks.length, ...tasks.filter(item => item !== task), task)
  return task
}

function applyQuick(tasks: Task[], ctx: OverlayContext, controller: string, notes: string[], dailyOnce: Set<string>) {
  const { account, resources, day } = ctx
  const removed = new Set<string>()
  if (resources && !resources.taskSupported('AutoUseSpMedication')) {
    const kept = tasks.filter(task => task.taskName !== 'AutoUseSpMedication')
    if (kept.length !== tasks.length) { tasks.splice(0, tasks.length, ...kept); notes.push('当前 MaaEnd 已移除应急理智加强剂独立任务，改用理智任务内置选项') }
  }
  if (resources) {
    for (const task of tasks) {
      const name = String(task.taskName)
      if (name.startsWith('__MXU_') || resources.taskSupported(name)) continue
      setEnabled(task, false, controller)
      removed.add(name)
    }
    if (removed.size) notes.push(`实例中存在当前版本已移除的任务：${[...removed].join('、')}，已跳过。请在 MaaEnd 中更新任务列表`)
  }

  // Every switch left empty keeps the instance's own state, so the instance decides what "wanted" means for it.
  const instanceOn = (name: string) => tasks.some(task => task.taskName === name && !!task.enabled)
  const wants = (name: string) => account.toggles[name] ?? instanceOn(name)
  const strategy = account.sanityStrategy
  // "Essence today" replaces protocol space with an essence run that uses the essence settings, as the original's plan key did.
  const essenceDay = wants('ProtocolSpace') && strategy !== 'Inventory' && account.sanityTaskType === 'Essence'
  const protocolOn = wants('ProtocolSpace') && !essenceDay
  const essenceOn = wants('AutoEssence') || essenceDay
  // A filled essence field rewrites the essence options like "固定" does; with none the instance's own options stay.
  const essenceFixed = account.essenceMode === 'Fixed' || !!(account.essenceMenu || account.essenceLocation || account.essenceWeapons)
  // An essence day always runs the essence task.
  const essenceForced = essenceDay || essenceFixed
  const sanitySet = !!(account.sanityTaskType || account.operatorProgression || account.weaponProgression || account.crisisDrills || account.rewardsSet)
  const inventorySet = account.inventoryLimits !== undefined || account.obtainClaim !== undefined
  if (protocolOn && strategy) ensureTask(tasks, 'ProtocolSpace', controller)
  if (essenceOn && essenceForced) ensureTask(tasks, 'AutoEssence', controller)
  const slots = tasks.flatMap((task, index) => sanityTasksSet.has(String(task.taskName)) ? [index] : [])
  const ordered = slots.map(index => tasks[index]).sort((a, b) => Number(a.taskName === 'AutoEssence') - Number(b.taskName === 'AutoEssence'))
  slots.forEach((index, position) => { tasks[index] = ordered[position] })

  let routes: Record<string, string[]> | undefined
  let groups: CollectGroup[] = []
  const collect = tasks.find(task => task.taskName === collectTask)
  const collectSet = account.collectMode !== undefined || !!account.collectRoutes || !!account.collectCommonRoutes
  if (collectSet && collect && wants(collectTask)) {
    groups = resources?.collectGroups() ?? []
    if (!groups.length) throw new Error('无法读取 MaaEnd 自动采集路线，请检查安装资源或关闭自动采集')
    const current = object(collect.optionValues) ?? {}
    const instanceRoutes = (key: CollectGroup['configKey']) => groups.filter(group => group.configKey === key).flatMap(group => caseNames(current[group.value]) ?? group.defaults)
    routes = selectCollectRoutes(account.collectMode, {
      AutoCollectRoutes: account.collectRoutes ?? instanceRoutes('AutoCollectRoutes'),
      AutoCollectCommonRoutes: account.collectCommonRoutes ?? instanceRoutes('AutoCollectCommonRoutes'),
    }, groups, day)
  }
  const selected = new Set([deliveryTask, collectTask, ...account.dailyOnce])
  const configured = new Set<string>()
  const enabledNow = new Set<string>()
  const wasOn = new Set(tasks.filter(task => task.enabled).map(task => String(task.taskName)))
  /**
   * A task's own state under its switch: empty keeps it, off turns it off, and on keeps the instance's choice among
   * duplicates, turning on the first one only when none of that name was on.
   */
  const own = (task: Task, name: string) => {
    const toggle = account.toggles[name]
    if (toggle === undefined) return !!task.enabled
    if (!toggle) return false
    return !!task.enabled || (!wasOn.has(name) && tasks.find(item => item.taskName === name) === task)
  }
  for (const task of tasks) {
    const name = String(task.taskName)
    if (name.startsWith('__MXU_') || name === closeTask || removed.has(name)) continue
    let enabled = !!task.enabled
    // Whether MASuzuran decided this task's state; only then is the controller's record brought in line.
    let decided = account.toggles[name] !== undefined
    if (sanityTasksSet.has(name)) {
      const native = name === 'ProtocolSpace' ? !strategy && !essenceDay : !essenceForced
      const wanted = name === 'ProtocolSpace' ? protocolOn : essenceOn
      enabled = wanted && (native ? own(task, name) : !configured.has(name))
      decided ||= !native
      if (enabled) configured.add(name)
    } else if (name === collectTask) enabled = own(task, name) && (!routes || Object.values(routes).some(list => list.length))
    else if (toggled.has(name)) enabled = own(task, name)
    decided ||= name === collectTask && !!routes
    if (enabled && selected.has(name) && ctx.done.has(name)) { enabled = false; notes.push(`${name} 今日已完成，已跳过`) }
    if (enabled && selected.has(name)) dailyOnce.add(name)
    if (!!task.enabled !== enabled) setEnabled(task, enabled, controller)
    else if (decided && controller && object(task.enabledByController)?.[controller] !== enabled) setEnabled(task, enabled, controller)
    if (enabled) enabledNow.add(name)
  }
  const missing = taskToggles.filter(({ name }) => account.toggles[name] && !tasks.some(task => task.taskName === name) && (!resources || resources.taskSupported(name)))
  if (missing.length) notes.push(`实例中没有任务：${missing.map(task => task.label).join('、')}，对应开关未生效。请在 MaaEnd 中添加这些任务`)

  const useMedication = account.toggles.AutoUseSpMedication
  let medicationWritten = false
  const sanityRunning = tasks.some(task => task.enabled && sanityTasksSet.has(String(task.taskName)))
  for (const task of tasks) {
    const name = String(task.taskName)
    if (!task.enabled || !enabledNow.has(name)) continue
    if (useMedication !== undefined && sanityTasksSet.has(name)) medicationWritten = writeMedication(task, useMedication, resources) || medicationWritten
    if (name === deliveryTask) {
      const values = options(task)
      if (account.deliveryReward !== undefined && (!resources || resources.option('SeizeDeliveryJobsReward'))) values.SeizeDeliveryJobsReward = { type: 'input', values: { Reward: String(account.deliveryReward) } }
      if (account.deliveryCommission && (!resources || resources.option('SeizeDeliveryJobsCommissionSource'))) values.SeizeDeliveryJobsCommissionSource = select(account.deliveryCommission)
    } else if (name === collectTask && routes && resources) writeCollect(task, routes, groups, resources, account.collectMode !== undefined)
    else if (name === 'ProtocolSpace') {
      // Without a strategy each filled field still overrides its own key and the instance keeps its mode.
      if (strategy === 'Inventory' || (!strategy && inventorySet)) {
        if (!resources) throw new Error('无法读取 MaaEnd 的 interface.json，不能写入库存计划')
        writeInventory(task, account, resources, strategy === 'Inventory')
      }
      if (strategy === 'MAS' || (!strategy && sanitySet)) writeSanity(task, account, resources, strategy === 'MAS')
    } else if (name === 'AutoEssence' && essenceFixed) writeEssence(task, account, resources)
  }
  // With the standalone task gone (or absent) the switch only works through the sanity tasks' own option.
  const standalone = tasks.some(task => task.taskName === 'AutoUseSpMedication')
  if (useMedication !== undefined && sanityRunning && !medicationWritten && !standalone) {
    notes.push('当前 MaaEnd 的协议空间与基质刷取任务没有应急理智加强剂选项，「应急理智加强剂」开关未生效')
  }
  return enabledNow
}

function applyGame(tasks: Task[], ctx: OverlayContext, controller: string, notes: string[]) {
  const { game, resources, account } = ctx
  const launch = tasks.find(task => task.taskName === `${pretaskPrefix}${launchPretask}`)
  const launcher = ctx.launcher && (!resources || resources.option('LaunchGamePCLauncherExe')) ? ctx.launcher : undefined
  if (ctx.launcher && !launcher) notes.push('当前 MaaEnd 不支持指定启动器路径，沿用 MaaEnd 自己的设置')
  const wantsLaunchOptions = !!launcher || game.setResolution || game.autoHdr !== 'Unchanged' || !!account.server
  if (wantsLaunchOptions) {
    if (!launch) notes.push('实例里没有“启动游戏”预任务，启动器路径、分辨率、HDR 与区服设置未生效')
    else {
      const values = options(launch)
      if (launcher) {
        values.LaunchGamePCLauncherPath = select('Manual')
        values.LaunchGamePCLauncherExe = { type: 'input', values: { LauncherExe: launcher } }
      }
      const apply = game.setResolution || game.autoHdr !== 'Unchanged'
      if (apply) {
        if (game.autoHdr !== 'Unchanged' && resources && !resources.option('LaunchGamePCAutoHDR')) throw new Error('当前 MaaEnd 不支持自动 HDR 设置，请更新 MaaEnd')
        values.LaunchGamePCGameSetting = { type: 'switch', value: true }
        if (game.autoHdr !== 'Unchanged') values.LaunchGamePCAutoHDR = { type: 'select', value: game.autoHdr }
      }
      if (account.server && (!resources || resources.option('LaunchGamePCRegion'))) values.LaunchGamePCRegion = select(account.server)
    }
  }
  if (game.closeMode === 'keep') {
    for (const task of tasks) if (task.taskName === closeTask) setEnabled(task, false, controller)
    return
  }
  if (game.closeMode !== 'close') return
  const restoreResolution = game.restoreResolution !== 'Off'
  const restoreHdr = game.restoreAutoHdr !== 'Unchanged'
  const close = placeManaged(tasks, closeTask, 'automas-close-game', controller, true)
  if (!restoreResolution && !restoreHdr) return
  const required = ['CloseGamePCApplyGameSetting', ...restoreHdr ? ['CloseGamePCAutoHDR'] : [], ...restoreResolution ? ['CloseGamePCGameSettingDisplayType', 'CloseGamePCGameSettingResolution'] : []]
  if (!resources || !resources.taskSupported(closeTask) || !required.every(option => resources.option(option))) {
    throw new Error('当前 MaaEnd 不支持关闭游戏时恢复所选设置，请更新 MaaEnd 或关闭此设置')
  }
  const values = options(close)
  values.CloseGamePCApplyGameSetting = { type: 'switch', value: true }
  if (restoreHdr) values.CloseGamePCAutoHDR = { type: 'select', caseName: game.restoreAutoHdr }
  if (restoreResolution) {
    const [width, height] = game.restoreResolution === 'Custom' ? [String(game.restoreWidth), String(game.restoreHeight)] : game.restoreResolution.split('x')
    values.CloseGamePCGameSettingDisplayType = select(game.restoreDisplayType)
    values.CloseGamePCGameSettingResolution = { type: 'input', values: { CloseGamePCGameSettingResolutionWidth: width, CloseGamePCGameSettingResolutionHeight: height } }
  }
}

/** Works out which keys of one MXU instance file this run overrides. The host restores them after the run. */
export function overlayConfig(raw: string, ctx: OverlayContext): OverlayResult {
  const { game } = ctx
  const config = object(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  const index = Array.isArray(config?.instances) ? config.instances.findIndex(item => object(item)?.name === ctx.instance) : -1
  const instance = index >= 0 ? object((config!.instances as unknown[])[index]) : undefined
  if (!config || !instance || !Array.isArray(instance.tasks)) throw new Error('所选 MaaEnd 实例的任务列表无法读取')
  const tasks = instance.tasks as Task[]
  if (!tasks.every(task => object(task) && typeof task.taskName === 'string')) throw new Error('MaaEnd 原生任务格式无效')
  const before = JSON.stringify(tasks)
  const controller = typeof instance.controllerName === 'string' ? instance.controllerName : ''
  const originallyEnabled = new Set(tasks.filter(task => task.enabled).map(task => String(task.taskName)))
  const notes: string[] = []
  const dailyOnce = new Set<string>()
  applyQuick(tasks, ctx, controller, notes, dailyOnce)
  applyGame(tasks, ctx, controller, notes)
  const leaves: [KeyPath, unknown][] = []
  if (JSON.stringify(tasks) !== before) leaves.push([['instances', index, 'tasks'], tasks])
  const settings = object(config.settings)
  // The original forces this so a failed attempt's logs hold that attempt only. Restored with the rest after the run.
  const autoClear = !ctx.bundleFailed
  if (game.saveLogBundle && settings && settings.autoClearLogsOnLaunch !== autoClear) leaves.push([['settings', 'autoClearLogsOnLaunch'], autoClear])
  // Task progress is read from the Chinese log lines, as the original does.
  if (settings?.language === 'system') leaves.push([['settings', 'language'], 'zh-CN'])
  const enabled = tasks.filter(task => task.enabled).map(task => String(task.taskName))
  return { leaves, notes,
    enabled, disabled: [...originallyEnabled].filter(name => !enabled.includes(name)), dailyOnce }
}
