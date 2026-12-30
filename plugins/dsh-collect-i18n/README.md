# @collect-i18n/dsh-plugin

collect-i18n as a DeepSeek Harness server-side plugin (cordis bundle).

## What it mounts

- **Tools** (registered into the shared tools registry, prefixed collect_i18n_):
  - collect_i18n_run - end-to-end collection run
  - collect_i18n_status - session status counts
  - collect_i18n_export - three-column Excel workbook and offline HTML viewer with screenshots
  - collect_i18n_import - translated workbook return
  - collect_i18n_cli - raw passthrough to node <plugin>/cli/bootstrap.mjs <args>
- **Prompt section** - condensed operating rules.

## Contents

- `cli/bootstrap.mjs` starts the bundled CLI. The Playwright driver is included. Capture uses a local Chrome, Chromium or Edge. No driver installation or network access is required for setup.
- `cli/runtime/` contains the browser runtime. `cli/studio/` contains the local Studio web app.
- `SKILL.md` and `references/` describe the collection workflow.

Open the local `studioUrl` returned by `start` and choose **翻译交付** to download Excel or HTML.
Run artifacts --list for local sessions and import reports. Each session keeps screenshots, plans, exports and import backups together.
Before delivery run `artifacts --session <id> --verify`. Inspect verification.ok and problems for damaged files, then check remaining Keys and the HTML image count.
Standalone import uses current locale JSON without a browser or previous session. Preview first, then pass previewId to an authorized apply.
Use Excel (中文/英文/Key Path) for translation and import. Only the HTML file embeds the screenshots for offline viewing and copying.

## Build & install

```powershell
pnpm build
pnpm --filter @collect-i18n/cli build:bundle
node scripts/build-dsh-plugin.mjs
node scripts/install-dsh-plugin.mjs --profile web
```

Restart the dsh web service after installing (bundle layers are frozen at boot).

## Verify

```powershell
node plugins/dsh-collect-i18n/cli/bootstrap.mjs --version
dsh --profile web --dump-config | Select-String '@collect-i18n/dsh-plugin'
```
