export * from './protocol.js';
export * from './encoder.js';
export * from './decoder.js';

export interface PostTranslationComposer {
  getPostTranslationHandler(): ((translated: unknown, key: string) => unknown) | null;
  setPostTranslationHandler(handler: ((translated: unknown, key: string) => unknown) | null): void;
}

/**
 * Installs the public vue-i18n post-translation hook on one Composer.
 * Call once for each explicitly configured Composer; local Composers do not
 * inherit this handler automatically from the global Composer.
 */
export function installVueI18nKeyCapture(composer: PostTranslationComposer): () => void {
  const previous = composer.getPostTranslationHandler();
  const handler = (translated: unknown, key: string): unknown => {
    const result = previous ? previous(translated, key) : translated;
    if (typeof result !== 'string' || typeof key !== 'string' || !key) return result;
    return result + encodeKeyMarker(key);
  };
  composer.setPostTranslationHandler(handler);
  return () => {
    if (composer.getPostTranslationHandler() === handler) {
      composer.setPostTranslationHandler(previous);
    }
  };
}
import { encodeKeyMarker } from './encoder.js';
