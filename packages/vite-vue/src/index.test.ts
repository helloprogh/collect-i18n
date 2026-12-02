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
    const loaded = plugin.load?.('\0virtual:collect-i18n/key-capture');
    expect(loaded).toContain('/@fs/workspace/app/src/i18n/index.ts');
    expect(loaded).toContain('installVueI18nKeyCapture');
    expect(loaded).toContain('__collectI18nModule');
    expect(loaded).not.toContain('instrumentVueSfc');
    expect(loaded).not.toContain('t(');
  });

  it('is active only for the Vite dev server', () => {
    const plugin = collectI18nVuePlugin({ i18nModule: 'src/i18n/index.ts' });
    expect(plugin.apply?.({}, { command: 'serve', mode: 'development' } as never)).toBe(true);
    expect(plugin.apply?.({}, { command: 'build', mode: 'production' } as never)).toBe(false);
  });
});
