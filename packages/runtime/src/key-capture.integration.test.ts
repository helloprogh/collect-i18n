// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { createI18n } from 'vue-i18n'
import { decodeKeyMarkers } from '@collect-i18n/marker'
import { attachI18nInstance, installKeyCapture, type InstalledKeyCapture } from './key-capture.js'

let app: App | undefined
let capture: InstalledKeyCapture | undefined
afterEach(() => {
  app?.unmount()
  capture?.scanner.destroy()
  capture?.uninstallI18n()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

it('captures real Vue $t renders, attributes and live form values across updates', async () => {
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 32, width: 120, height: 32, toJSON() {} }
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
  const i18n = createI18n({
    legacy: false, locale: 'en',
    messages: { en: { save: 'Save {name}', cancel: 'Cancel', placeholder: 'Name', value: 'Initial' } },
    postTranslation: value => typeof value === 'string' ? value.toUpperCase() : value,
  })
  const activeKey = ref('save')
  app = createApp(defineComponent({
    render() {
      return h('main', [
        h('button', this.$t(activeKey.value, { name: 'Alice' })),
        h('input', { placeholder: this.$t('placeholder'), value: this.$t('value') }),
      ])
    },
  }))
  app.use(i18n)
  const root = document.createElement('div')
  document.body.append(root)
  capture = installKeyCapture(i18n.global, document)
  app.mount(root)
  await nextTick()
  await Promise.resolve() // flush the scanner MutationObserver
  expect(capture.scanner.api.targets('save')[0]?.text).toBe('SAVE ALICE')
  expect(capture.scanner.api.targets('placeholder')[0]?.text).toBe('NAME')
  expect(capture.scanner.api.targets('value')[0]?.text).toBe('INITIAL')
  const input = root.querySelector('input')!
  expect(decodeKeyMarkers(input.value).keys).toEqual(['value'])
  activeKey.value = 'cancel'
  await nextTick()
  await Promise.resolve()
  expect(capture.scanner.api.targets('save')).toEqual([])
  expect(capture.scanner.api.targets('cancel')[0]?.text).toBe('CANCEL')
  capture.uninstallI18n()
  expect(i18n.global.t('cancel')).toBe('CANCEL')
})

it('reports incompatible Vue I18n exports before creating the scanner', () => {
  expect(() => attachI18nInstance({ global: null as never })).toThrow('createI18n()')
  expect(() => attachI18nInstance({ global: {} as never })).toThrow('getPostTranslationHandler')
  expect(window).not.toHaveProperty('__COLLECT_I18N__')
})

it('attaches once per instance and shares one scanner with legacy Vue I18n', () => {
  const modern = createI18n({ legacy: false, locale: 'zh', messages: { zh: { save: '保存' } } })
  const legacy = createI18n({ legacy: true, locale: 'zh', messages: { zh: { submit: '保存' } } })
  const first = attachI18nInstance(modern)
  try {
    expect(attachI18nInstance(modern)).toBe(first)
    expect(attachI18nInstance(legacy)).toBe(first)
    expect(decodeKeyMarkers(modern.global.t('save'))).toEqual({ text: '保存', keys: ['save'] })
    expect(decodeKeyMarkers(legacy.global.t('submit'))).toEqual({ text: '保存', keys: ['submit'] })
  } finally {
    first.destroy()
  }
  expect(modern.global.t('save')).toBe('保存')
  expect(legacy.global.t('submit')).toBe('保存')
  expect(window).not.toHaveProperty('__COLLECT_I18N__')
})
