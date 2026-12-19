import { inspectLocale, type LocaleState } from './locale.js'
import type { KeyScanner } from './key-scanner.js'
import { createKeyScanner } from './key-scanner.js'
import { appendKeyMarker } from '@collect-i18n/marker'

type PostTranslationHandler<T> = (translated: T, key: string) => T

/** Structurally compatible with the public vue-i18n Composer API. */
export interface PostTranslationComposer<T = unknown> {
  getPostTranslationHandler(): PostTranslationHandler<T> | null
  setPostTranslationHandler(handler: PostTranslationHandler<T> | null): void
}

const installed = new WeakMap<object, { references: number; restore: () => void }>()

export function installI18nKeyCapture<T>(composer: PostTranslationComposer<T>): () => void {
  const identity = composer as object
  let installation = installed.get(identity)
  if (!installation) {
    const previous = composer.getPostTranslationHandler()
    const handler: PostTranslationHandler<T> = (translated, key) => {
      const result = previous ? previous(translated, key) : translated
      // VNode arrays (i18n-t) and other non-string results are deliberately not
      // instrumented. Invalid/oversized keys must not break application rendering.
      if (typeof result !== 'string' || typeof key !== 'string') return result
      try { return appendKeyMarker(result, key) as T } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) return result
        throw error
      }
    }
    composer.setPostTranslationHandler(handler)
    installation = {
      references: 0,
      restore: () => {
        // Do not overwrite a handler installed by the application after us.
        if (composer.getPostTranslationHandler() === handler) composer.setPostTranslationHandler(previous)
      },
    }
    installed.set(identity, installation)
  }
  const active = installation
  active.references++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--active.references !== 0) return
    active.restore()
    installed.delete(identity)
  }
}

export interface InstalledKeyCapture {
  scanner: KeyScanner
  uninstallI18n: () => void
}

export function installKeyCapture<T>(
  composer: PostTranslationComposer<T>,
  documentRef: Document = document,
): InstalledKeyCapture {
  const uninstallI18n = installI18nKeyCapture(composer)
  try {
    const scanner = createKeyScanner({ document: documentRef })
    return { scanner, uninstallI18n }
  } catch (error) {
    uninstallI18n()
    throw error
  }
}

type LegacyGlobal<T> = { postTranslation: PostTranslationHandler<T> | null }

interface PageCapture {
  registry: KeyScanner['registry']
  rescan: KeyScanner['scan']
  locales(selectChinese?: boolean): LocaleState[]
  destroy(): void
}

let current: PageCapture | undefined
const releases = new Map<object, () => void>()

/** Attach to the application's actual instance before app.use()/first render.
 * Multiple Vue roots share a scanner, but each global handler is installed once.
 */
export function attachI18nInstance<T>(instance: { global: PostTranslationComposer<T> | LegacyGlobal<T> }): PageCapture {
  const global = instance?.global
  if (!global || typeof global !== 'object') {
    throw new Error('[collect-i18n] 未找到 Vue I18n 全局 Composer，请确认模块导出的是 createI18n() 返回的实例')
  }
  if (current && releases.has(global)) return current
  // Legacy Vue I18n exposes the public postTranslation property instead of
  // Composer methods. Never reach into its private __composer.
  const composer: PostTranslationComposer<T> = 'postTranslation' in global ? {
    getPostTranslationHandler: () => global.postTranslation,
    setPostTranslationHandler: handler => { global.postTranslation = handler },
  } : global
  if (typeof composer.getPostTranslationHandler !== 'function' || typeof composer.setPostTranslationHandler !== 'function') {
    throw new Error('[collect-i18n] 全局 Composer 缺少 getPostTranslationHandler / setPostTranslationHandler 或 legacy postTranslation 接口')
  }
  const release = installI18nKeyCapture(composer)
  try {
    // Only Playwright's collection page opts in, before the first Vue render.
    if ((window as Window & { __COLLECT_I18N_ZH_CN__?: boolean }).__COLLECT_I18N_ZH_CN__) {
      inspectLocale(global, true)
    }
    if (!current) {
      const host = window as Window & { __COLLECT_I18N_KEYS__?: PageCapture }
      host.__COLLECT_I18N_KEYS__?.destroy()
      const scanner = createKeyScanner()
      const api: PageCapture = {
        registry: scanner.registry,
        rescan: scanner.scan,
        locales(selectChinese = false) {
          return Array.from(releases.keys(), global => inspectLocale(global, selectChinese))
            .filter((state): state is LocaleState => state !== undefined)
        },
        destroy() {
          if (current !== api) return
          scanner.destroy()
          for (const restore of releases.values()) restore()
          releases.clear()
          if (host.__COLLECT_I18N_KEYS__ === api) delete host.__COLLECT_I18N_KEYS__
          current = undefined
        },
      }
      host.__COLLECT_I18N_KEYS__ = current = api
    }
    releases.set(global, release)
    return current
  } catch (error) {
    release()
    throw error
  }
}
