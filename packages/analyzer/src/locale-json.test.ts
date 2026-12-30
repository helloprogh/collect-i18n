import { expect, it } from 'vitest'
import { parseLocaleDocument } from './locale-json.js'

it('keeps original formatting, escaped keys, number precision and updates only edited JSON ranges', () => {
  const text = '\uFEFF{\r\n\t"id" : 90071992547409931234,\r\n\t"a\\u002eb" : { "label": "old", "skip":"\\u4f60" },\r\n\t"rows" : ["keep",null]\r\n}\r\n'
  const doc = parseLocaleDocument(text)
  expect(doc.render()).toBe(text)
  const locale = doc.value as { 'a.b': { label: string }; rows: unknown[]; added?: string }
  locale['a.b'].label = 'new "text"\nsecond line'
  locale.rows[1] = { title: 'Test' }
  locale.rows[3] = 'Back'
  locale.added = 'New'
  const result = doc.render()
  expect(result).toBe(text.replace('"old"', '"new \\"text\\"\\nsecond line"')
    .replace('["keep",null]', '["keep",{"title":"Test"},null,"Back"],\r\n\t"added" : "New"'))
  expect(JSON.parse(result.slice(1))).toEqual(JSON.parse(JSON.stringify(locale)))
})

it('supports sparse additions and adjacent sibling insertions inside nested arrays', () => {
  const doc = parseLocaleDocument('{"items":[{"name":"a"},{}],"other":[]}')
  const value = doc.value as { items: Record<string, string>[]; other: string[]; top?: string }
  value.items[0].name = 'b'
  value.items[0].id = '1'
  value.items[1].name = 'two'
  value.items.push({ name: 'three' })
  value.other[2] = 'yes'
  value.top = 'end'
  expect(doc.render()).toBe('{"items":[{"name":"b","id":"1"},{"name":"two"},{"name":"three"}],"other":[null,null,"yes"],"top":"end"}')
})

it.each(['{"same":1,"same":2}', '{"key":{"x":0},"key":null}', '{"key":{"a":"a","\\u0061":"b"}}'])(
  'rejects duplicate JSON properties in %s', text => {
    expect(() => parseLocaleDocument(text)).toThrow('重复键')
  },
)

it('still requires JSON even though offsets come from the JavaScript parser', () => {
  expect(() => parseLocaleDocument('{"unsafe": someCall()}')).toThrow()
  expect(() => parseLocaleDocument('{"trailing":"comma",}')).toThrow()
})
