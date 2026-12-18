import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { field, runner, text, ui, type FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { maaEndKind, maaEndNativeConfiguration, maaEndNativePlan, maaEndProgram, maaEndProvider, maaend, updateMaaEndTask } from './lib/game-plugins/maaend.ts'
import type { Environment } from '@auto-mas/plugin-sdk/server/environment'
import { openNativeEditor } from './shared/game-plugins/native.ts'
import { registerNativeConfiguration } from '@auto-mas/plugin-sdk/server/native-config'
import { runtime, type DailyStore } from './lib/maaend/runtime.ts'
import { store } from '@auto-mas/plugin-sdk/server/features'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

export default function createFeature({ dataDir }: FeatureRuntime) {
  runtime.dataDir = dataDir
  return adapterFeature(maaend, { apply(ctx) {
    ctx.inject(['mas.storage-core'], scope => {
      scope.effect(() => {
        runtime.store = store(scope) as unknown as DailyStore
        return () => { runtime.store = undefined }
      })
    })
    registerNativeConfiguration(ctx, dataDir, maaend.id, maaEndNativeConfiguration, updateMaaEndTask)
    ctx.inject(['mas.environment'], scope => {
      const environment = scope.get('mas.environment') as Environment
      scope.effect(() => environment.installations.register(maaEndKind, maaEndProvider))
    })
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      ui(scope).scope(scope, undefined, {
        'maaend.native.plan': input => {
          const script = scripts.get(text(input, 'scriptId', '托管 ID'))
          if (!script || script.adapter !== maaend.id) throw new Error('未找到对应 MaaEnd 托管')
          const instance = input.instance
          if (instance !== undefined && typeof instance !== 'string') throw new Error('MaaEnd 实例名称无效')
          return maaEndNativePlan(script.installationId ? scripts.installation(script.installationId) : undefined, script.adapterConfig as Input ?? {}, instance)
        },
      })
    })
    ctx.inject(['mas.ui', 'mas.runner'], scope => ui(scope).panel(scope, maaend.id, [
      { type: 'form', title: 'MaaEnd 原生配置', action: 'maaend.open', result: true, submitLabel: '打开 MaaEnd',
        fields: [field('path', 'MaaEnd 安装目录', { required: true, kind: 'hostpath', directory: true })] },
    ], {}, { async 'maaend.open'(input) {
      const { command, installRoot } = await maaEndProgram({ path: text(input, 'path', 'MaaEnd 安装目录') })
      const release = runner(scope).claimInstallation(installRoot)
      try { await openNativeEditor(command, installRoot, release) }
      catch (error) { release(); throw error }
      return { message: '已在后端主机打开 MaaEnd' }
    } }))
  } })
}
