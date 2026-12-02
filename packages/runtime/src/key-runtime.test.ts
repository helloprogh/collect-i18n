import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { encodeKeyMarker } from '@collect-i18n/marker';
import { KeyRegistry } from './key-registry.js';
import { installKeyCollectorRuntime, scanKeyMarkers } from './key-scanner.js';

function makeVisible(element: Element): void {\n  Object.defineProperty(element, 'getBoundingClientRect', { value: () => ({ x: 10, y: 10, width: 80, height: 24, top: 10, right: 90, bottom: 34, left: 10, toJSON: () => ({}) }) });\n}\n\ndescribe('KeyRegistry', () => {
  it('uses the key as identity and deduplicates repeated positions', () => {
    const dom = new JSDOM('<button>保存</button>');
    const element = dom.window.document.querySelector('button')!;\n    makeVisible(element);
    const registry = new KeyRegistry();
    const marker = { key: 'common.save', version: 1, start: 0, end: 1 };
    registry.register({ key: marker.key, element, source: 'text', marker, text: '保存' });
    registry.register({ key: marker.key, element, source: 'text', marker, text: '保存' });
    expect(registry.get('common.save')?.bindings.size).toBe(1);
    expect(registry.getVisibleTargets('common.save')).toHaveLength(1);
    expect(registry.get('common.save')?.status).toBe('pending');
    registry.markCaptured('common.save');
    expect(registry.getVisibleTargets('common.save')).toHaveLength(0);
    dom.window.close();
  });

  it('does not merge different keys with identical rendered text', () => {
    const dom = new JSDOM('<button>保存</button><button>保存</button>');
    const buttons = dom.window.document.querySelectorAll('button');\n    buttons.forEach(makeVisible);
    const registry = new KeyRegistry();
    for (const [index, key] of ['common.save', 'editor.save'].entries()) {
      registry.register({
        key, element: buttons[index]!, source: 'text',
        marker: { key, version: 1, start: 0, end: 1 }, text: '保存',
      });
    }
    expect(registry.snapshot().map(item => item.key).sort()).toEqual(['common.save', 'editor.save']);
    dom.window.close();
  });
});

describe('DOM marker scanner', () => {
  it('finds markers in text nodes and supported attributes', () => {
    const dom = new JSDOM(
      '<button title="帮助' + encodeKeyMarker('common.help') + '">保存' +
      encodeKeyMarker('common.save') + '</button>',
    );
    makeVisible(dom.window.document.querySelector('button')!);
    const registry = new KeyRegistry();
    scanKeyMarkers(dom.window.document, registry);
    expect(registry.getVisibleTargets('common.save')).toHaveLength(1);
    expect(registry.getVisibleTargets('common.help')).toHaveLength(1);
    dom.window.close();
  });

  it('observes dynamic DOM insertions and removes detached bindings', async () => {
    const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
    const runtime = installKeyCollectorRuntime(dom.window.document);
    const button = dom.window.document.createElement('button');\n    makeVisible(button);
    button.textContent = '保存' + encodeKeyMarker('common.save');
    dom.window.document.querySelector('main')!.append(button);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(runtime.targets('common.save')).toHaveLength(1);
    button.remove();
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(runtime.targets('common.save')).toHaveLength(0);
    runtime.destroy();
    dom.window.close();
  });
});
