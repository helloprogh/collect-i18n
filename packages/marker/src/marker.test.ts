import { describe, expect, it } from 'vitest';
import { encodeKeyMarker, extractKeyMarkers } from './index.js';

describe('deterministic key marker', () => {
  it('maps equal keys to equal markers and different keys to different markers', () => {
    expect(encodeKeyMarker('common.save')).toBe(encodeKeyMarker('common.save'));
    expect(encodeKeyMarker('common.save')).not.toBe(encodeKeyMarker('editor.save'));
  });
  it('round-trips unicode keys without depending on rendered text', () => {
    for (const key of ['common.save', '表单.姓名', 'emoji.😀', 'a/b.c_1']) {
      const value = '保存' + encodeKeyMarker(key);
      const result = extractKeyMarkers(value);
      expect(result.cleanText).toBe('保存');
      expect(result.markers.map(marker => marker.key)).toEqual([key]);
    }
  });
  it('supports multiple markers in one string', () => {
    const result = extractKeyMarkers('A' + encodeKeyMarker('a') + 'B' + encodeKeyMarker('b'));
    expect(result.cleanText).toBe('AB');
    expect(result.markers.map(marker => marker.key)).toEqual(['a', 'b']);
  });
  it('does not remove malformed marker-like data', () => {
    const damaged = 'visible\u2063\u2060\u2063not-a-payload\u2063\u2062\u2063';
    expect(extractKeyMarkers(damaged).cleanText).toBe(damaged);
    expect(extractKeyMarkers(damaged).markers).toHaveLength(0);
  });
  it('rejects empty and oversized keys', () => {
    expect(() => encodeKeyMarker('')).toThrow();
    expect(() => encodeKeyMarker('x'.repeat(4097))).toThrow();
  });
});
