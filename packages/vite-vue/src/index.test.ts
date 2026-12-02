import { describe, expect, it } from 'vitest';
import { collectI18nVuePlugin } from './index.js';

describe('collectI18nVuePlugin', () => {
  it('injects a bootstrap that reuses the configured i18n module instance', () => {
    const plugin = collectI18nVuePlugin({
      projectRoot: '/workspace/app',
      i18nModule: 'src/i18n/index.ts',
      i18nExport: 'i18n',
      runtimeImport: '/@fs/workspace/tool/runtime/index.js',
      markerImport: '/@fs/workspace/tool/marker/index.js',
    });
    const loadHook = plugin.load as (id: string) => string | undefined;
    const loaded = loadHook('\0virtual:collect-i18n/key-capture');
    expect(loaded).toContain('/@fs/workspace/app/src/i18n/index.ts');
    expect(loaded).toContain('installVueI18nKeyCapture');
    expect(loaded).toContain('__collectI18nModule');
    expect(loaded).not.toContain('instrumentVueSfc');
    expect(loaded).not.toContain('t(');
  });

  it('is active only for the Vite dev server', () => {
    const plugin = collectI18nVuePlugin({ i18nModule: 'src/i18n/index.ts' });
    const applyHook = plugin.apply as (config: unknown, environment: { command: 'serve' | 'build'; mode: string }) => boolean;
    expect(applyHook({}, { command: 'serve', mode: 'development' })).toBe(true);
    expect(applyHook({}, { command: 'build', mode: 'production' })).toBe(false);
  });
});
