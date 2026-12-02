import { encodeKeyMarker } from './encoder.js';

export * from './protocol.js';
export * from './encoder.js';
export * from './decoder.js';

export interface PostTranslationComposer {
  getPostTranslationHandler(): ((translated: unknown, key: string) => unknown) | null;
  setPostTranslationHandler(handler: ((translated: unknown, key: string) => unknown) | null): void;
}

const installedHandlers = new WeakMap<object, () => void>();

/**
 * Installs the public vue-i18n post-translation hook on one Composer.
 * The operation is idempotent per Composer. Local Composers must be installed
 * explicitly; vue-i18n does not inherit the root handler automatically.
 */
export function installVueI18nKeyCapture(composer: PostTranslationComposer): () => void {
  const existing = installedHandlers.get(composer as object);
  if (existing) return existing;

  const previous = composer.getPostTranslationHandler();
  const handler = (translated: unknown, key: string): unknown => {
    const result = previous ? previous(translated, key) : translated;
    if (typeof result !== 'string' || typeof key !== 'string' || !key) return result;
    return result + encodeKeyMarker(key);
  };
  composer.setPostTranslationHandler(handler);

  const dispose = (): void => {
    if (composer.getPostTranslationHandler() === handler) {
      composer.setPostTranslationHandler(previous);
    }
    installedHandlers.delete(composer as object);
  };
  installedHandlers.set(composer as object, dispose);
  return dispose;
}
