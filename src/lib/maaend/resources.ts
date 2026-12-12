import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { loadProject } from '../../shared/maa/project.ts'

type Project = Awaited<ReturnType<typeof loadProject>>
type Raw = Record<string, unknown>
export type Choice = { value: string; label: string }
export type CollectGroup = { value: string; label: string; region: string; configKey: 'AutoCollectRoutes' | 'AutoCollectCommonRoutes'; options: Choice[]; defaults: string[] }
export type InventoryInput = { name: string; label: string; verify: string }

const object = (value: unknown): Raw | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : undefined
const list = (value: unknown): Raw[] => Array.isArray(value) ? value.map(object).filter((item): item is Raw => !!item) : []

/** What the installed MaaEnd declares in interface.json. The original reads the same files to decide what it may write. */
export class Resources {
  readonly project: Project
  constructor(project: Project) { this.project = project }

  get version() { return this.project.version ?? '' }
  get name() { return this.project.name }
  option(name: string) { return object(this.project.options.get(name)) }
  taskSupported(task: string) { return this.project.tasks.some(item => item.name === task) }
  pretaskSupported(task: string) { return this.project.pretasks.some(item => item.name === task) }
  /** Option names are prefixed by their task, so existence in the merged option table is what the original's per-file lookup amounts to. */
  optionSupported(_task: string, option: string) { return this.project.options.has(option) }
  label(value: unknown, fallback: string) { return this.project.translate(value, fallback) ?? fallback }

  cases(option: string): Choice[] {
    return list(this.option(option)?.cases).flatMap(item => typeof item.name === 'string' ? [{ value: item.name, label: this.label(item.label, item.name) }] : [])
  }

  /** Display name (as MaaEnd prints it in logs) to task name. */
  taskNames(): Map<string, string> {
    const names = new Map<string, string>()
    for (const task of this.project.tasks) names.set(normalizeName(this.label(task.label, task.name)), task.name)
    return names
  }

  crisisDrills() { return this.cases('CrisisDrills') }
  essenceMenus() { return this.cases('AutoEssenceMenu') }
  essenceLocations() { return this.cases('AutoEssenceSelectLocation').length ? this.cases('AutoEssenceSelectLocation') : this.cases('AutoEssenceChooseLocation') }
  claimModes() { return this.cases('ProtocolSpaceObtainModeClaim') }
  servers() { return this.cases('LaunchGamePCRegion') }
  /** What MaaEnd prints when colour matching fails (filters or HDR). */
  colorMatchFailed() { return this.project.translate('$task.SceneManager.focus.color_match_failed_prefix') || undefined }

  /** Target weapon groups: one checkbox per weapon type, named AutoEssenceWeapons<Group>. */
  weaponGroups() {
    return [...this.project.options].flatMap(([name]) => {
      if (!name.startsWith('AutoEssenceWeapons')) return []
      const group = name.slice('AutoEssenceWeapons'.length)
      const switchLabel = this.option(`AutoEssenceWeaponType${group}`)?.label
      return group ? [{ value: group, name, label: this.label(switchLabel, group), options: this.cases(name) }] : []
    })
  }

  collectGroups(): CollectGroup[] {
    const groups: CollectGroup[] = []
    for (const [name, option] of this.project.options) {
      if (!name.startsWith('AutoCollect') || option.type !== 'checkbox') continue
      let configKey: CollectGroup['configKey'], region = ''
      if (name === 'AutoCollectRoutes') configKey = 'AutoCollectRoutes'
      else if (/(?:RareRoutes|RareItems)$/u.test(name)) { configKey = 'AutoCollectRoutes'; region = name.replace(/(?:RareRoutes|RareItems)$/u, '') }
      else if (/(?:CommonRoutes|CommonItems)$/u.test(name)) {
        configKey = 'AutoCollectCommonRoutes'; region = name.replace(/(?:CommonRoutes|CommonItems)$/u, '')
        if (region === 'AutoCollect') region = ''
      } else continue
      const options = this.cases(name)
      const defaults = Array.isArray(option.default_case) ? option.default_case.filter((item): item is string => typeof item === 'string') : options.map(item => item.value)
      groups.push({ value: name, label: this.label(option.label, name), region, configKey, options, defaults })
    }
    return groups
  }

  inventoryInputs(): InventoryInput[] | undefined {
    const mode = this.cases('ProtocolSpaceMode')
    const limits = this.option('SupplyPlanLimits')
    if (!mode.some(item => item.value === 'TargetInventory') || limits?.type !== 'input') return undefined
    const inputs = list(limits.inputs).flatMap(item => typeof item.name === 'string'
      ? [{ name: item.name, label: this.label(item.label, item.name).replace(/!\[[^\]]*\]\([^)]*\)/gu, '').trim(), verify: typeof item.verify === 'string' ? item.verify : '^\\d+$' }]
      : [])
    return inputs.length ? inputs : undefined
  }
}

export function normalizeName(value: string) {
  return value.replace(/<[^>]*>/gu, '').replace(/[\u{1f000}-\u{1faff}⌀-⏿☀-➿⬀-⯿️‍⃣]/gu, '').replace(/\s+/gu, '').trim()
}

const cache = new Map<string, { at: number; stamp: number; resources: Resources }>()

export async function loadResources(root: string): Promise<Resources | undefined> {
  const path = join(root, 'interface.json')
  const stamp = await stat(path).then(info => info.mtimeMs, () => undefined)
  if (stamp === undefined) return undefined
  const cached = cache.get(root)
  if (cached && cached.stamp === stamp && Date.now() - cached.at < 30_000) return cached.resources
  try {
    const resources = new Resources(await loadProject(path, { confined: true }))
    cache.set(root, { at: Date.now(), stamp, resources })
    return resources
  } catch { return undefined }
}

export async function requireResources(root: string): Promise<Resources> {
  const resources = await loadResources(root)
  if (!resources) throw new Error('无法读取 MaaEnd 的 interface.json，请确认安装目录完整')
  return resources
}
