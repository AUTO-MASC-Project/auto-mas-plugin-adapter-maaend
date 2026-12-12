import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { dayKey, taskToggles } from './constants.ts'
import { loadResources, type Choice } from './resources.ts'
import type { PlanStore } from './plans.ts'

/** Shared state the plugin entry hands over once the host services are ready. */
export const runtime: { dataDir?: string; store?: PlanStore } = {}

/* ---------- Instance file overlay, with a journal so a crash cannot leave the overlay behind ---------- */

type Journal = { path: string; original: string; written: string }

const journalName = (path: string) => `${createHash('sha256').update(path.toLowerCase()).digest('hex').slice(0, 24)}.json`
const journalDirectory = () => {
  if (!runtime.dataDir) throw new Error('MaaEnd 插件尚未就绪')
  return join(runtime.dataDir, 'maaend-overlay')
}

async function atomicWrite(path: string, text: string) {
  JSON.parse(text.replace(/^﻿/u, ''))
  const temporary = `${path}.masc.tmp`
  await writeFile(temporary, text, 'utf8')
  try { await rename(temporary, path) } catch (error) { await unlink(temporary).catch(() => {}); throw error }
}

async function settle(entry: Journal) {
  const current = await readFile(entry.path, 'utf8').catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
  if (current === undefined || current === entry.original) return
  await atomicWrite(entry.path, entry.original)
}

/** Puts back the instance file of a run that died before it could clean up. */
export async function recoverOverlays(log: (line: string) => void = () => {}) {
  if (!runtime.dataDir) return
  const directory = journalDirectory()
  for (const name of (await readdir(directory).catch(() => [] as string[])).filter(item => item.endsWith('.json'))) {
    try {
      await settle(JSON.parse(await readFile(join(directory, name), 'utf8')) as Journal)
      await unlink(join(directory, name))
      log('已还原上次中断运行遗留的 MaaEnd 实例配置')
    } catch (error) { log(`还原遗留的 MaaEnd 实例配置失败：${(error as Error).message}`) }
  }
}

/** Writes the overlay and returns the way back. The original text is kept in the journal until it is restored. */
export async function applyOverlay(path: string, original: string, overlay: string) {
  await recoverOverlays()
  const directory = journalDirectory()
  await mkdir(directory, { recursive: true })
  const entry: Journal = { path, original, written: overlay }
  const file = join(directory, journalName(path))
  await writeFile(file, JSON.stringify(entry), 'utf8')
  try { await atomicWrite(path, overlay) }
  catch (error) { await unlink(file).catch(() => {}); throw error }
  return async () => {
    await settle(entry)
    await unlink(file).catch(() => {})
  }
}

/* ---------- Tasks that only run once a day ---------- */

const dailyCollection = 'maaend-daily'
type Daily = { id: string; day: string; tasks: string[] }

export function completedToday(owner: string, now: Date): ReadonlySet<string> {
  const record = runtime.store?.get<Daily>(dailyCollection, owner)
  return new Set(record && record.day === dayKey(now) ? record.tasks : [])
}

export function recordCompleted(owner: string, names: Iterable<string>, now: Date) {
  if (!runtime.store) return
  const day = dayKey(now)
  const record = runtime.store.get<Daily>(dailyCollection, owner)
  const tasks = new Set(record?.day === day ? record.tasks : [])
  for (const name of names) tasks.add(name)
  runtime.store.put<Daily>(dailyCollection, { id: owner, day, tasks: [...tasks] })
}

/* ---------- Failure log bundle ---------- */

const bundleFailed = new Set<string>()
export const bundleFailedFor = (root: string) => bundleFailed.has(root.toLowerCase())

type Entry = [path: string, member: string]

async function collect(directory: string, prefix: string, options: { suffixes?: string[]; recursive?: boolean } = {}): Promise<Entry[]> {
  const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return [] as string[]; throw error })
  const entries: Entry[] = []
  for (const name of names.sort()) {
    const path = join(directory, name)
    const info = await lstat(path)
    if (info.isSymbolicLink()) continue
    const member = prefix ? `${prefix}/${name}` : name
    if (info.isDirectory() && options.recursive) entries.push(...await collect(path, member, options))
    else if (info.isFile() && (!options.suffixes || options.suffixes.some(suffix => name.toLowerCase().endsWith(suffix)))) entries.push([path, member])
  }
  return entries.sort((a, b) => a[1].localeCompare(b[1]))
}

