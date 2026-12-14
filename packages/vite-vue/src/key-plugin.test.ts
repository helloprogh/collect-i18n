import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import type { ResolvedConfig } from 'vite'
import { collectI18nKeyPlugin } from './key-plugin.js'

// A bundled CLI must start even when Vite exists only in the target project.
// Fail module loading if the plugin reintroduces a runtime Vite dependency.
vi.mock('vite', () => { throw new Error('Vite must remain a type-only dependency of the key plugin') })

describe('collectI18nKeyPlugin', () => {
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
    expect(resolve('vue', '/src/main.js', {})).toBeUndefined()
    expect(load(facade)).toContain('export * from "vue-i18n"')
    expect(load(facade)).not.toContain('/@fs/')
    expect((plugin.transformIndexHtml as { handler: Function }).handler()).toBeUndefined()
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