export const MARKER_VERSION = 1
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
