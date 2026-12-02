import type { KeyScanner } from './key-scanner.js'
import { createKeyScanner } from './key-scanner.js'
import { appendKeyMarker } from '@collect-i18n/marker'

export interface PostTranslationComposer {
  getPostTranslationHandler(): unknown
  setPostTranslationHandler(handler: unknown): void
}

type PostTranslationHandler = (translated: unknown, key: string) => unknown

const installed = new WeakMap<object, (translated: unknown, key: string) => unknown>()

export function installI18nKeyCapture(composer: PostTranslationComposer): () => void {
  const identity = composer as object
  if (installed.has(identity)) return () => undefined

  const previous = composer.getPostTranslationHandler() as PostTranslationHandler | null
  const handler = (translated: unknown, key: string): unknown => {
    const result = previous ? previous(translated, key) : translated
    return typeof result === 'string' ? appendKeyMarker(result, key) : result
  }
  composer.setPostTranslationHandler(handler)
  installed.set(identity, handler)

  return () => {
    if (installed.get(identity) !== handler) return
    composer.setPostTranslationHandler(previous)
    installed.delete(identity)
  }
}

export interface InstalledKeyCapture {
  scanner: KeyScanner
  uninstallI18n: () => void
}

export function installKeyCapture(
  composer: PostTranslationComposer,
  documentRef: Document = document,
): InstalledKeyCapture {
  const uninstallI18n = installI18nKeyCapture(composer)
  const scanner = createKeyScanner({ document: documentRef })
  return { scanner, uninstallI18n }
}