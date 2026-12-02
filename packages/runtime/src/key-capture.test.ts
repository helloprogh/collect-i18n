import { afterEach, describe, expect, it } from 'vitest'
import { decodeKeyMarkers } from '@collect-i18n/marker'
import { installI18nKeyCapture } from './key-capture.js'

const restorers: Array<() => void> = []
afterEach(() => { for (const restore of restorers.splice(0)) restore() })

describe('vue-i18n post translation capture adapter', () => {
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