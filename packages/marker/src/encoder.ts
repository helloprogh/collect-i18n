import {
  MARKER_ALPHABET, MARKER_END, MARKER_START, MARKER_VERSION,
} from './protocol.js';

function checksum(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
function toSymbols(bytes: Uint8Array): string {
  let output = '';
  for (const byte of bytes) {
    output += MARKER_ALPHABET[(byte >>> 6) & 3];
    output += MARKER_ALPHABET[(byte >>> 4) & 3];
    output += MARKER_ALPHABET[(byte >>> 2) & 3];
    output += MARKER_ALPHABET[byte & 3];
  }
  return output;
}

/** Encode a key deterministically. Equal keys always have equal markers. */
export function encodeKeyMarker(key: string): string {
  if (!key) throw new TypeError('i18n key must not be empty');
  const keyBytes = new TextEncoder().encode(key);
  if (keyBytes.length > 4096) throw new RangeError('i18n key exceeds 4096 UTF-8 bytes');
  const body = new Uint8Array(1 + 2 + keyBytes.length + 4);
  body[0] = MARKER_VERSION;
  body[1] = (keyBytes.length >>> 8) & 0xff;
  body[2] = keyBytes.length & 0xff;
  body.set(keyBytes, 3);
  const sum = checksum(body.subarray(0, 3 + keyBytes.length));
  const offset = 3 + keyBytes.length;
  body[offset] = (sum >>> 24) & 0xff;
  body[offset + 1] = (sum >>> 16) & 0xff;
  body[offset + 2] = (sum >>> 8) & 0xff;
  body[offset + 3] = sum & 0xff;
  return MARKER_START + toSymbols(body) + MARKER_END;
}
