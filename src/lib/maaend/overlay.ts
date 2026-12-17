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

/** Which routes run today. Rare and common routes rotate over a three day cycle, as the original does. */
export function selectCollectRoutes(mode: string, selections: Record<CollectGroup['configKey'], string[] | undefined>, groups: CollectGroup[], day: GameDay) {
  const cycle = pythonOrdinal(day) % 3
  const chosen = {} as Record<CollectGroup['configKey'], Set<string>>
  for (const key of ['AutoCollectRoutes', 'AutoCollectCommonRoutes'] as const) {
    const members = groups.filter(group => group.configKey === key)
    const ordered = [...new Set(members.flatMap(group => group.options.map(option => option.value)))].sort(naturalOrder)
    const wanted = new Set(selections[key] ?? members.flatMap(group => group.defaults))
    chosen[key] = new Set(ordered.filter((route, index) => wanted.has(route) && (mode === 'Concentrated' ? cycle === 0 : index % 3 === cycle)))
  }
  return Object.fromEntries(groups.map(group => [group.value, group.options.map(option => option.value).filter(route => chosen[group.configKey].has(route))]))
}

function writeCollect(task: Task, routes: Record<string, string[]>, groups: CollectGroup[], resources: Resources) {
  const values = options(task)
  const names = new Set(groups.map(group => group.value))
  for (const name of Object.keys(values)) if (name.startsWith('AutoCollect') && /(?:Routes|RareItems|CommonItems)$/u.test(name) && !names.has(name)) delete values[name]
  for (const group of groups) values[group.value] = { type: 'checkbox', caseNames: routes[group.value] ?? [] }
  for (const region of new Set(groups.map(group => group.region).filter(Boolean))) {
    values[region] = { type: 'switch', value: groups.some(group => group.region === region && routes[group.value]?.length) }
  }
  const schedule = resources.cases('AutoCollectSchedule')
  if (schedule.length) values.AutoCollectSchedule = { type: 'checkbox', caseNames: schedule.map(item => item.value) }
}

function writeInventory(task: Task, account: AccountSettings, resources: Resources) {
  const inputs = resources.inventoryInputs()
  if (!inputs) throw new Error('当前 MaaEnd 不支持库存计划，请更新 MaaEnd 或改用其他协议空间策略')
  const supplied = JSON.parse(account.inventoryLimits) as Record<string, unknown>
  const known = new Set(inputs.map(item => item.name))
  const unknown = Object.keys(supplied).filter(name => !known.has(name))
  if (unknown.length) throw new Error(`库存目标包含当前 MaaEnd 不支持的材料：${unknown.join('、')}`)
  const values: Record<string, string> = {}
  for (const input of inputs) {
    const value = supplied[input.name] ?? inventoryDefaults[input.name] ?? '0'
    if (typeof value !== 'string' || !new RegExp(input.verify, 'u').test(value)) throw new Error(`库存目标「${input.label || input.name}」的格式或范围不符合当前 MaaEnd 的要求`)
    values[input.name] = value
  }
  if (!Object.values(values).some(value => Number(value) > 0)) throw new Error('库存目标尚未设置，请至少填写一项大于 0 的目标')
  if (!resources.claimModes().some(item => item.value === account.obtainClaim)) throw new Error('库存任务的领取方式已不受当前 MaaEnd 支持，请重新选择')
  const medication = resources.cases('ProtocolSpaceUseSpMedication').some(item => item.value === 'EndTask') ? { ProtocolSpaceUseSpMedication: select(account.toggles.AutoUseSpMedication ? 'UseMedication' : 'EndTask') } : {}
  Object.assign(options(task), {
    ProtocolSpaceMode: select('TargetInventory'), SupplyPlanLimits: { type: 'input', values },
    ProtocolSpaceObtainModeClaim: select(account.obtainClaim), ...medication,
  })
}

