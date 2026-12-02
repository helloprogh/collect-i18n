# @collect-i18n/marker

Deterministic reversible i18n Key marker protocol used only by the isolated collection runtime.

- Marker identity is the key, never the translated text.
- Equal keys produce equal markers; different keys produce different markers.
- Extraction removes only complete, versioned, checksummed markers.
- No process-local token registry is required.

The format characters and browser shaping behavior must pass the Chrome/Edge and Unicode normalization matrix before production adoption.
