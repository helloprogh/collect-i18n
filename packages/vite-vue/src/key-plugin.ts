import path from 'node:path'
import type { Plugin } from 'vite'

export interface CollectI18nKeyPluginOptions {
  projectRoot: string
  i18nModule: string
  i18nExport?: string
  runtimeImport: string
}

const BOOTSTRAP_ID = 'virtual:collect-i18n/key-bootstrap'
const RESOLVED_BOOTSTRAP_ID = `\0${BOOTSTRAP_ID}`

/**
 * Injects a capture bootstrap into the dev server without rewriting application
 * source, Vue templates, or translation call expressions.
 */
export function collectI18nKeyPlugin(options: CollectI18nKeyPluginOptions): Plugin {
  const projectRoot = path.resolve(options.projectRoot)
  const i18nModule = path.resolve(projectRoot, options.i18nModule)
  const i18nSpecifier = `/@fs/${i18nModule.replaceAll('\\', '/')}`
  const exportName = options.i18nExport ?? 'i18n'
  const runtimeFile = options.runtimeImport.startsWith('/@fs/')
    ? options.runtimeImport.slice('/@fs/'.length)
    : undefined

  return {
    configResolved(config) {
      // Extend Vite's resolved defaults instead of replacing its automatic
      // workspace allow list. Keep Vite type-only: packaged CLI commands load
      // the target project's Vite dynamically and must not require it at startup.
      for (const directory of [projectRoot, path.dirname(i18nModule), ...(runtimeFile ? [path.dirname(runtimeFile)] : [])]) {
        if (!config.server.fs.allow.includes(directory)) config.server.fs.allow.push(directory)
      }
    },
    name: 'collect-i18n:key-capture',
    enforce: 'pre',
    apply: 'serve',
    resolveId(id) {
      return id === BOOTSTRAP_ID ? RESOLVED_BOOTSTRAP_ID : undefined
    },
    load(id) {
      if (id !== RESOLVED_BOOTSTRAP_ID) return undefined
      return [
        `import * as __collectI18nModule from ${JSON.stringify(i18nSpecifier)};`,
        `const __collectI18n = __collectI18nModule[${JSON.stringify(exportName)}];`,
        `import { installI18nKeyCapture, createKeyScanner } from ${JSON.stringify(options.runtimeImport)};`,
        `if (!__collectI18n?.global) throw new Error(${JSON.stringify(`[collect-i18n] Expected export ${JSON.stringify(exportName)} with a global Composer from ${options.i18nModule}`)});`,
        `window.__COLLECT_I18N_KEYS__?.destroy();`,
        `const __collectI18nRestore = installI18nKeyCapture(__collectI18n.global);`,
        `const __collectI18nScanner = createKeyScanner();`,
        `const __collectI18nApi = { registry: __collectI18nScanner.registry, rescan: __collectI18nScanner.scan, destroy: () => { __collectI18nScanner.destroy(); __collectI18nRestore(); if (window.__COLLECT_I18N_KEYS__ === __collectI18nApi) delete window.__COLLECT_I18N_KEYS__; } };`,
        `window.__COLLECT_I18N_KEYS__ = __collectI18nApi;`,
        `if (import.meta.hot) import.meta.hot.dispose(() => __collectI18nApi.destroy());`,
      ].join('\n')
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        return [{
          tag: 'script',
          attrs: { type: 'module' },
          children: `import ${JSON.stringify(BOOTSTRAP_ID)};`,
          injectTo: 'head-prepend',
        }]
      },
    },
  }
}

export default collectI18nKeyPlugin