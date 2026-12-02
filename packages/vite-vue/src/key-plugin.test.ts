import { describe, expect, it } from 'vitest'
import { collectI18nKeyPlugin } from './key-plugin.js'

describe('collectI18nKeyPlugin', () => {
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