/** The same selection MXU exports: root logs, config, sub-folder logs, then the newest screenshots. */
async function bundleEntries(root: string) {
  const debug = join(root, 'debug')
  const folders = (await readdir(debug, { withFileTypes: true }).catch(() => [])).filter(item => item.isDirectory() && !item.isSymbolicLink()).map(item => item.name).sort()
  const entries: Entry[] = [
    ...await collect(debug, '', { suffixes: ['.log', '.dmp'] }),
    ...await collect(join(root, 'config'), 'config', { recursive: true }),
  ]
  for (const name of folders) entries.push(...await collect(join(debug, name), name, { suffixes: ['.log', '.json', '.dmp'], recursive: true }))
  for (const name of ['on_error', 'vision']) {
    const images = await collect(join(debug, name), name, { suffixes: ['.png', '.jpg', '.jpeg'] })
    const dated = await Promise.all(images.map(async item => [item, (await stat(item[0])).mtimeMs] as const))
    entries.push(...dated.sort((a, b) => b[1] - a[1]).map(item => item[0]))
  }
  return entries
}

const safeName = (value: unknown) => typeof value === 'string' ? value.replace(/[\\/:*?"<>|]/gu, '_').replace(/^[. ]+|[. ]+$/gu, '').slice(0, 100) : ''
const stampOf = (name: string) => /-(\d{8}-\d{6})$/u.exec(name)?.[1]
const timestamp = (now: Date) => now.toISOString().replace(/[-:]/gu, '').replace(/^(\d{8})T(\d{6}).*$/u, '$1-$2')

/** Saves one ZIP of the run's logs under `destination` and keeps the 10 most recent. Returns the file name. */
export async function saveLogBundle(root: string, destination: string, now = new Date()): Promise<string | undefined> {
  if (process.platform !== 'win32') throw new Error('日志打包需要 Windows')
  if (!isAbsolute(destination)) throw new Error('日志包保存目录必须是绝对路径')
  const entries = await bundleEntries(root)
  if (!entries.length) return undefined
  const project = await readFile(join(root, 'interface.json'), 'utf8').then(text => JSON.parse(text.replace(/^﻿/u, '')) as Input, () => ({} as Input))
  const version = safeName(project.version)
  const name = `${safeName(project.name) || 'mxu'}-logs${version ? `-${version}` : ''}-${timestamp(now)}`
  await mkdir(destination, { recursive: true })
  const staging = join(destination, `${name}.staging`)
  await rm(staging, { recursive: true, force: true })
  try {
    for (const [path, member] of entries) {
      const target = resolve(staging, ...member.split('/'))
      if (relative(staging, target).startsWith('..')) continue
      await mkdir(dirname(target), { recursive: true })
      await copyFile(path, target)
    }
    const archive = join(destination, `${name}.zip`)
    await new Promise<void>((accept, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Compress-Archive -Path (Join-Path $env:MAS_STAGING "*") -DestinationPath $env:MAS_ARCHIVE -Force'],
    { env: { ...process.env, MAS_STAGING: staging, MAS_ARCHIVE: archive }, windowsHide: true, timeout: 300_000 }, error => error ? reject(error) : accept()))
    const kept = (await readdir(destination)).filter(item => /\.zip$/iu.test(item) && stampOf(basename(item, '.zip'))).sort((a, b) =>
      stampOf(basename(b, '.zip'))!.localeCompare(stampOf(basename(a, '.zip'))!))
    for (const old of kept.slice(10)) if (old !== basename(archive)) await unlink(join(destination, old)).catch(() => {})
    return basename(archive)
  } finally { await rm(staging, { recursive: true, force: true }).catch(() => {}) }
}

export function noteBundle(root: string, ok: boolean) {
  if (ok) bundleFailed.delete(root.toLowerCase())
  else bundleFailed.add(root.toLowerCase())
}

/* ---------- Option lists read from the installed MaaEnd ---------- */

const unique = (items: Choice[]) => [...new Map(items.map(item => [item.value, item])).values()]

export async function resourceOptions(root: string, name: string): Promise<Choice[]> {
  const resources = await loadResources(root)
  if (!resources) return []
  switch (name) {
    case 'servers': return resources.servers()
    case 'crisis': return resources.crisisDrills()
    case 'claim': return resources.claimModes()
    case 'locations': return resources.essenceLocations()
    case 'weapons': return unique(resources.weaponGroups().flatMap(group => group.options.map(item => ({ value: item.value, label: `${group.label} · ${item.label}` }))))
    case 'collect.rare': return unique(resources.collectGroups().filter(group => group.configKey === 'AutoCollectRoutes').flatMap(group => group.options))
    case 'collect.common': return unique(resources.collectGroups().filter(group => group.configKey === 'AutoCollectCommonRoutes').flatMap(group => group.options))
    default: return []
  }
}

export const toggleLabels = new Map(taskToggles.map(task => [task.name, task.label]))
