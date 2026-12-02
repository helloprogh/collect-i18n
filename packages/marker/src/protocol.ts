/**
 * Deterministic, reversible transport for i18n keys.
 *
 * The marker is deliberately independent of rendered text and process-local
 * registries. The four payload symbols are format characters already used by
 * Collect I18n's previous inline transport. Browser/font/normalization behavior
 * still requires the browser matrix in the integration suite.
 */
export const MARKER_VERSION = 1 as const;
export const MARKER_START = '\u2063\u2060\u2063';
export const MARKER_END = '\u2063\u2062\u2063';
export const MARKER_ALPHABET = ['\u2060', '\u2061', '\u2062', '\u2063'] as const;
export const MARKER_ATTRIBUTE_NAMES = [
  'placeholder', 'title', 'aria-label', 'alt',
  'aria-description', 'aria-valuetext',
] as const;

export interface DecodedMarker {
  key: string;
  version: number;
  start: number;
  end: number;
}
export interface MarkerExtraction {
  cleanText: string;
  markers: DecodedMarker[];
}
