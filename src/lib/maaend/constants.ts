/** Names and defaults mirrored from the original AUTO-MAS MaaEnd adapter (config/user.py, constants.py). */

export type TaskToggle = { name: string; label: string; default: boolean; group: string }

const groups: { label: string; tasks: [string, string][] }[] = [
  { label: '理智作战', tasks: [['ProtocolSpace', '协议空间（库存保持）'], ['AutoEssence', '基质刷取'], ['AutoUseSpMedication', '应急理智加强剂']] },
  { label: '基建任务', tasks: [['DijiangRewards', '基建任务'], ['DeliveryJobs', '转交委托'], ['SellProduct', '售卖产品'],
    ['AutoStockpile', '自动囤货'], ['AutoStockStaple', '购买稳定物资']] },
  { label: '信用收支', tasks: [['VisitFriends', '拜访好友'], ['CreditShoppingN2', '信用点购物']] },
  { label: '前台任务', tasks: [['AutoEcoFarm', '生态农场'], ['AutoSell', '售卖弹性物资'], ['EnvironmentMonitoring', '环境监测'], ['TrialOfSwordmancy', '选剑演武']] },
  { label: '奖励领取', tasks: [['DailyRewards', '日常奖励领取'], ['ResourceRecycleStation', '资源回收站']] },
  { label: '数据统计', tasks: [['PullCountCalculator', '抽数计算']] },
]

const offByDefault = new Set(['AutoEssence', 'PullCountCalculator'])

/** Tasks the original lets users switch on and off, in the original's order. SeizeDeliveryJobs and AutoCollect follow. */
export const taskToggles: TaskToggle[] = [
  ...groups.flatMap(group => group.tasks.map(([name, label]) => ({ name, label, default: !offByDefault.has(name), group: group.label }))),
  { name: 'SeizeDeliveryJobs', label: '抢委托送货', default: true, group: '送货' },
  { name: 'AutoCollect', label: '自动采集', default: true, group: '采集' },
]

export const deliveryTask = 'SeizeDeliveryJobs'
export const collectTask = 'AutoCollect'
export const toggleKey = (name: string) => `if${name}`

export const sanityTaskTypes = [
  { value: 'OperatorProgression', label: '干员养成' }, { value: 'WeaponProgression', label: '武器养成' },
  { value: 'CrisisDrills', label: '危境预演' }, { value: 'Essence', label: '基质刷取' },
]
export const operatorProgressions = [
  { value: 'OperatorEXP', label: '干员经验' }, { value: 'Promotions', label: '干员进阶' },
  { value: 'T-Creds', label: '钱币收集' }, { value: 'SkillUp', label: '技能提升' },
]
export const weaponProgressions = [{ value: 'WeaponEXP', label: '武器经验' }, { value: 'WeaponTune', label: '武器进阶' }]
export const crisisDrillFallback = [
  { value: 'AdvancedProgression1', label: '高阶培养 I - D96钢样品四' }, { value: 'AdvancedProgression2', label: '高阶培养 II - 超距辉映管' },
  { value: 'AdvancedProgression3', label: '高阶培养 III - 快子遴捡晶格' }, { value: 'AdvancedProgression4', label: '高阶培养 IV - 象限拟合液' },
  { value: 'AdvancedProgression5', label: '高阶培养 V - 三相纳米片' },
]
export const rewardsSets = [{ value: 'RewardsSetA', label: '奖励组 A' }, { value: 'RewardsSetB', label: '奖励组 B' }]
export const essenceMenus = [{ value: 'Random', label: '随机' }, { value: 'Location', label: '指定地点' }, { value: 'Target', label: '目标武器' }]
export const sanityStrategies = [
  { value: 'Inventory', label: '库存保持（按库存目标）' }, { value: 'MAS', label: '指定任务（固定或计划表）' }, { value: 'Native', label: '沿用 MaaEnd 实例设置' },
]
export const collectModes = [{ value: 'Distributed', label: '分散（三日轮换）' }, { value: 'Concentrated', label: '集中（三日一次）' }]
export const commissionSources = [{ value: 'Unlimited', label: '不限' }, { value: 'WulingCity', label: '武陵城' }, { value: 'TestArea', label: '测试区' }]
export const pushLogModes = [{ value: '关闭', label: '关闭' }, { value: '逐条', label: '逐条' }, { value: '汇总', label: '汇总' }]

