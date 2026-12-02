import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { resolveRuntimeImport, runtimeImportFilePath } from './runtime-import.js';
import type { CollectI18nVuePluginOptions } from './types.js';

const PUBLIC_BOOTSTRAP_ID = 'virtual:collect-i18n/key-capture';
const RESOLVED_BOOTSTRAP_ID = '\0' + PUBLIC_BOOTSTRAP_ID;
const FS_PREFIX = '/@fs/';

function asViteFsPath(value: string): string {
  return value.startsWith(FS_PREFIX) ? value : FS_PREFIX + value.replaceAll('\\', '/');
}

function resolvePackageEntry(specifier: string): string {
  try { return fileURLToPath(import.meta.resolve(specifier)); }
  catch { return specifier; }
}

export function collectI18nVuePlugin(options: CollectI18nVuePluginOptions): Plugin {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
  const runtimeImport = resolveRuntimeImport(options.runtimeImport);
  const resolvedMarkerImport = options.markerImport ?? resolvePackageEntry('@collect-i18n/marker');
  const markerImport = resolvedMarkerImport.startsWith('/')
    ? asViteFsPath(resolvedMarkerImport)
    : resolvedMarkerImport;
  const runtimeFile = runtimeImportFilePath(runtimeImport);
  const markerFile = runtimeImportFilePath(markerImport);
  const i18nFile = path.resolve(projectRoot, options.i18nModule);
  const i18nImport = asViteFsPath(i18nFile);
  const exportName = options.i18nExport ?? 'i18n';

  return {
    name: 'collect-i18n:key-capture',
    enforce: 'pre',
    apply(_config, environment) {
      return options.enabled !== false && environment.command === 'serve';
    },
    config() {
      const allow = [projectRoot];
      if (runtimeFile) allow.push(path.dirname(runtimeFile));
      if (markerFile) allow.push(path.dirname(markerFile));
      return { server: { fs: { allow } } };
    },
    resolveId(id) {
      return id === PUBLIC_BOOTSTRAP_ID ? RESOLVED_BOOTSTRAP_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_BOOTSTRAP_ID) return undefined;
      return [
        `import * as __collectI18nModule from ${JSON.stringify(i18nImport)};`,
        `import { installVueI18nKeyCapture } from ${JSON.stringify(markerImport)};`,
        `import { installKeyCollectorRuntime } from ${JSON.stringify(runtimeImport)};`,
        `const __collectI18nInstance = __collectI18nModule[${JSON.stringify(exportName)}];`,
        `if (!__collectI18nInstance?.global?.getPostTranslationHandler || !__collectI18nInstance?.global?.setPostTranslationHandler) throw new Error('Collect I18n: configured vue-i18n instance/export not found or unsupported');`,
        `installVueI18nKeyCapture(__collectI18nInstance.global);`,
        `if (typeof document !== 'undefined') window.__COLLECT_I18N__ = installKeyCollectorRuntime(document);`,
      ].join('\n');
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        return [{ tag: 'script', attrs: { type: 'module' }, children: `import ${JSON.stringify(PUBLIC_BOOTSTRAP_ID)};`, injectTo: 'head-prepend' }];
      },
    },
  };
}

export { resolveRuntimeImport } from './runtime-import.js';
export type { CollectI18nVuePluginOptions } from './types.js';
export default collectI18nVuePlugin;
