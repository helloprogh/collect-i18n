import { MARKER_BOUNDARY, MARKER_CODES, MARKER_DIGITS, MAX_KEY_BYTES, type MarkerKind } from './protocol.js'

function checksum(bytes: Uint8Array): number {
  let value = 0x811c9dc5
  for (const byte of bytes) {
    value ^= byte
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value
}

function byteToDigits(value: number): string {
  return MARKER_DIGITS[(value >>> 6) & 3]!
    + MARKER_DIGITS[(value >>> 4) & 3]!
    + MARKER_DIGITS[(value >>> 2) & 3]!
    + MARKER_DIGITS[value & 3]!
}

function uint32Bytes(value: number): number[] {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]
}

/**
 * Deterministic, reversible key marker. The key is encoded directly; no
 * process-local token table or occurrence registry is required.
 */
function encode(key: string, kind: MarkerKind): string {
  if (typeof key !== 'string' || !key) throw new TypeError('i18n key must be a non-empty string')
  if (key.length > MAX_KEY_BYTES) throw new RangeError('i18n key is too long')
  const keyBytes = new TextEncoder().encode(key)
  if (keyBytes.length > MAX_KEY_BYTES) throw new RangeError('i18n key is too long')
  // TextEncoder replaces lone UTF-16 surrogates, which would merge distinct key
  // identities. Reject those rather than silently emitting a different key.
  if (new TextDecoder('utf-8', { ignoreBOM: true }).decode(keyBytes) !== key) {
    throw new TypeError('i18n key must be a well-formed string')
  }

  const payload = [
    MARKER_CODES[kind],
    (keyBytes.length >>> 8) & 255,
    keyBytes.length & 255,
    ...keyBytes,
  ]
  const digest = checksum(Uint8Array.from(payload))
  payload.push(...uint32Bytes(digest))
  return MARKER_BOUNDARY + payload.map(byteToDigits).join('') + MARKER_BOUNDARY
}

export function encodeKeyMarker(key: string): string {
  return encode(key, 'text')
}

export function vnodeKeyMarkers(key: string): [string, string] {
  return [encode(key, 'vnodeStart'), encode(key, 'vnodeEnd')]
}

export function appendKeyMarker(text: string, key: string): string {
  // innerHTML can put the suffix in an otherwise empty text node after a
  // closing tag. Bound the whole translation without introducing DOM wrappers.
  if (/<[a-zA-Z][\w:.-]*(?=[\s/>])/u.test(text)) {
    return encode(key, 'htmlStart') + text + encode(key, 'htmlEnd')
  }
  return text + encodeKeyMarker(key)
}
