import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import type { ResolvedConfig } from 'vite'
import { collectI18nKeyPlugin } from './key-plugin.js'

// A bundled CLI must start even when Vite exists only in the target project.
// Fail module loading if the plugin reintroduces a runtime Vite dependency.
vi.mock('vite', () => { throw new Error('Vite must remain a type-only dependency of the key plugin') })

describe('collectI18nKeyPlugin', () => {
  function bootstrap(i18nExport?: string) {
    const plugin = collectI18nKeyPlugin({
      projectRoot: '/project', i18nModule: 'src/i18n.js', i18nExport, runtimeImport: '/@fs/runtime/index.js',
    })
    const source = (plugin.load as (id: string) => string)('\0virtual:collect-i18n/key-bootstrap')
    return new Function('__collectI18nModule', 'attachI18nInstance', 'window',
      source.replace(/^import .*;$/gm, '').replaceAll('import.meta.hot', 'undefined'))
  }

  it('uses the default Vue I18n instance when the conventional named export is absent or unrelated', () => {
    const instance = { global: {} }
    const named = { global: { locale: 'zh' } }
    const attach = vi.fn()
    bootstrap()({ default: instance }, attach, {})
    bootstrap('i18n')({ i18n: { messages: {} }, default: instance }, attach, {})
    bootstrap('i18n')({ i18n: named, default: instance }, attach, {})
    bootstrap('default')({ i18n: named, default: instance }, attach, {})
    expect(attach.mock.calls).toEqual([[instance], [instance], [named], [instance]])
  })

  it('reports a missing custom export and preserves the actual browser exception for attach failures', () => {
    const page = {}
    const instance = { global: {} }
    const attach = vi.fn(() => { throw new Error('Composer unavailable') })
    expect(() => bootstrap('custom')({ default: instance }, attach, page)).toThrow(/Expected export "custom"/)
    expect(page).toMatchObject({
      __COLLECT_I18N_SETUP__: 'missing-export',
      __COLLECT_I18N_SETUP_ERROR__: expect.stringMatching(/Expected export "custom".*src\/i18n\.js.*default/),
    })
    expect(attach).not.toHaveBeenCalled()
    expect(() => bootstrap()({ default: instance }, attach, page)).toThrow('Composer unavailable')
    expect(page).toMatchObject({
      __COLLECT_I18N_SETUP__: 'attach-failed', __COLLECT_I18N_SETUP_ERROR__: 'Composer unavailable',
    })
  })

  it('distinguishes a failing createI18n call from a nonfatal capture error in auto mode', () => {
    const plugin = collectI18nKeyPlugin({
      projectRoot: '/project', i18nModule: 'auto', runtimeImport: '/@fs/runtime/index.js',
    })
    const source = (plugin.load as (id: string) => string)('\0virtual:collect-i18n/vue-i18n')
    const facade = new Function('original', 'attachI18nInstance', 'window', 'console',
      source.replace(/^(?:import .*;|export \* .*;)$/gm, '').replaceAll('export function', 'function')
        .replaceAll('import.meta.hot', 'undefined') + '\nreturn createI18n;')
    const page = {}
    const failed = facade(() => { throw new Error('bad locale') }, vi.fn(), page, console)
    expect(() => failed()).toThrow('bad locale')
    expect(page).toMatchObject({ __COLLECT_I18N_SETUP__: 'factory-failed', __COLLECT_I18N_SETUP_ERROR__: 'bad locale' })
    const instance = { global: {} }
    const log = { error: vi.fn() }
    const create = facade(() => instance, () => { throw new Error('missing handler') }, page, log)
    expect(create()).toBe(instance)
    expect(page).toMatchObject({ __COLLECT_I18N_SETUP__: 'attach-failed', __COLLECT_I18N_SETUP_ERROR__: 'missing handler' })
  })

  it('safely loads unusual export names and paths without interpolating executable code', () => {
    const exportName = `default'; throw new Error('injected'); //`
    const plugin = collectI18nKeyPlugin({
      projectRoot: '/project', i18nModule: "src/it's-i18n.ts", i18nExport: exportName,
      runtimeImport: '/@fs/runtime/index.js',
    })
    const load = plugin.load as (id: string) => string | undefined
    const source = load('\0virtual:collect-i18n/key-bootstrap')!
    const instance = { global: {} }
    const attach = vi.fn()
    const execute = new Function('__collectI18nModule', 'attachI18nInstance', 'window',
      source.replace(/^import .*;$/gm, '').replaceAll('import.meta.hot', 'undefined'))
    execute({ [exportName]: instance }, attach)
    expect(attach).toHaveBeenCalledWith(instance)
    expect(() => execute({ default: instance }, attach, {})).toThrow(/Expected export/)
    expect(source).toContain('import.meta.hot.dispose')
  })

  it('extends resolved fs access without replacing workspace defaults or user roots', () => {
    const runtimeFile = path.resolve('runtime/index.js')
    const plugin = collectI18nKeyPlugin({ projectRoot: '.', i18nModule: 'src/i18n.ts', runtimeImport: '/@fs/' + runtimeFile.replaceAll('\\', '/') })
    expect(plugin.config).toBeUndefined()
    const allow = ['/workspace-default', '/custom-user-root']
    const config = { server: { fs: { allow } } } as ResolvedConfig
    const configure = plugin.configResolved as (config: ResolvedConfig) => void
    configure(config)
    configure(config)
    expect(config.server.fs.allow).toBe(allow)
    expect(allow.slice(0, 2)).toEqual(['/workspace-default', '/custom-user-root'])
    expect(allow).toContain(path.resolve('.'))
    expect(allow).toContain(path.resolve('src'))
    expect(allow.map(value => path.normalize(value))).not.toContain(path.dirname(runtimeFile))
    expect(allow).toHaveLength(new Set(allow).size)
  })

  it.each(['auto', 'src/i18n/index.ts'])('intercepts the client factory without an HTML entry for %s', i18nModule => {
    const plugin = collectI18nKeyPlugin({ projectRoot: '/missing', i18nModule, runtimeImport: '/@fs/runtime/index.js' })
    const resolve = (plugin.resolveId as { handler: Function }).handler
    const load = plugin.load as (id: string) => string | undefined
    const facade = resolve('vue-i18n', '/src/main.js', {})
    expect(facade).toBe('\0virtual:collect-i18n/vue-i18n')
    expect(resolve('vue-i18n', facade, {})).toBeUndefined()
    expect(resolve('vue-i18n', '/src/main.js', { ssr: true })).toBeUndefined()
    expect(resolve('vue-i18n', '/src/main.js', { scan: true })).toBeUndefined()
    const adapter = resolve('axios', '/src/client.ts', {})
    expect(adapter).toBe('\0virtual:collect-i18n/axios')
    expect(resolve('axios', adapter, {})).toBeUndefined()
    expect(resolve('axios', '/src/client.ts', { ssr: true })).toBeUndefined()
    expect(resolve('axios', '/src/client.ts', { scan: true })).toBeUndefined()
    expect(resolve('axios', undefined, {})).toBeUndefined()
    expect(resolve('axios/unsafe/adapters/xhr.js', '/src/client.ts', {})).toBeUndefined()
    expect(load(adapter)).toContain("export * from 'axios'")
    expect(resolve('vue', '/src/main.js', {})).toBeUndefined()
    expect(load(facade)).toContain('export * from "vue-i18n"')
    expect(load(facade)).not.toContain('/@fs/')
    expect((plugin.transformIndexHtml as { handler: Function }).handler()).toBeUndefined()
  })

  it.each(['auto', 'src/i18n.ts'])('attaches a scoped composer and restores it on disposal with %s', i18nModule => {
    const plugin = collectI18nKeyPlugin({ projectRoot: '.', i18nModule, runtimeImport: '/@fs/runtime/index.js' })
    const resolve = (plugin.resolveId as { handler: Function }).handler
    const source = (plugin.load as (id: string) => string)(resolve('vue-i18n', '/src/Panel.vue', {}))
    const load = new Function('originalUseI18n', 'attachScopedComposer', 'window', 'getCurrentScope', 'onScopeDispose',
      source.replace(/^(?:import .*;|export \* .*;)$/gm, '').replaceAll('export function', 'function')
        .replaceAll('import.meta.hot', 'undefined') + '\nreturn useI18n;')
    const composer = {}
    const original = vi.fn(() => composer)
    const release = vi.fn()
    const attach = vi.fn(() => release)
    const dispose = vi.fn()
    const use = load(original, attach, {}, () => ({}), dispose)
    const options = { useScope: 'local' }
    expect(use(options)).toBe(composer)
    expect(original).toHaveBeenCalledWith(options)
    expect(attach).toHaveBeenCalledWith(composer)
    expect(dispose).toHaveBeenCalledWith(release)
  })

  it('only runs in Vite serve mode', () => {
    const plugin = collectI18nKeyPlugin({
      projectRoot: '/project',
      i18nModule: 'src/i18n/index.ts',
      runtimeImport: '/@fs/runtime/index.js',
    })
    expect(plugin.apply).toBe('serve')
  })

  it('injects a bootstrap without a transform hook', () => {
    const plugin = collectI18nKeyPlugin({
      projectRoot: '/project',
      i18nModule: 'src/i18n/index.ts',
      runtimeImport: '/@fs/runtime/index.js',
    })
    expect(plugin.transform).toBeUndefined()
    expect(plugin.transformIndexHtml).toBeDefined()
  })
})
