import type { Plugin } from 'vite';

export interface CollectI18nVuePluginOptions {
  enabled?: boolean | 'serve';
  projectRoot?: string;
  i18nModule: string;
  i18nExport?: string;
  runtimeImport?: string;
  markerImport?: string;
}

