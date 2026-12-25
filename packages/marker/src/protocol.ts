export const MARKER_VERSION = 1
// The top two bits of the checksummed version byte distinguish range ends.
// Plain text retains the original v1 wire format.
export const MARKER_CODES = {
  text: MARKER_VERSION,
  htmlStart: MARKER_VERSION | 0x40,
  htmlEnd: MARKER_VERSION | 0x80,
  // Vue keeps these separate anchors mounted across reactive slot updates.
  vnodeStart: MARKER_VERSION | 0x60,
  vnodeEnd: MARKER_VERSION | 0xa0,
} as const
export type MarkerKind = keyof typeof MARKER_CODES
export const MARKER_BOUNDARY = '\u2064'
export const MARKER_DIGITS = ['\u2060', '\u2061', '\u2062', '\u2063'] as const

export interface DecodedMarker {
  version: number
  key: string
}

export interface DecodedText {
  text: string
  keys: string[]
}

export const MAX_KEY_BYTES = 4_096