function writeSanity(task: Task, account: AccountSettings, resources: Resources | undefined) {
  const values = options(task)
  const supports = (option: string) => !resources || resources.optionSupported('ProtocolSpace', option)
  if (supports('ProtocolSpaceMode')) values.ProtocolSpaceMode = select('ByCount')
  const claim = supports('ProtocolSpaceObtainModeClaim') && !!resources?.option('ProtocolSpaceObtainModeClaim')
  const legacy = supports('ProtocolSpaceObtainMode') && !!resources?.option('ProtocolSpaceObtainMode')
  if (legacy) delete values.ProtocolSpaceSuccessAction
  if (claim) delete values.ProtocolSpaceUsePermit
  if (legacy) values.ProtocolSpaceObtainMode = select('ObtainScaling2')
  if (claim) values.ProtocolSpaceObtainModeClaim = select('ObtainScaling2')
  const type = account.sanityTaskType
  values.ProtocolSpaceTab = select(type)
  if (type === 'CrisisDrills' && resources && !resources.crisisDrills().some(item => item.value === account.crisisDrills)) {
    throw new Error('当前 MaaEnd 不支持所选高阶培养任务，请更新 MaaEnd 或重新选择')
  }
  values.OperatorProgression = select(account.operatorProgression)
  values.WeaponProgression = select(account.weaponProgression)
  values.CrisisDrills = select(account.crisisDrills)
  if (supports('ProtocolSpaceUseSpMedication') && (!resources || resources.option('ProtocolSpaceUseSpMedication'))) {
    values.ProtocolSpaceUseSpMedication = select(account.toggles.AutoUseSpMedication ? 'UseMedication' : 'EndTask')
  }
  const detail = type === 'OperatorProgression' ? account.operatorProgression : type === 'WeaponProgression' ? account.weaponProgression : ''
  const rewards = rewardsSetCases[detail]
  if (rewards && stagesWithRewardsSet.has(detail)) values[rewards[0]] = select(account.rewardsSet === 'RewardsSetB' ? rewards[2] : rewards[1])
}

function writeEssence(task: Task, account: AccountSettings, resources: Resources | undefined) {
  const values = options(task)
  const supports = (option: string) => !resources || resources.optionSupported('AutoEssence', option)
  const hasMenu = !!resources?.option('AutoEssenceMenu')
  const location = account.essenceLocation
  const weapons = account.essenceWeapons
  const menu = account.essenceMenu
  const clearTargets = () => { for (const name of Object.keys(values)) if (name.startsWith('AutoEssenceWeapons') || name.startsWith('AutoEssenceWeaponType')) delete values[name] }
  if (hasMenu) {
    values.AutoEssenceMenu = select(menu)
    delete values.AutoEssenceChooseLocation
    delete values.AutoEssenceSelectLocation
  } else delete values.AutoEssenceMenu
  if (menu !== 'Target' || !hasMenu) { clearTargets(); delete values.AutoEssenceObtainModeClaimOnlyForcedFilter }
  if (menu === 'Target' && hasMenu) {
    clearTargets()
    const selected = new Set(weapons)
    const matched = new Set<string>()
    for (const group of resources?.weaponGroups() ?? []) {
      const members = new Set(group.options.map(item => item.value))
      const chosen = group.options.map(item => item.value).filter(value => selected.has(value))
      chosen.forEach(value => matched.add(value))
      if (!selected.size) continue
      if (supports(group.name)) values[group.name] = { type: 'checkbox', caseNames: chosen }
      if (supports(`AutoEssenceWeaponType${group.value}`)) values[`AutoEssenceWeaponType${group.value}`] = { type: 'switch', value: [...selected].some(value => members.has(value)) }
    }
    const unknown = [...selected].filter(value => !matched.has(value))
    if (unknown.length) throw new Error(`目标武器包含当前 MaaEnd 资源中不存在的选项：${unknown.join('、')}`)
    if (resources?.option('AutoEssenceObtainModeClaimOnlyForcedFilter')) values.AutoEssenceObtainModeClaimOnlyForcedFilter = select('ObtainScaling2')
  } else if (hasMenu && menu === 'Location') {
    if (location && resources?.option('AutoEssenceSelectLocation')) values.AutoEssenceSelectLocation = select(location)
  } else if (resources?.option('AutoEssenceChooseLocation')) {
    if (location) values.AutoEssenceChooseLocation = { type: 'checkbox', caseNames: [location] }
    else delete values.AutoEssenceChooseLocation
  }
  if (resources?.option('AutoUseSpMedication')) values.AutoUseSpMedication = select(account.toggles.AutoUseSpMedication ? 'UseMedication' : 'EndTask')
  delete values.AutoEssenceSpecifiedLocation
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

  const strategy = account.sanityStrategy
  // "Essence today" replaces protocol space with an essence run that uses the essence settings, as the original's plan key did.
  const essenceDay = account.toggles.ProtocolSpace && strategy === 'MAS' && account.sanityTaskType === 'Essence'
  const protocolOn = account.toggles.ProtocolSpace && !essenceDay
  const essenceOn = account.toggles.AutoEssence || essenceDay
  const essenceFixed = account.essenceMode === 'Fixed'
  // An essence day always runs the essence task; with "沿用 MaaEnd 实例" it keeps the instance's own essence settings.
  const essenceForced = essenceDay || essenceFixed
  if (protocolOn && strategy !== 'Native') ensureTask(tasks, 'ProtocolSpace', controller)
  if (essenceOn && essenceForced) ensureTask(tasks, 'AutoEssence', controller)
  const slots = tasks.flatMap((task, index) => sanityTasksSet.has(String(task.taskName)) ? [index] : [])
  const ordered = slots.map(index => tasks[index]).sort((a, b) => Number(a.taskName === 'AutoEssence') - Number(b.taskName === 'AutoEssence'))
  slots.forEach((index, position) => { tasks[index] = ordered[position] })

  let routes: Record<string, string[]> | undefined
  let groups: CollectGroup[] = []
  if (account.toggles.AutoCollect && tasks.some(task => task.taskName === collectTask)) {
    groups = resources?.collectGroups() ?? []
    if (!groups.length) throw new Error('无法读取 MaaEnd 自动采集路线，请检查安装资源或关闭自动采集')
    routes = selectCollectRoutes(account.collectMode, { AutoCollectRoutes: account.collectRoutes, AutoCollectCommonRoutes: account.collectCommonRoutes }, groups, day)
  }
  const selected = new Set([deliveryTask, collectTask, ...account.dailyOnce])
  const configured = new Set<string>()
  const enabledNow = new Set<string>()
  for (const task of tasks) {
    const name = String(task.taskName)
    if (name.startsWith('__MXU_') || name === closeTask || removed.has(name)) continue
    let enabled = !!task.enabled
    if (sanityTasksSet.has(name)) {
      const native = name === 'ProtocolSpace' ? strategy === 'Native' : !essenceForced
      const wanted = name === 'ProtocolSpace' ? protocolOn : essenceOn
      enabled = wanted && (native ? enabled : !configured.has(name))
      if (enabled) configured.add(name)
    } else if (name === collectTask) enabled = account.toggles.AutoCollect && !!routes && Object.values(routes).some(list => list.length)
    else if (toggled.has(name)) enabled = account.toggles[name]
    if (enabled && selected.has(name) && ctx.done.has(name)) { enabled = false; notes.push(`${name} 今日已完成，已跳过`) }
    if (enabled && selected.has(name)) dailyOnce.add(name)
    if (!!task.enabled !== enabled) setEnabled(task, enabled, controller)
    else if (controller && object(task.enabledByController)?.[controller] !== enabled && (toggled.has(name) || sanityTasksSet.has(name))) setEnabled(task, enabled, controller)
    if (enabled) enabledNow.add(name)
  }

  for (const task of tasks) {
    const name = String(task.taskName)
    if (!task.enabled || !enabledNow.has(name)) continue
    if (name === deliveryTask) {
      const values = options(task)
      if (!resources || resources.option('SeizeDeliveryJobsReward')) values.SeizeDeliveryJobsReward = { type: 'input', values: { Reward: String(account.deliveryReward) } }
      if (!resources || resources.option('SeizeDeliveryJobsCommissionSource')) values.SeizeDeliveryJobsCommissionSource = select(account.deliveryCommission)
    } else if (name === collectTask && routes && resources) writeCollect(task, routes, groups, resources)
    else if (name === 'ProtocolSpace' && strategy === 'Inventory') {
      if (!resources) throw new Error('无法读取 MaaEnd 的 interface.json，不能写入库存计划')
      writeInventory(task, account, resources)
    } else if (name === 'ProtocolSpace' && strategy === 'MAS') writeSanity(task, account, resources)
    else if (name === 'AutoEssence' && essenceFixed) writeEssence(task, account, resources)
  }
  return enabledNow
}

