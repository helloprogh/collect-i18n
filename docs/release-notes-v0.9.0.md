# v0.9.0 — Key-centric runtime refactor

## Architecture changes

- Make locale Key Path the sole task identity.
- Add `@collect-i18n/marker` with deterministic, reversible, versioned zero-width Key markers.
- Capture Key values through vue-i18n's public Composer post-translation handler.
- Replace VNode/Occurrence runtime tracking with a Key Registry and incremental DOM scanner.
- Replace Vite SFC/Script AST instrumentation with a dev-server-only virtual Bootstrap plugin that imports the configured existing i18n instance.
- Remove source translation-call scanning and source occurrence task metadata.
- Create one task and one canonical screenshot per Key per session.
- Remove Evidence Grade, Canary probes, evidence mirror, route saturation and source-derived Agent scoring.
- Keep Playwright, TriggerPlan, Agent/Manual workflows, SQLite, Studio and four-column Excel delivery.

## New project configuration

```json
{
  "i18n": {
    "module": "src/i18n/index.ts",
    "exportName": "i18n",
    "composer": "global"
  },
  "app": {
    "routerMode": "history"
  }
}
```

## Explicit boundaries

- The default adapter targets the global vue-i18n Composer.
- Local Composer instances, `i18n-t`, `v-t`, and `rt()` require explicit adapters before being considered supported.
- Only marker-bearing text nodes and supported DOM attributes are collected.
- Text that never enters DOM, Canvas/WebGL drawing, and server-generated content outside the Composer are out of scope.
- Hash-router projects should configure `app.routerMode: "hash"`.

## Validation status

This change set was prepared as a code-first refactor. Unit tests, typecheck, package build, browser compatibility, Playwright end-to-end, and 1000-Key performance validation have intentionally not been run in this phase. Do not treat the new capture path as release-verified until those checks pass.

The DSH prebuilt CLI/runtime bundle must be regenerated from the updated workspace packages before publishing a new DSH plugin release.