export const stagesWithRewardsSet = new Set(['OperatorEXP', 'Promotions', 'SkillUp', 'WeaponTune'])

/** Which case each option takes for reward set A and B, per detailed sanity task. */
export const rewardsSetCases: Record<string, [option: string, a: string, b: string]> = {
  OperatorEXP: ['OperatorEXPRewardsSetOption', 'CognitiveCarriers', 'AdvancedCombatRecord'],
  Promotions: ['PromotionsRewardsSetOption', 'Protoset', 'Protodisk'],
  SkillUp: ['SkillUpRewardsSetOption', 'Protohedron', 'Protoprism'],
  WeaponTune: ['WeaponTuneRewardsSetOption', 'HeavyCastDie', 'CastDie'],
}

/** Fixed to MaaEnd 2.36.0-beta.1 SupplyPlanLimits defaults, as in the original. */
export const inventoryDefaults: Record<string, string> = {
  SupplyPlanLimit_T_CREDS: '3580000', SupplyPlanLimit_PROTOHEDRON: '1100', SupplyPlanLimit_PROTOPRISM: '920',
  SupplyPlanLimit_COGNITIVE_CARRIER_EXP: '2100000', SupplyPlanLimit_COMBAT_RECORD_EXP: '1500000', SupplyPlanLimit_PROTOSET: '120',
  SupplyPlanLimit_PROTODISK: '65', SupplyPlanLimit_WEAPON_EXP: '5000000', SupplyPlanLimit_HEAVY_CAST_DIE: '100', SupplyPlanLimit_CAST_DIE: '45',
  SupplyPlanLimit_WARP_PLASMA_COATED_SLIDE: '260', SupplyPlanLimit_TRIPHASIC_NANOFLAKE: '260', SupplyPlanLimit_QUADRANT_FITTING_FLUID: '260',
  SupplyPlanLimit_TACHYON_SCREENING_LATTICE: '260', SupplyPlanLimit_D96_STEEL_SAMPLE_4: '260', SupplyPlanLimit_METADIASTIMA_PHOTOEMISSION_TUBE: '260',
}

export const resolutions = [
  { value: 'Off', label: '不恢复' }, { value: '1920x1080', label: '1920x1080' }, { value: '2560x1440', label: '2560x1440' },
  { value: '3840x2160', label: '3840x2160' }, { value: 'Custom', label: '自定义' },
]
export const hdrModes = [{ value: 'Unchanged', label: '不改动' }, { value: 'Disable', label: '关闭' }, { value: 'Enable', label: '开启' }]
export const displayTypes = [{ value: 'Window', label: '窗口' }, { value: 'Fullscreen', label: '全屏' }]
export const closeModes = [
  { value: 'native', label: '沿用 MaaEnd 实例设置' }, { value: 'close', label: '结束后关闭游戏' }, { value: 'keep', label: '结束后保留游戏' },
]

export const pretaskPrefix = '__MXU_PRETASK__'
export const launchPretask = 'LaunchGamePC'
export const closeTask = 'CloseGamePC'

/** MaaEnd counts its in-game day from UTC+4. */
const utc4 = 4 * 3600_000
export const gameClock = (now: Date) => new Date(now.getTime() + utc4)
export const dayKey = (now: Date) => gameClock(now).toISOString().slice(0, 10)

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const weekdays = [['Monday', '周一'], ['Tuesday', '周二'], ['Wednesday', '周三'], ['Thursday', '周四'], ['Friday', '周五'], ['Saturday', '周六'], ['Sunday', '周日']] as const

/** Python date.toordinal(): 0001-01-01 is 1. */
export function ordinal(now: Date) {
  const clock = gameClock(now)
  return Math.floor(Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate()) / 86_400_000) + 719_163
}
export const weekdayName = (now: Date) => weekdayNames[gameClock(now).getUTCDay()]
