// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import { createI18n, I18nT, useI18n } from 'vue-i18n'
import { decodeKeyMarkers } from '@collect-i18n/marker'
import { attachI18nInstance, attachScopedComposer, installKeyCapture, type InstalledKeyCapture } from './key-capture.js'

let app: App | undefined
let capture: InstalledKeyCapture | undefined
afterEach(() => {
  app?.unmount()
  capture?.scanner.destroy()
  capture?.uninstallI18n()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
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

it('switches loaded Chinese packs on request and reports later overrides for every Vue root', () => {
  const modern = createI18n({ legacy: false, locale: 'en', messages: {
    en: { save: 'Save' }, zh_CN: { save: '保存' },
  } })
  const legacy = createI18n({ legacy: true, locale: 'en', messages: {
    en: { save: 'Save' }, 'zh-Hans': { save: '保存' },
  } })
  const first = attachI18nInstance(modern)
  try {
    expect(first.locales()).toEqual([{ active: 'en', chinese: false }])
    attachI18nInstance(legacy)
    expect(first.locales(true)).toEqual([
      { active: 'zh_CN', chinese: true }, { active: 'zh-Hans', chinese: true },
    ])
    expect(decodeKeyMarkers(modern.global.t('save')).text).toBe('保存')
    expect(decodeKeyMarkers(legacy.global.t('save')).text).toBe('保存')
    legacy.global.locale = 'en'
    expect(first.locales()[1]).toEqual({ active: 'en', chinese: false })
  } finally {
    first.destroy()
  }
})

it('waits for a lazy Chinese pack instead of inventing one or selecting another region', () => {
  const messages: Record<string, { save: string }> = {
    en: { save: 'Save' }, 'zh-TW': { save: '儲存' },
  }
  const i18n = createI18n({ legacy: false, locale: 'en', messages })
  const capture = attachI18nInstance(i18n)
  try {
    expect(capture.locales(true)).toEqual([{ active: 'en', chinese: false }])
    // The app selected a tag before registering a differently named pack.
    i18n.global.locale.value = 'zh-CN'
    i18n.global.setLocaleMessage('zh', { save: '保存' })
    expect(capture.locales(true)).toEqual([{ active: 'zh', chinese: true }])
  } finally {
    capture.destroy()
  }
})

function mockTextLayout() {
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 160, bottom: 24, width: 160, height: 24, toJSON() {} }
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
  // jsdom doesn't implement Range geometry. Real layout is covered by the CLI test.
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] })
}

it('captures I18nT fragments, preserves reactive slots and tracks keypath changes without marker leakage', async () => {
  mockTextLayout()
  const key = ref('agreement')
  const link = ref('隐私政策')
  const visible = ref(true)
  const clicked = vi.fn()
  const Slot = defineComponent(() => () => h('a', { href: '#privacy', onClick: clicked }, link.value))
  const i18n = createI18n({
    legacy: false, locale: 'zh',
    messages: { zh: { agreement: '我已阅读{policy}。', other: '我已阅读{policy}。' } },
  })
  const root = document.createElement('div')
  document.body.append(root)
  capture = installKeyCapture(i18n.global, document)
  const { api } = capture.scanner
  app = createApp(defineComponent(() => () => h('section', [
    '前缀',
    visible.value && h(I18nT, { keypath: key.value, scope: 'global' }, { policy: () => h(Slot) }),
    '后缀',
  ])))
  app.use(i18n).mount(root)
  await nextTick()
  expect(api.targets('agreement')).toMatchObject([{ text: '我已阅读隐私政策。' }])
  expect(root.textContent).toBe('前缀我已阅读隐私政策。后缀')
  const anchor = root.querySelector('section > a')!
  anchor.dispatchEvent(new Event('click'))
  expect(clicked).toHaveBeenCalledOnce()
  link.value = '服务协议'
  await nextTick()
  expect(api.targets('agreement')).toMatchObject([{ text: '我已阅读服务协议。' }])
  key.value = 'other'
  await nextTick()
  expect(api.targets('agreement')).toEqual([])
  expect(api.targets('other')).toMatchObject([{ text: '我已阅读服务协议。' }])
  expect(root.querySelector('a')).toBe(anchor)
  expect(root.textContent).toBe('前缀我已阅读服务协议。后缀')
  visible.value = false
  await nextTick()
  expect(api.targets('other')).toEqual([])
})

