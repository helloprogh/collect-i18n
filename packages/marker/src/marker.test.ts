import { describe, expect, it } from 'vitest'
import { appendKeyMarker, decodeKeyMarkers, encodeKeyMarker } from './index.js'

describe('key marker protocol', () => {
  it('is deterministic and reversible for distinct keys', () => {
    const first = encodeKeyMarker('common.save')
    expect(first).toBe(encodeKeyMarker('common.save'))
    expect(first).not.toBe(encodeKeyMarker('editor.save'))
    expect(decodeKeyMarkers('保存' + first)).toEqual({ text: '保存', keys: ['common.save'] })
  })

  it('distinguishes keys with identical translations', () => {
    const text = '保存' + encodeKeyMarker('common.save') + '保存' + encodeKeyMarker('editor.save')
    expect(decodeKeyMarkers(text)).toEqual({
      text: '保存保存',
      keys: ['common.save', 'editor.save'],
    })
  })

  it('supports multiple occurrences of the same key without changing key identity', () => {
    const marker = encodeKeyMarker('common.save')
    expect(decodeKeyMarkers(marker + marker).keys).toEqual(['common.save'])
  })

  it('leaves malformed markers untouched', () => {
    const malformed = '\u2063\u2063\u2060\u2063\u2063'
    expect(decodeKeyMarkers('text' + malformed)).toEqual({ text: 'text' + malformed, keys: [] })
  })

  it('supports unicode keys and rejects oversized keys', () => {
    const key = '业务.用户.😀.提交'
    expect(decodeKeyMarkers(encodeKeyMarker(key)).keys).toEqual([key])
    expect(() => encodeKeyMarker('x'.repeat(5_000))).toThrow(RangeError)
  })
})