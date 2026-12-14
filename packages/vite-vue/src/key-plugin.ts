import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

export interface CollectI18nKeyPluginOptions {
  projectRoot: string
  i18nModule: string
  i18nExport?: string
  runtimeImport: string
}

const FACADE = '\0virtual:collect-i18n/vue-i18n'
const RUNTIME = 'virtual:collect-i18n/runtime'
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

  // Older CLI versions always persisted the TypeScript example path, even
  // in JS apps that create their instance inside main.js without exporting it.
  const automatic = options.i18nModule === 'auto' ||
    (options.i18nModule === 'src/i18n/index.ts' && exportName === 'i18n' && !existsSync(i18nModule))
  const runtime = JSON.stringify(runtimeFile ? RUNTIME : options.runtimeImport)
  return {
    configResolved(config) {
      // Extend Vite's resolved defaults instead of replacing its automatic
      // workspace allow list. Keep Vite type-only: packaged CLI commands load
      // the target project's Vite dynamically and must not require it at startup.
      for (const directory of automatic ? [projectRoot] : [projectRoot, path.dirname(i18nModule)]) {
        if (!config.server.fs.allow.includes(directory)) config.server.fs.allow.push(directory)
      }
    },
    name: 'collect-i18n:key-capture',
    enforce: 'pre',
    apply: 'serve',
    resolveId: {
      order: 'pre',
      handler(id, importer, resolveOptions) {
        if (runtimeFile && id === RUNTIME) return '\0' + RUNTIME
        if (!automatic) return id === BOOTSTRAP_ID ? RESOLVED_BOOTSTRAP_ID : undefined
        // Let Vite resolve/optimize the original dependency from the facade.
        // Don't alter SSR, dependency scans or config loading.
        if (id !== 'vue-i18n' || !importer || importer === FACADE || resolveOptions.ssr) return
        if ('scan' in resolveOptions && resolveOptions.scan) return
        return FACADE
      },
    },
    load(id) {
      // The runtime is a standalone browser bundle. Serve only its contents,
      // without exposing its installation directory through server.fs.allow.
      if (runtimeFile && id === '\0' + RUNTIME) {
        return readFileSync(runtimeFile, 'utf8').replace(/^\/\/# sourceMappingURL=.*$/m, '')
      }
      if (automatic && id === FACADE) {
        return [
          'import { createI18n as original } from "vue-i18n";',
          'export * from "vue-i18n";',
          `import { attachI18nInstance } from ${runtime};`,
          'if (typeof window !== "undefined") window.__COLLECT_I18N_SETUP__ = "factory-loaded";',
          'export function createI18n(...args) {',
          '  const instance = original(...args);',
          '  if (typeof window !== "undefined") {',
          '    try { attachI18nInstance(instance); }',
          '    catch (error) { window.__COLLECT_I18N_SETUP__ = "attach-failed"; console.error("[collect-i18n]", error); }',
          '  }',
          '  return instance;',
          '}',
          'if (import.meta.hot) import.meta.hot.dispose(() => window.__COLLECT_I18N_KEYS__?.destroy());',
        ].join('\n')
      }
      if (automatic || id !== RESOLVED_BOOTSTRAP_ID) return undefined
      return [
        `import * as __collectI18nModule from ${JSON.stringify(i18nSpecifier)};`,
        `import { attachI18nInstance } from ${runtime};`,
        `const __collectI18n = __collectI18nModule[${JSON.stringify(exportName)}]${exportName === 'i18n' ? ' ?? __collectI18nModule.default' : ''};`,
        'if (!__collectI18n?.global) {',
        '  window.__COLLECT_I18N_SETUP__ = "missing-export";',
        `  throw new Error(${JSON.stringify(`[collect-i18n] Expected export ${JSON.stringify(exportName)} with a global Composer from ${options.i18nModule}`)});`,
        '}',
        'const capture = attachI18nInstance(__collectI18n);',
        'if (import.meta.hot) import.meta.hot.dispose(() => capture.destroy());',
      ].join('\n')
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        if (automatic) return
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