it('keeps list slots, a custom tag, plural choices and a nested translation independent', async () => {
  mockTextLayout()
  const i18n = createI18n({
    legacy: false, locale: 'zh', missingWarn: false,
    messages: { zh: { first: '请打开{0}。', button: '详情', plural: '无消息 | 一条消息 | {n} 条消息' } },
  })
  const tag = defineComponent((_props, { slots }) => () => h('aside', ['提示', slots.default?.(), '结束']))
  const count = ref(1)
  const root = document.createElement('div')
  document.body.append(root)
  capture = installKeyCapture(i18n.global, document)
  const { api } = capture.scanner
  app = createApp(defineComponent(() => () => h('section', [
    h(I18nT, { keypath: 'first', tag, scope: 'global' }, {
      default: () => [h('b', [h(I18nT, { keypath: 'button', scope: 'global' })])],
    }),
    h(I18nT, { keypath: 'plural', tag: 'p', scope: 'global', plural: count.value }),
    h(I18nT, { keypath: 'missing', scope: 'global' }),
  ])))
  app.use(i18n).mount(root)
  await nextTick()
  expect(api.targets('first')).toMatchObject([{ text: '请打开详情。' }])
  expect(api.targets('button')).toMatchObject([{ text: '详情' }])
  expect(api.targets('missing')).toEqual([])
  expect(api.targets('plural')).toMatchObject([{ text: '一条消息' }])
  count.value = 3
  await nextTick()
  expect(api.targets('plural')).toMatchObject([{ text: '3 条消息' }])
  expect(root.querySelector('aside')!.textContent).toBe('提示请打开详情。结束')
  expect(root.textContent).not.toMatch(/[\u2060-\u2064]/u)
})

it('keeps scoped handlers separate, restoring them on component or page disposal', () => {
  const root = createI18n({ legacy: false, locale: 'zh' })
  const local = createI18n({ legacy: false, locale: 'zh', messages: { zh: { tip: '仅本页' } } })
  const page = attachI18nInstance(root)
  try {
    expect(attachScopedComposer(root.global)).toBeUndefined()
    const release = attachScopedComposer(local.global)!
    expect(attachScopedComposer(local.global)).toBeUndefined()
    expect(decodeKeyMarkers(local.global.t('tip')).keys).toEqual(['tip'])
    release()
    expect(local.global.t('tip')).toBe('仅本页')
    attachScopedComposer(local.global)
  } finally {
    page.destroy()
  }
  expect(local.global.t('tip')).toBe('仅本页')
})

it('isolates unwrapped translated slot text inside a Fragment and in repeated uses of a key', async () => {
  mockTextLayout()
  const i18n = createI18n({
    legacy: false, locale: 'zh',
    messages: { zh: { notice: '请阅读{policy}。', terms: '条款', privacy: '隐私说明' } },
  })
  const root = document.createElement('div')
  document.body.append(root)
  capture = installKeyCapture(i18n.global, document)
  app = createApp(defineComponent(() => () => h('main', ['标题',
    ...['terms', 'privacy'].map(name => h(I18nT, { keypath: 'notice', scope: 'global' }, {
      policy: () => i18n.global.t(name),
    })), '末尾',
  ])))
  app.use(i18n).mount(root)
  await nextTick()
  const { api } = capture.scanner
  expect(api.targets('notice').map(t => t.text)).toEqual(['请阅读条款。', '请阅读隐私说明。'])
  expect(api.targets('terms')).toMatchObject([{ text: '条款' }])
  expect(api.targets('privacy')).toMatchObject([{ text: '隐私说明' }])
  expect(root.textContent).toBe('标题请阅读条款。请阅读隐私说明。末尾')
})

it('captures the visible sentence with an omitted optional slot and after the slot appears', async () => {
  mockTextLayout()
  const i18n = createI18n({
    legacy: false, locale: 'zh',
    messages: { zh: { greeting: '你好{name}，欢迎！', unset: '{name}' } },
  })
  const ready = ref(false)
  const root = document.createElement('div')
  document.body.append(root)
  capture = installKeyCapture(i18n.global, document)
  app = createApp(defineComponent(() => () => h('main', [
    h(I18nT, { keypath: 'greeting', scope: 'global' }, ready.value ? { name: () => h('b', '小王') } : {}),
    h(I18nT, { keypath: 'unset', scope: 'global' }),
  ])))
  app.use(i18n).mount(root)
  await nextTick()
  const { api } = capture.scanner
  expect(api.targets('greeting')).toMatchObject([{ text: '你好，欢迎！' }])
  expect(api.targets('unset')).toEqual([])
  ready.value = true
  await nextTick()
  expect(api.targets('greeting')).toMatchObject([{ text: '你好小王，欢迎！' }])
})

it('does not mark the legacy global Composer twice through useI18n()', async () => {
  mockTextLayout()
  const i18n = createI18n({
    legacy: true, locale: 'zh', warnHtmlInMessage: 'off',
    messages: { zh: { message: '<b>详情</b>', body: '已阅读{link}。' } },
  })
  const page = attachI18nInstance(i18n)
  try {
    const root = document.createElement('div')
    document.body.append(root)
    app = createApp(defineComponent(() => {
      const composer = useI18n({ useScope: 'global' })
      const release = attachScopedComposer(composer)
      expect(release).toBeUndefined()
      return () => h('main', [
        h('p', { innerHTML: composer.t('message') }),
        h(I18nT, { keypath: 'body', scope: 'global' }, { link: () => h('a', '条款') }),
      ])
    }))
    app.use(i18n).mount(root)
    await nextTick()
    expect(page.registry.getVisibleTargets('message')).toMatchObject([{ text: '详情' }])
    expect(page.registry.getVisibleTargets('body')).toMatchObject([{ text: '已阅读条款。' }])
  } finally {
    page.destroy()
  }
})
