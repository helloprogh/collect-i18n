import { describe, expect, it } from 'vitest'
import { appendKeyMarker, decodeKeyMarkers, encodeKeyMarker, keyMarkerSpans, vnodeKeyMarkers } from './index.js'

describe('key marker protocol', () => {
  it('appends markers without changing visible text', () => {
    expect(decodeKeyMarkers(appendKeyMarker('保存', 'save'))).toEqual({ text: '保存', keys: ['save'] })
  })

  it('bounds translated HTML while preserving the v1 suffix for plain text', () => {
    expect(appendKeyMarker('价格 < 5', 'price')).toBe('价格 < 5' + encodeKeyMarker('price'))
    const html = '确认<strong class="name">报表</strong><br/>吗？'
    const marked = appendKeyMarker(html, 'body')
    const spans = [...keyMarkerSpans(marked)]
    expect(spans).toMatchObject([{ kind: 'htmlStart', key: 'body' }, { kind: 'htmlEnd', key: 'body' }])
    expect(marked.slice(spans[0]!.end, spans[1]!.start)).toBe(html)
    expect(decodeKeyMarkers(marked)).toEqual({ text: html, keys: ['body'] })
  })

  it('distinguishes live Vue boundaries from static HTML and still decodes one key', () => {
    const [first, last] = vnodeKeyMarkers('panel.title')
    const marked = first + '查看详情' + last
    expect([...keyMarkerSpans(marked)].map(span => span.kind)).toEqual(['vnodeStart', 'vnodeEnd'])
    expect(decodeKeyMarkers(marked)).toEqual({ keys: ['panel.title'], text: '查看详情' })
  })

  it('preserves a BOM key and rejects lossy lone surrogate keys', () => {
    expect(decodeKeyMarkers(encodeKeyMarker('\uFEFFsave')).keys).toEqual(['\uFEFFsave'])
    expect(() => encodeKeyMarker('\uD800')).toThrow(TypeError)
  })

  it('does not let malformed prefixes swallow valid markers', () => {
    const malformed = '\u2064\u2060'
    expect(decodeKeyMarkers(malformed + encodeKeyMarker('save'))).toEqual({ text: malformed, keys: ['save'] })
  })

  it('preserves oversized malformed payloads verbatim', () => {
    const malformed = '\u2064' + '\u2060'.repeat(100_000) + '\u2064'
    expect(decodeKeyMarkers(malformed)).toEqual({ text: malformed, keys: [] })
  })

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