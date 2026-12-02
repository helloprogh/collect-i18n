import {
  MARKER_ALPHABET, MARKER_END, MARKER_START, MARKER_VERSION,
  type DecodedMarker, type MarkerExtraction,
} from './protocol.js';

const symbolToValue = new Map<string, number>(MARKER_ALPHABET.map((symbol, index) => [symbol, index]));
function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) { hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash >>> 0;
}
function decodeSymbols(value: string): Uint8Array | undefined {
  if (value.length % 4 !== 0) return undefined;
  const bytes = new Uint8Array(value.length / 4);
  for (let i = 0; i < value.length; i += 4) {
    const a = symbolToValue.get(value[i]!);
    const b = symbolToValue.get(value[i + 1]!);
    const c = symbolToValue.get(value[i + 2]!);
    const d = symbolToValue.get(value[i + 3]!);
    if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined;
    bytes[i / 4] = (a << 6) | (b << 4) | (c << 2) | d;
  }
  return bytes;
}
function decodePayload(payload: string, start: number, end: number): DecodedMarker | undefined {
  const bytes = decodeSymbols(payload);
  if (!bytes || bytes.length < 7 || bytes[0] !== MARKER_VERSION) return undefined;
  const length = (bytes[1]! << 8) | bytes[2]!;
  if (length === 0 || length > 4096 || bytes.length !== 1 + 2 + length + 4) return undefined;
  const checkOffset = 3 + length;
  const expected = ((bytes[checkOffset]! << 24) | (bytes[checkOffset + 1]! << 16) |
    (bytes[checkOffset + 2]! << 8) | bytes[checkOffset + 3]!) >>> 0;
  if (checksum(bytes.subarray(0, checkOffset)) !== expected) return undefined;
  try {
    const key = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3, checkOffset));
    return key ? { key, version: MARKER_VERSION, start, end } : undefined;
  } catch { return undefined; }
}


/** Extract only complete, checksummed markers; preserve every other code point. */
export function extractKeyMarkers(value: string): MarkerExtraction {
  const markers: DecodedMarker[] = [];
  let cleanText = '';
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf(MARKER_START, cursor);
    if (start < 0) break;
    const payloadStart = start + MARKER_START.length;
    const headerEnd = payloadStart + 12;
    if (headerEnd > value.length) break;
    const header = decodeSymbols(value.slice(payloadStart, headerEnd));
    if (!header || header[0] !== MARKER_VERSION) {
      cursor = payloadStart;
      continue;
    }
    const length = (header[1]! << 8) | header[2]!;
    if (length === 0 || length > 4096) {
      cursor = payloadStart;
      continue;
    }
    const payloadLength = (3 + length + 4) * 4;
    const endStart = payloadStart + payloadLength;
    const markerEnd = endStart + MARKER_END.length;
    if (markerEnd > value.length || value.slice(endStart, markerEnd) !== MARKER_END) {
      cursor = payloadStart;
      continue;
    }
    const marker = decodePayload(value.slice(payloadStart, endStart), start, markerEnd);
    if (!marker) {
      cursor = payloadStart;
      continue;
    }
    cleanText += value.slice(cursor, start);
    markers.push(marker);
    cursor = markerEnd;
  }
  cleanText += value.slice(cursor);
  return { cleanText, markers };
}
