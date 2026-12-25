import {
  MARKER_DIGITS,
  MARKER_CODES,
  type MarkerKind,
  MAX_KEY_BYTES,
  type DecodedText,
} from './protocol.js'

const markerKinds = new Map<number, MarkerKind>(
  (Object.keys(MARKER_CODES) as MarkerKind[]).map(kind => [MARKER_CODES[kind], kind]),
)
const digitValues = new Map<string, number>(MARKER_DIGITS.map((digit, index) => [digit, index]))
// A malformed candidate must not consume the opening boundary of a valid one.
const markerPattern = /(?=\u2064([\u2060-\u2063]+)\u2064)/gu

function decodeByte(digits: string): number | undefined {
  if (digits.length !== 4) return undefined
  let value = 0
  for (const digit of digits) {
    const part = digitValues.get(digit)
    if (part === undefined) return undefined
    value = (value << 2) | part
  }
  return value
}

function checksum(bytes: Uint8Array): number {
  let value = 0x811c9dc5
  for (const byte of bytes) {
    value ^= byte
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value
}

function uint32(bytes: number[]): number {
  return (((bytes[0]! << 24) >>> 0) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0
}

function decodePayload(encoded: string): { key: string; kind: MarkerKind } | undefined {
  if (encoded.length % 4 !== 0 || encoded.length < 32 || encoded.length > (MAX_KEY_BYTES + 7) * 4) return undefined
  const bytes: number[] = []
  for (let index = 0; index < encoded.length; index += 4) {
    const byte = decodeByte(encoded.slice(index, index + 4))
    if (byte === undefined) return undefined
    bytes.push(byte)
  }
  const kind = markerKinds.get(bytes[0]!)
  if (!kind) return undefined
  const length = (bytes[1]! << 8) | bytes[2]!
  if (length < 1 || length > MAX_KEY_BYTES || bytes.length !== 3 + length + 4) return undefined
  const content = bytes.slice(0, 3 + length)
  const expected = uint32(bytes.slice(3 + length))
  if (checksum(Uint8Array.from(content)) !== expected) return undefined
  try {
    const key = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes.slice(3, 3 + length)))
    return { key, kind }
  } catch {
    return undefined
  }
}

/** Offsets in the original UTF-16 string, including both boundary characters. */
export function* keyMarkerSpans(value: string) {
  let cursor = 0
  for (const match of value.matchAll(markerPattern)) {
    const start = match.index!
    if (start < cursor) continue
    const payload = decodePayload(match[1]!)
    if (!payload) continue
    cursor = start + match[1]!.length + 2
    yield { ...payload, start, end: cursor }
  }
}

/** Decode all valid markers and preserve malformed/unknown sequences verbatim. */
export function decodeKeyMarkers(value: string): DecodedText {
  const keys: string[] = []
  let text = ''
  let cursor = 0
  for (const { start, end, key } of keyMarkerSpans(value)) {
    text += value.slice(cursor, start)
    keys.push(key)
    cursor = end
  }
  text += value.slice(cursor)
  return { text, keys: [...new Set(keys)] }
}

export function decodeSingleKeyMarker(value: string): string | undefined {
  const decoded = decodeKeyMarkers(value)
  return decoded.keys.length === 1 ? decoded.keys[0] : undefined
}
