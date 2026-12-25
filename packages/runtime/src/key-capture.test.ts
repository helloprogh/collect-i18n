import { afterEach, describe, expect, it } from 'vitest'
import { decodeKeyMarkers } from '@collect-i18n/marker'
import { installI18nKeyCapture, installKeyCapture } from './key-capture.js'
import { createI18n, type PostTranslationHandler, type VueMessageType } from 'vue-i18n'

const restorers: Array<() => void> = []
afterEach(() => { for (const restore of restorers.splice(0)) restore() })

describe('vue-i18n post translation capture adapter', () => {
  it('captures actual Composer interpolation, pluralization and fallback results', () => {
    const previous: PostTranslationHandler<VueMessageType> = value => typeof value === 'string' ? value.trim() : value
    const i18n = createI18n({
      legacy: false,
      locale: 'zh', fallbackLocale: 'en', missingWarn: false, fallbackWarn: false,
      messages: { zh: { hello: '  你好 {name}  ', count: '无 | 一个 | {count} 个' }, en: { fallback: 'Fallback' } },
      postTranslation: previous,
    })
    const restore = installI18nKeyCapture(i18n.global)
    restorers.push(restore)
    expect(decodeKeyMarkers(i18n.global.t('hello', { name: 'Alice' }))).toEqual({ text: '你好 Alice', keys: ['hello'] })
    expect(decodeKeyMarkers(i18n.global.t('count', 2))).toEqual({ text: '2 个', keys: ['count'] })
    expect(decodeKeyMarkers(i18n.global.t('fallback'))).toEqual({ text: 'Fallback', keys: ['fallback'] })
    restore()
    expect(i18n.global.getPostTranslationHandler()).toBe(previous)
    expect(i18n.global.t('hello', { name: 'Alice' })).toBe('你好 Alice')
  })

  it('does not uninstall a shared capture until all clients release it', () => {
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { save: 'Save' } } })
    const first = installI18nKeyCapture(i18n.global)
    const second = installI18nKeyCapture(i18n.global)
    restorers.push(first, second)
    first()
    first()
    expect(decodeKeyMarkers(i18n.global.t('save')).keys).toEqual(['save'])
    second()
    expect(i18n.global.t('save')).toBe('Save')
  })

  it('does not overwrite a handler later installed by the application', () => {
    const i18n = createI18n({ legacy: false })
    const restore = installI18nKeyCapture(i18n.global)
    const replacement: PostTranslationHandler<VueMessageType> = value => value
    i18n.global.setPostTranslationHandler(replacement)
    restore()
    expect(i18n.global.getPostTranslationHandler()).toBe(replacement)
  })

  it('preserves translations whose keys cannot be safely encoded', () => {
    let current: ((value: string, key: string) => string) | null = null
    const composer = { getPostTranslationHandler: () => current, setPostTranslationHandler: (handler: typeof current) => { current = handler } }
    restorers.push(installI18nKeyCapture(composer))
    expect(current!('Saved', 'x'.repeat(5000))).toBe('Saved')
    expect(current!('Saved', '\uD800')).toBe('Saved')
  })

  it('appends the key marker after the previous handler', () => {
    let current: ((value: unknown, key: string) => unknown) | null = (value) => String(value).trim()
    const composer = {
      getPostTranslationHandler: () => current,
      setPostTranslationHandler: (handler: typeof current) => { current = handler },
    }
    const restore = installI18nKeyCapture(composer)
    restorers.push(restore)
    const result = current!('  保存  ', 'common.save') as string
    expect(decodeKeyMarkers(result)).toEqual({ text: '保存', keys: ['common.save'] })
  })

  it('rolls back the post handler if scanner installation fails', () => {
    const i18n = createI18n({ legacy: false })
    expect(() => installKeyCapture(i18n.global, { defaultView: null } as Document)).toThrow('MutationObserver')
    expect(i18n.global.getPostTranslationHandler()).toBeNull()
  })

  it('preserves non-string message results', () => {
    let current: ((value: unknown, key: string) => unknown) | null = null
    const composer = {
      getPostTranslationHandler: () => current,
      setPostTranslationHandler: (handler: typeof current) => { current = handler },
    }
    const restore = installI18nKeyCapture(composer)
    restorers.push(restore)
    const value = { message: 'not a string' }
    expect(current!(value, 'common.object')).toBe(value)
    const vnodes = [{ __v_isVNode: true, children: 'not instrumented' }]
    expect(current!(vnodes, 'common.rich')).toBe(vnodes)
    const data = [{ type: 'data', children: 'application data' }]
    expect(current!(data, 'common.data')).toBe(data)
  })

  it('restores the previous handler', () => {
    const previous = (value: unknown) => value
    let current: ((value: unknown, key: string) => unknown) | null = previous
    const composer = {
      getPostTranslationHandler: () => current,
      setPostTranslationHandler: (handler: typeof current) => { current = handler },
    }
    const restore = installI18nKeyCapture(composer)
    restore()
    expect(current).toBe(previous)
  })
})