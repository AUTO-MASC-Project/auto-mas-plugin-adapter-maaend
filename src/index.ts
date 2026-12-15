import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { field, runner, text, ui, type FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { maaEndInstances, maaEndNativeConfiguration, maaEndNativePlan, maaEndProgram, maaEndTaskChoices, maaend, updateMaaEndTask } from './lib/game-plugins/maaend.ts'
import { openNativeEditor } from './shared/game-plugins/native.ts'
import { readNativeConfigurationFile, registerNativeConfiguration } from '@auto-mas/plugin-sdk/server/native-config'
import { scopedProfileOptions } from '@auto-mas/plugin-sdk/server/profile-options'
import { planActions, planQueries, usePlanStore, type PlanStore } from './lib/maaend/plans.ts'
import { resourceOptions, runtime } from './lib/maaend/runtime.ts'
import { store } from '@auto-mas/plugin-sdk/server/features'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

export default function createFeature({ dataDir }: FeatureRuntime) {
  runtime.dataDir = dataDir
  return adapterFeature(maaend, { apply(ctx) {
    ctx.inject(['mas.storage-core'], scope => {
      scope.effect(() => {
        const plans = store(scope) as unknown as PlanStore
        runtime.store = plans
        usePlanStore(plans)
        return () => { runtime.store = undefined; usePlanStore(undefined) }
      })
    })
    for (const name of ['servers', 'crisis', 'claim', 'locations', 'weapons', 'collect.rare', 'collect.common']) {
      scopedProfileOptions(ctx, maaend.id, `maaend.opt.${name}`, async input => resourceOptions((await maaEndProgram(input)).installRoot, name))
    }
    ctx.inject(['mas.ui'], scope => ui(scope).scope(scope, undefined, planQueries, planActions))
    scopedProfileOptions(ctx, maaend.id, 'maaend.instances', async input => maaEndInstances((await maaEndProgram(input)).installRoot))
    registerNativeConfiguration(ctx, dataDir, maaend.id, maaEndNativeConfiguration, updateMaaEndTask)
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      ui(scope).scope(scope, undefined, {
        'maaend.native.tasks': async input => {
          const script = scripts.get(text(input, 'scriptId', '托管 ID'))
          if (!script || script.adapter !== maaend.id) throw new Error('未找到对应 MaaEnd 托管')
          const source = await maaEndNativeConfiguration(script.adapterConfig as Input ?? {})
          return maaEndTaskChoices(await readNativeConfigurationFile(source), text(input, 'instance', '实例'))
        },
        'maaend.native.plan': input => {
        const script = scripts.get(text(input, 'scriptId', '托管 ID'))
        if (!script || script.adapter !== maaend.id) throw new Error('未找到对应 MaaEnd 托管')
        const instance = input.instance
        if (instance !== undefined && typeof instance !== 'string') throw new Error('MaaEnd 实例名称无效')
        return maaEndNativePlan(script.adapterConfig as Input ?? {}, instance)
      } })
    })
    ctx.inject(['mas.ui', 'mas.runner'], scope => ui(scope).panel(scope, maaend.id, [
      { type: 'form', title: 'MaaEnd 原生配置', action: 'maaend.open', result: true, submitLabel: '打开 MaaEnd',
        fields: [field('command', 'MaaEnd.exe', { required: true, kind: 'hostpath' })] },
    ], {}, { async 'maaend.open'(input) {
      const { command, installRoot } = await maaEndProgram(input)
      const release = runner(scope).claimInstallation(installRoot)
      try { await openNativeEditor(command, installRoot, release) }
      catch (error) { release(); throw error }
      return { message: '已在后端主机打开 MaaEnd' }
    } }))
  } })
}
