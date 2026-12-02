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