function applyGame(tasks: Task[], ctx: OverlayContext, controller: string, notes: string[]) {
  const { game, resources, account } = ctx
  const launch = tasks.find(task => task.taskName === `${pretaskPrefix}${launchPretask}`)
  const wantsLaunchOptions = game.setResolution || game.autoHdr !== 'Unchanged' || (account.quickConfig && !!account.server)
  if (wantsLaunchOptions) {
    if (!launch) notes.push('实例里没有“启动游戏”预任务，分辨率、HDR 与区服设置未生效')
    else {
      const values = options(launch)
      const apply = game.setResolution || game.autoHdr !== 'Unchanged'
      if (apply) {
        if (game.autoHdr !== 'Unchanged' && resources && !resources.option('LaunchGamePCAutoHDR')) throw new Error('当前 MaaEnd 不支持自动 HDR 设置，请更新 MaaEnd')
        values.LaunchGamePCGameSetting = { type: 'switch', value: true }
        if (game.autoHdr !== 'Unchanged') values.LaunchGamePCAutoHDR = { type: 'select', value: game.autoHdr }
      }
      if (account.quickConfig && account.server && (!resources || resources.option('LaunchGamePCRegion'))) values.LaunchGamePCRegion = select(account.server)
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
  const { game, account } = ctx
  const none = { leaves: [], notes: [], enabled: [], disabled: [], dailyOnce: new Set<string>() }
  const wantsGame = game.setResolution || game.autoHdr !== 'Unchanged' || game.closeMode !== 'native' || game.saveLogBundle
  if (!account.quickConfig && !wantsGame) return none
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
  if (account.quickConfig) applyQuick(tasks, ctx, controller, notes, dailyOnce)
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
