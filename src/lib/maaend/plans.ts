import { randomUUID } from 'node:crypto'
import type { Component, Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import {
  crisisDrillFallback, operatorProgressions, ordinal, rewardsSets, sanityTaskTypes, weekdayName, weaponProgressions, weekdays,
} from './constants.ts'
import type { AccountSettings } from './settings.ts'

/** The original's plan key: what one day of a MaaEnd plan asks the sanity tasks to do. */
export type PlanKey = {
  SanityTaskType: 'OperatorProgression' | 'WeaponProgression' | 'CrisisDrills' | 'Essence'
  OperatorProgression: string; WeaponProgression: string; CrisisDrills: string; RewardsSetOption: string
  AutoEssenceMenu: 'Random' | 'Location' | 'Target'; AutoEssenceSpecifiedLocation: string; AutoEssenceTargetWeapons: string[]
}
export type Plan = { id: string; name: string; mode: 'ALL' | 'Weekly' | 'Rotate'; rotateDays: number; slots: Record<string, PlanKey> }

/** The slice of the host database these plans need. */
export type PlanStore = {
  list<T extends { id: string }>(collection: string): T[]
  get<T extends { id: string }>(collection: string, id: string): T | undefined
  put<T extends { id: string }>(collection: string, entry: T): T
  remove(collection: string, id: string): void
}

export const planCollection = 'maaend-plans'
let planStore: PlanStore | undefined
export const usePlanStore = (store: PlanStore | undefined) => { planStore = store }

export const defaultKey = (): PlanKey => ({
  SanityTaskType: 'OperatorProgression', OperatorProgression: 'OperatorEXP', WeaponProgression: 'WeaponEXP', CrisisDrills: 'AdvancedProgression1',
  RewardsSetOption: 'RewardsSetA', AutoEssenceMenu: 'Location', AutoEssenceSpecifiedLocation: '', AutoEssenceTargetWeapons: [],
})

const slotNames = ['ALL', ...weekdays.map(([name]) => name), ...Array.from({ length: 31 }, (_, index) => `Day${index + 1}`)]
const slotLabel = (slot: string) => slot === 'ALL' ? '每天' : weekdays.find(([name]) => name === slot)?.[1] ?? `第 ${slot.replace(/^Day/u, '')} 天`
const modeLabels = { ALL: '每天相同', Weekly: '按星期', Rotate: '多天轮换' } as const

export function currentSlot(plan: Pick<Plan, 'mode' | 'rotateDays'>, now: Date) {
  if (plan.mode === 'ALL') return 'ALL'
  if (plan.mode === 'Weekly') return weekdayName(now)
  return `Day${ordinal(now) % plan.rotateDays + 1}`
}

export function planKeyFor(plan: Plan, now: Date): PlanKey { return { ...defaultKey(), ...plan.slots[currentSlot(plan, now)] } }

function lookup(id: string) {
  const plan = planStore?.get<Plan>(planCollection, id)
  if (!plan) throw new Error('引用的计划表不存在，请重新选择')
  return plan
}

export function fixedSanityKey(settings: AccountSettings): PlanKey {
  return { ...defaultKey(), SanityTaskType: settings.sanityTaskType as PlanKey['SanityTaskType'], OperatorProgression: settings.operatorProgression,
    WeaponProgression: settings.weaponProgression, CrisisDrills: settings.crisisDrills, RewardsSetOption: settings.rewardsSet }
}

/** The key the protocol space task runs with today, or undefined when today's plan asks for essence instead. */
export function sanityKey(settings: AccountSettings, now: Date): PlanKey {
  return settings.sanityPlan === 'Fixed' ? fixedSanityKey(settings) : planKeyFor(lookup(settings.sanityPlan), now)
}

/** The essence key for today. Undefined means leave the essence task as the instance has it, or skip it when the plan says so. */
export function essenceKey(settings: AccountSettings, now: Date): PlanKey | null {
  if (settings.essencePlan === 'Native') return null
  if (settings.essencePlan === 'Fixed') {
    return { ...defaultKey(), SanityTaskType: 'Essence', AutoEssenceMenu: settings.essenceMenu as PlanKey['AutoEssenceMenu'],
      AutoEssenceSpecifiedLocation: settings.essenceLocation, AutoEssenceTargetWeapons: settings.essenceWeapons }
  }
  const key = planKeyFor(lookup(settings.essencePlan), now)
  return key.SanityTaskType === 'Essence' ? key : null
}

export function describeKey(key: PlanKey) {
  const label = sanityTaskTypes.find(item => item.value === key.SanityTaskType)?.label ?? key.SanityTaskType
  if (key.SanityTaskType === 'Essence') {
    const target = key.AutoEssenceMenu === 'Target' ? `目标武器 ${key.AutoEssenceTargetWeapons.length} 项` : key.AutoEssenceMenu === 'Location' ? key.AutoEssenceSpecifiedLocation || '未指定地点' : '随机'
    return `${label}：${target}`
  }
  const detail = key.SanityTaskType === 'OperatorProgression' ? operatorProgressions.find(item => item.value === key.OperatorProgression)?.label
    : key.SanityTaskType === 'WeaponProgression' ? weaponProgressions.find(item => item.value === key.WeaponProgression)?.label
      : crisisDrillFallback.find(item => item.value === key.CrisisDrills)?.label ?? key.CrisisDrills
  return `${label}：${detail ?? ''}（${rewardsSets.find(item => item.value === key.RewardsSetOption)?.label ?? key.RewardsSetOption}）`
}

const text = (input: Input, key: string, label: string, required = true) => {
  const value = input[key]
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (required) throw new Error(`请填写${label}`)
  return ''
}
const oneOf = (value: unknown, options: { value: string }[], label: string) => {
  if (typeof value !== 'string' || !options.some(item => item.value === value)) throw new Error(`${label}无效`)
  return value
}

function parseKey(input: Input): PlanKey {
  const type = oneOf(input.SanityTaskType, sanityTaskTypes, '任务类型') as PlanKey['SanityTaskType']
  const key = defaultKey()
  key.SanityTaskType = type
  if (type === 'Essence') {
    key.AutoEssenceMenu = oneOf(input.AutoEssenceMenu ?? 'Location', [{ value: 'Random' }, { value: 'Location' }, { value: 'Target' }], '基质刷取模式') as PlanKey['AutoEssenceMenu']
    key.AutoEssenceSpecifiedLocation = text(input, 'AutoEssenceSpecifiedLocation', '地点', false)
    key.AutoEssenceTargetWeapons = typeof input.AutoEssenceTargetWeapons === 'string'
      ? [...new Set(input.AutoEssenceTargetWeapons.split(/[\n,]+/u).map(item => item.trim()).filter(Boolean))] : []
    if (key.AutoEssenceMenu === 'Target' && !key.AutoEssenceTargetWeapons.length) throw new Error('目标武器模式至少需要一件目标武器')
    return key
  }
  key.OperatorProgression = oneOf(input.OperatorProgression ?? key.OperatorProgression, operatorProgressions, '干员养成任务')
  key.WeaponProgression = oneOf(input.WeaponProgression ?? key.WeaponProgression, weaponProgressions, '武器养成任务')
  key.CrisisDrills = text(input, 'CrisisDrills', '危境预演任务', false) || key.CrisisDrills
  if (!/^[\w-]{1,80}$/u.test(key.CrisisDrills)) throw new Error('危境预演任务标识无效')
  key.RewardsSetOption = oneOf(input.RewardsSetOption ?? key.RewardsSetOption, rewardsSets, '奖励组')
  return key
}

function planOptions(extra: { value: string; label: string }[]) {
  const plans = planStore?.list<Plan>(planCollection) ?? []
  return [...extra, ...plans.map(plan => ({ value: plan.id, label: plan.name }))]
}

export const planQueries = {
  'maaend.plans.sanity': () => planOptions([{ value: 'Fixed', label: '固定（使用账号里的设置）' }]),
  'maaend.plans.essence': () => planOptions([{ value: 'Fixed', label: '固定（使用账号里的设置）' }, { value: 'Native', label: '沿用 MaaEnd 实例' }]),
  'maaend.plans.pick': () => planOptions([]),
  'maaend.plans.list': () => (planStore?.list<Plan>(planCollection) ?? []).map(plan => {
    const now = new Date()
    const slot = currentSlot(plan, now)
    return { id: plan.id, name: plan.name, mode: modeLabels[plan.mode], rotateDays: plan.mode === 'Rotate' ? plan.rotateDays : '',
      today: describeKey(planKeyFor(plan, now)), slots: Object.keys(plan.slots).map(item => `${slotLabel(item)}${item === slot ? '（今天）' : ''}`).join('、') || '尚未设置' }
  }),
}

export const planActions = {
  'maaend.plan.save'(input: Input) {
    if (!planStore) throw new Error('计划表存储不可用')
    const existing = typeof input.planId === 'string' && input.planId ? lookup(input.planId) : undefined
    const mode = oneOf(input.mode ?? existing?.mode ?? 'ALL', Object.entries(modeLabels).map(([value]) => ({ value })), '模式') as Plan['mode']
    const rotate = input.rotateDays ?? existing?.rotateDays ?? 7
    if (typeof rotate !== 'number' || !Number.isInteger(rotate) || rotate < 1 || rotate > 31) throw new Error('轮换天数必须是 1 到 31 的整数')
    const plan: Plan = { id: existing?.id ?? randomUUID(), name: text(input, 'name', '计划表名称', !existing) || existing!.name, mode, rotateDays: rotate, slots: { ...existing?.slots } }
    if (plan.name.length > 80) throw new Error('计划表名称不能超过 80 个字符')
    planStore.put(planCollection, plan)
    return { message: existing ? '计划表已更新' : '计划表已创建', 计划表: plan.name }
  },
  'maaend.plan.slot'(input: Input) {
    const plan = lookup(text(input, 'planId', '计划表'))
    const slot = oneOf(input.slot, slotNames.map(value => ({ value })), '计划日')
    plan.slots[slot] = parseKey(input)
    planStore!.put(planCollection, plan)
    return { message: '已保存', 计划日: slotLabel(slot), 内容: describeKey(plan.slots[slot]) }
  },
  'maaend.plan.delete'(input: Input) {
    const plan = lookup(text(input, 'planId', '计划表'))
    if (input.confirmed !== true) throw new Error('请确认删除所选计划表')
    planStore!.remove(planCollection, plan.id)
    return { message: '计划表已删除，引用它的账号运行前需要重新选择', 计划表: plan.name }
  },
}

const slotOptions = slotNames.map(value => ({ value, label: slotLabel(value) }))
const planField = (extra: Partial<Field> = {}): Field => ({ key: 'planId', label: '计划表', kind: 'select', source: 'maaend.plans.pick', ...extra })

export const planComponents: Component[] = [
  { type: 'table', title: 'MaaEnd 计划表', query: 'maaend.plans.list', columns: [{ key: 'name', label: '名称' }, { key: 'mode', label: '模式' },
    { key: 'rotateDays', label: '轮换天数' }, { key: 'today', label: '今天的安排' }, { key: 'slots', label: '已设置的日子' }] },
  { type: 'form', title: '新建或修改计划表', action: 'maaend.plan.save', submitLabel: '保存计划表', result: true, fields: [
    planField({ label: '要修改的计划表（留空新建）' }),
    { key: 'name', label: '名称', maxLength: 80 },
    { key: 'mode', label: '模式', kind: 'select', options: Object.entries(modeLabels).map(([value, label]) => ({ value, label })), default: 'ALL' },
    { key: 'rotateDays', label: '轮换天数（多天轮换时使用）', kind: 'number', default: 7, min: 1, max: 31, step: 1 },
  ] },
  { type: 'form', title: '设置计划日内容', action: 'maaend.plan.slot', submitLabel: '保存这一天', result: true, fields: [
    planField({ required: true }),
    { key: 'slot', label: '计划日', kind: 'select', options: slotOptions, required: true, default: 'ALL', hint: '“每天”用于模式“每天相同”，星期用于“按星期”，第 N 天用于“多天轮换”。日期以游戏时间 UTC+4 计。' },
    { key: 'SanityTaskType', label: '任务类型', kind: 'select', options: sanityTaskTypes, default: 'OperatorProgression' },
    { key: 'OperatorProgression', label: '干员养成任务', kind: 'select', options: operatorProgressions, default: 'OperatorEXP', visibleWhen: { key: 'SanityTaskType', equals: 'OperatorProgression' } },
    { key: 'WeaponProgression', label: '武器养成任务', kind: 'select', options: weaponProgressions, default: 'WeaponEXP', visibleWhen: { key: 'SanityTaskType', equals: 'WeaponProgression' } },
    { key: 'CrisisDrills', label: '危境预演任务标识', default: 'AdvancedProgression1', maxLength: 80, pattern: '\\s*[\\w-]+\\s*', patternHint: '只能包含字母、数字、下划线和连字符', visibleWhen: { key: 'SanityTaskType', equals: 'CrisisDrills' }, hint: '例如 AdvancedProgression1 至 AdvancedProgression5，以所装 MaaEnd 声明为准。' },
    { key: 'RewardsSetOption', label: '奖励组', kind: 'select', options: rewardsSets, default: 'RewardsSetA' },
    { key: 'AutoEssenceMenu', label: '基质刷取模式', kind: 'select', options: [{ value: 'Location', label: '指定地点' }, { value: 'Target', label: '目标武器' }, { value: 'Random', label: '随机' }], default: 'Location', visibleWhen: { key: 'SanityTaskType', equals: 'Essence' } },
    { key: 'AutoEssenceSpecifiedLocation', label: '基质刷取地点标识', visibleWhen: { key: 'AutoEssenceMenu', equals: 'Location' } },
    { key: 'AutoEssenceTargetWeapons', label: '目标武器标识（每行一项）', kind: 'textarea', visibleWhen: { key: 'AutoEssenceMenu', equals: 'Target' } },
  ] },
  { type: 'form', title: '删除计划表', action: 'maaend.plan.delete', submitLabel: '删除计划表', result: true, fields: [
    planField({ required: true }), { key: 'confirmed', label: '确认删除', kind: 'boolean' },
  ] },
]
