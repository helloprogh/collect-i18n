# CLI JSON protocol

In the examples below, `<CLI>` is the command prefix resolved by `SKILL.md` (normally `node <skill-directory>/cli/bootstrap.mjs`). Every project command must include:

```text
--project <absolute-project-root> --json --non-interactive
```

Successful output has this envelope:

```json
{
  "ok": true,
  "command": "status",
  "timestamp": "2026-07-19T00:00:00.000Z",
  "data": {},
  "warnings": []
}
```

Failed output is written to stderr and has `ok: false`, `error.code`, `error.message`, `error.details`, and `error.retryable`. Never infer success from exit text; require both exit code zero and `ok: true`.

## Lifecycle

```text
<CLI> doctor
<CLI> init
<CLI> scan
<CLI> run --deadline-minutes 120
<CLI> run --key modal.title modal.save --route /users --hover "#menu" --click "#open"
<CLI> run --plan-file -
<CLI> run --session <id> --foreground
<CLI> capture --session <id> [--dry-run] [--foreground] [--summary] --plan-file -
<CLI> artifacts --list
<CLI> artifacts --session <id> [--verify] [--summary]
<CLI> artifacts --session <id> --restore-from <previous-html> [--summary]
<CLI> start --background
<CLI> start --session <session-id> --background
<CLI> status --session <session-id>
<CLI> finalize --session <session-id>
<CLI> stop --session <session-id>
```

### Session language settings

Run `doctor` before a new session. `data.localePreflight` reports `browserLocale`, the optional `localeCookie` name, any project-relative `localeCookieSources.read` and `localeCookieSources.write` paths, and `localeStorage` entries with `area` and `name`. Values are withheld. This static check does not open the browser.

Read the indicated files and the app's locale initialization and switcher. Resolve imports, key constants, aliases and serialization helpers. Follow the Simplified Chinese menu option through the write path, then trace the stored string back through the startup reader to the Simplified Chinese catalog. Check priority among the user profile, cookie, storage and browser default. A fallback catalog can translate one label while the rest of the UI is in another language.

When paths are missing, search the target project's source for `createI18n`, `setLocale`, `switchLanguage`, `document.cookie`, `getCookie`, `Cookies.get`, `getItem`, `setItem` and the language menu text. Inspect startup, route guards, post-login initialization and the actual switch handler. Check whether a reload is required. Do not infer a preference from a translation folder, a browser locale or an English default.

- For a cookie, resolve the name passed to the reader and the exact string written for Simplified Chinese, preserving case and punctuation. Keep attributes such as Path out of the value.
- For Web Storage, take the area, key and plain string from the matching reader and writer. If startup requires both mechanisms, include both. Do not overwrite JSON objects or invent a profile response.
- For a UI-only switch, find the real control and option selectors in source and confirm the visible labels. Use those selectors in a bounded TriggerPlan, then wait for the translated target and verify the screenshot. Avoid changing account-wide preferences without permission.

If the effective settings already match, launch normally. If the app needs an override, write a temporary JSON file outside the project yourself. Keep only the required top-level members, replace every placeholder with a verified string and use the actual storage area (`localStorage` or `sessionStorage`).

```json
{
  "localeCookie": { "name": "<cookie name>", "value": "<stored language value>" },
  "localeStorage": [
    { "area": "localStorage", "name": "<storage key>", "value": "<stored language value>" }
  ]
}
```

The file replaces the session's full set of language preferences. Include all required fields. Limit the file to 16 KiB, one cookie and 20 distinct storage keys per file. Names accept 1–128 ASCII letters, digits, underscores, dots, colons or hyphens. Values accept 1–32 letters, numbers, underscores or hyphens. Use only non-sensitive language settings. Exclude tokens, credentials, complete cookies, profile objects, scripts and unrelated settings. Never modify the application. If the source is ambiguous or the preference requires a protected value, use the actual language selector in a TriggerPlan instead.

1. Run `<CLI> doctor --locale-file <absolute-json>`. Check the exit code, `ok`, `data.ready` and the reported names and storage areas. This validates structure only. Inspect the source to verify the actual values.
2. Pass the same file to **one** new session using `<CLI> run --locale-file <absolute-json>` or `<CLI> start --background --locale-file <absolute-json>`. Settings belong to that session and survive resume. Omit the flag when resuming. Do not change a running session's launch settings, start a duplicate collector or stop unrelated services.
3. The collector checks Vue I18n and rendered marker text before and after capture. Inspect the target and nearby controls in a saved screenshot for unexpected fallback text. Check `status.localeMismatchCount`, `status.lastFailure` and `interactions`. Other errors may obscure a language mismatch in `lastFailure`. A rejected capture yields no new image.
4. If the settings were wrong, recheck the reader and priority order. After validating a corrected file, use `<CLI> start --session <stopped-session-id> --background --locale-file <absolute-json>` to retry unresolved language mismatches in your stopped session. For a running session, use `click` or `select` on the verified switcher, wait for the Chinese UI, then `waitForKey` and verify fresh evidence. Report unresolved failures.

### Running and resuming

For a Key bound to an accessible text attribute (such as `aria-label`, `aria-description`, `aria-placeholder`, `aria-valuetext` or `alt`) or a native HTML `title`, the screenshot includes the live text beside the control, labeled with `evidence.attribute`. Each screenshot shows only the requested attribute. The annotation is hidden from assistive technology and removed after capture. Verify the source attribute and control in the screenshot. Do not recreate a tooltip or copy text into the application. For component tooltips, use the actual hover trigger and wait for the Key. Visible DOM text takes priority over an attribute for the same Key.

For Vue I18n `<i18n-t>` or `<I18nT>`, target the resolved `keypath` to capture the whole sentence, including named and list slots. Check any independently translated link or label as a separate Key. For dynamic keypaths or plural branches, set up the relevant data and verify the rendered sentence. Do not replace the component with plain text or HTML.

When the app already renders an entire HTML translation through `v-html` or `ElMessageBox` with `dangerouslyUseHTMLString`, run `waitForKey` then `capture` while the body is visible. The rendered body must retain a valid Key marker. Matching text alone cannot identify the Key. Never enable HTML rendering for collection or click a confirmation that would trigger a real business action.

Playwright always captures headlessly. The collector ignores legacy `browser.headless: false` on load and leaves the file unchanged. `--foreground` only controls the service process.

`run` is the Skill default. It diagnoses, initializes or refreshes, starts or reuses the service, waits for deterministic work, and exports a progress workbook with a matching offline HTML file. It returns `sessionId`, `studioUrl`, `appUrl`, `deadlineAt`, `nextAction`, status, and workbook details. Foreground runs release their ports and omit the Studio URL. Use `start --session <id> --foreground` for a long-lived service when needed. On startup issues inspect `status.lastFailure` and the reported service log. Give the command enough time for the deterministic pass.

`run` executes inline interactions for the first selected Key. Alternatively, `--plan-file` accepts one TriggerPlan or an ordered array of scenarios. Do not combine it with `--route`, `--click` or `--hover`. After deterministic capture, explicit plans target unresolved Agent or manual tasks. Pending work returns `deferred` with a plan path. All targets must belong to the session. Read `interactions` and compare `status.scope` with the intended selection. `export --session <id>` preserves the session selection. An explicit `--key` can narrow it further.

`nextAction: restart` means the service stopped or was interrupted while unresolved work remains. Use `start --session <same-session-id> --background` or `run --session <same-session-id> --foreground`. An unqualified `start` creates a separate session. Resuming restores interrupted deterministic work to `pending` and safely returns an interrupted Agent task to the appropriate Agent/manual state.

Use `stop --session <session-id>` for workflow cleanup. It refuses to stop a different live session. Never stop an active session merely because `init` or `scan` reports it; reuse it through `run`/`status` unless the user explicitly asks to discard it.

Status counts are authoritative:

- `total`: indexed source-locale keys.
- `pending`: deterministic tasks not yet attempted.
- `running`: an executor currently owns the task.
- `captured`: tasks with validated runtime screenshot evidence.
- `needs_agent`: tasks available to the Skill.
- `needs_manual` includes tasks still eligible for automated `manual capture --plan-file`.
- `failed`: tasks that stopped with a recorded error.
- `evidenceCount`: all persisted distinct-content evidence records.
- `capturedKeyCount`: distinct keys with screenshot evidence; use this for user-visible progress.
- `historicalEvidenceCount`: additional distinct UI states retained for already captured keys.
- `duplicateHashCount`: repeated task/content hashes; normally zero because the store enforces uniqueness.
- `screenshotCount`, `uniqueScreenshotCount`, `duplicateEvidenceCount`: compatibility aliases for evidence count, captured-key count, and duplicate-hash count.
- `coveragePercent`: captured tasks divided by total tasks.
- `manualPercent`: currently queued manual tasks divided by total tasks.
- `exportReady`: deterministic work is settled, so both progress files can be delivered.

## Agent queue

```text
<CLI> agent next --session <id>
<CLI> agent submit --session <id> --task <task-id> --plan-file <absolute-json>
<CLI> agent execute --session <id> --task <task-id>
<CLI> agent execute --session <id> --key <key-path> --hover "#menu" --click "#open"
```

`agent next` returns `done`, `reason`, persisted `deadlineAt`, exact `remainingSeconds`, `task`, `routeBatch`, and current status. When `requiresInteraction` is true, choose an action or data scenario that reveals a different UI state. Keep the returned task as the evidence anchor.

When `done` is true, save `remainingKeys` for both `queue_empty` and `deadline_reached`. This lists Key paths in `pending`, `running`, `needs_agent`, `needs_manual` and `failed`. Finalize and export once deterministic work has settled. Respect a user-imposed cutoff. If only the tool deadline expired, keep working on missing screenshots in the same session with [manual capture](#assisted-manual-queue).

`routeBatch` summarizes unresolved Keys sharing the preferred route. It samples up to 12 Keys. Use `sourceFiles` (distinct project-relative paths) and `tasks[].locations` (up to three `{file,line,match}` entries per Key, with `match` set to `literal` or `dynamic`) only to find source code. Inspect the actual branch and data flow even if hints are absent. When `truncated` is true, let runtime checkpoints discover additional Keys.

`agent submit` performs schema and task/key correlation checks. `agent execute` owns the real browser interaction and automatically resumes the requested stopped/interrupted session when no service is alive. It refuses to hijack a different live session. Do not use a separate browser tool during execution. A task receives at most two Agent executions. After the second failure it enters `needs_manual`, and further Agent submissions or executions are rejected.

Use `waitForKey → capture` before dismissing a toast or dialog, leaving a hover or focus state, or changing pages. The first verified target screenshot persists. Avoid early checkpoints that show the same Key in a different state. Use `focus` and `blur` for field hints. Pair `keyDown` and `keyUp` around hover or [`mouseDown → mouseMove → waitForKey → capture → mouseUp`](trigger-plan.md#capture-before-releasing-the-mouse) in the same plan. Release the mouse first. Without earlier evidence, the target must be visible in the final state.

Wait for required responses before capture. For a [loading indicator](trigger-plan.md#loading-indicators), trigger a required delayed mock, then run `waitForMockPending → waitForKey → capture → waitForMock`. Verify fulfillment before counting the screenshot.

The queue prioritizes the largest reliable route batch, then retryable/source-evidenced actions inside it. After a successful plan, `additionalEvidence` combines keys captured at explicit checkpoints and in the final browser state. Treat those keys as complete and continue with a fresh `agent next`; do not replay the same interaction once per key.

### Data-dependent captures

For deeply nested UI and data that changes after an action, use [staged plans](trigger-plan.md#staged-plans) and [multi-round recovery](deep-recovery.md). `capture --dry-run` validates the batch without browser actions, plan archives or attempts. `data.plans[]` includes `steps`, `timeoutMs`, `usesAxios`, `blockUnmockedWrites`, `skip`, `captureSteps`, shared `requiredMockIds` and `stages[]` with header indices and local required IDs. It cannot check live UI or request hits. Submit the same JSON again for execution.

The default sweep follows nested controls and pans eligible grab surfaces. For unresolved Keys, build [TriggerPlan v1 mocks](trigger-plan.md#request-mocks) from the project's request and rendering code. Use [Axios adapter rules](trigger-plan.md#axios-adapters) only for function-valued adapters. Plain `run` does not generate business data. Submit one plan with `agent submit` and execute it as above, or use `run --plan-file` for known scenarios. Combine mocks with [explore or precise gestures](trigger-plan.md#nested-ui-and-canvases) when the target depends on both data and navigation. Use `manual capture --plan-file` for a single manual target.

Check `data.evidence.mockHits` on capture or `data.interactions[].mockHits` on `run`. Each entry reports a rule ID and hit count such as `{"id":"detail","count":1}`. Only optional rules may have zero hits. Even when export succeeds, [diagnose failed interactions](trigger-plan.md#verify-the-scenario) using `data.interactions[].details` or `error.details` on `agent execute`. Skipped plans and reused evidence cannot verify a new scenario.

## Finalization

```text
<CLI> finalize --session <id>
```

Run only after `pending` and `running` are both zero, and after Agent processing is exhausted or the deadline is reached. The command moves remaining `needs_agent` tasks to `needs_manual` without creating evidence.

The result contains `settled`, the newly settled `keys` in each category, and the latest `status`. Cross-check `remainingKeys` and the latest HTML by Key Path for earlier manual items, failures and missing images. Keep the screenshot statuses produced by the exporter. Do not add status columns or annotate cells.

## Assisted manual queue

```text
<CLI> manual open --session <id>
<CLI> manual open --session <id> --key <key-path> --route <path>
<CLI> manual capture --session <id> --key <key-path>
<CLI> manual capture --session <id> --key <key-path> --route /users --click "#open"
<CLI> manual capture --session <id> --key <key-path> --plan-file <absolute-json>
```

`manual open` listens only on the collector’s headless page. Opening `appUrl` in another browser cannot control that page. Use `manual capture` with ordered `--hover` and `--click` steps or a single `--plan-file` for interactive targets. It checks the live Key, saves the highlighted viewport and returns evidence directly. Omit the route to keep the current page. A captured Key returns `reused: true`. Neither command requires Studio.

**Pursue every missing screenshot yourself.** Complex data setup, deep interactions, a failed plan or a manual status never justify abandoning a Key. Trace each rendering condition, split large fixtures into consistent scenarios, reuse verified paths and capture intermediate states in batches. Revise plans using actual failures and re-export after each batch. Verify each real Chinese screenshot against the requested Key. If a safe path is genuinely blocked, report the Key, condition, attempts, failure evidence and missing requirement. Continue with all other Keys.

## Session files and recovery

Read `data.artifacts` from `start`, `run`, `status`, `agent next`, `capture` or `export`. Each project gets its own hashed state root under `COLLECT_I18N_STATE_DIR` or `~/.collect-i18n`. Shared SQLite state, cookies and service secrets stay outside the session folder. Use `artifacts --list` for session IDs and standalone import reports. Use `artifacts --session <id>` to refresh `manifest.json` with task status, remaining Keys, evidence paths and hashes, plan paths, reports and exports. Only share the intended deliverables.

For delivery use `artifacts --session <id> --verify --summary`. The summary returns counts and up to 20 samples per category. Read the manifest and verification files for full details. It checks each captured file’s location, PNG signature, dimensions and SHA-256, and saves `artifacts.verificationPath`. Check `data.verification.ok`, `checked`, `verified` and `problems`. Even a successful command can report missing files. Reconcile the remaining Keys separately. If an earlier export is available, use `artifacts --session <id> --restore-from <html> --summary`. It fills missing session PNGs only when the original hash matches and verifies all files again. It never overwrites a file or executes HTML. Review `verification.restored` and recapture remaining issues in a fresh scoped run. The audit never resets tasks. Verify the Chinese UI and intended target visually.

Pass `-` as a plan or language settings file for one JSON document over stdin. Both cannot consume stdin together. When a file is necessary use `artifacts.plansDir` for plans. `capture --session <id> --plan-file -` accepts a single plan or ordered array, processes eligible unresolved targets, skips captured siblings, and returns `interactions` with `additionalKeys` or errors. Review deferred entries after deterministic work. `--foreground` releases the batch's own service after use. An existing service remains running. Export once after the batch.

Check `batch.reportPath` after each `capture` or `run` with plans. The report records the order, original plan files, errors and final status. Later checkpoints can resolve an earlier failed target. `batch.newCaptures` counts distinct new screenshots including successful checkpoints of failed plans. `batch.captured` counts batch targets with final captured status, including reused ones. Follow up `batch.unresolvedKeys` and check `remaining` and the complete manifest for the whole session. For long batches, `capture --summary` returns counts and the first 20 outstanding targets. Check the full report for the rest.

## Export and import

```text
<CLI> export --session <id>
<CLI> export --session <id> --key form.save form.cancel --output <absolute-xlsx>
<CLI> import --file <absolute-xlsx> --dry-run --summary
<CLI> import --file <absolute-xlsx> --apply --preview-id <previewId> --summary
```

For a return, start directly with import. By default it reads current Chinese sources and the relevant English targets. No session, init, browser, dev server or application dependencies are required. Optional `--session` additionally checks snapshot and scope. Use `--locale-root` to narrow source discovery and `--key` for explicitly selected rows. Keep file and filters identical between dry run and authorized apply. With `--summary`, read `reportPath` for all changes and issues. Preview writes a private report only. A blocked apply exits nonzero with `error.code=import_blocked` and report details. Check `previewId`, `canApply`, `applied`, `writtenFiles`, `backupFiles` and `alreadyCurrentRows`. Unchanged imports make no edits and create no backups.

Both `run` and `export` default to `artifacts.exportsDir`. If the default workbook was edited in place, subsequent exports use a numbered pair and preserve the return. Explicit output paths can overwrite a return. Always use the paths reported by the CLI. They write the requested `.xlsx` and a matching `.html` beside it. Studio can download either format separately. Report the paths returned in the JSON response.

| Command | Excel | Offline HTML |
| --- | --- | --- |
| `run` | `data.workbook.outputPath` | `data.workbook.htmlPath` |
| `export` | `data.outputPath` | `data.htmlPath` |

Both files use the same Key order with one row per Key. The English column starts with the Chinese source. Check `rowCount`, `htmlImageCount` for embedded HTML screenshots and `stats.captured` for captured Keys. The workbook's `imageCount` is always zero. These fields are under `data.workbook` for `run` and `data` for `export`.

**Excel** contains one worksheet with `中文`, `英文` and `Key Path` and no screenshots. Edit only column B, preserving the header, Chinese source and Key Path. Save the translated `.xlsx` separately so a new export will not overwrite it. Import also accepts legacy workbooks with `截图` in column C and `Key Path` in column D.

**Offline HTML** keeps four columns (`中文`, `英文`, `截图`, `Key Path`) and embeds original screenshots. Missing files leave blank screenshot cells. Manual tasks may display `人工`. Review screenshots for sensitive information before sharing or copying them. Click a cell to select it or double-click a screenshot to enlarge it. Shift-click the opposite corner to select a rectangle, or click a header to select a column. Use Ctrl+A and Ctrl+C (Cmd+A and Cmd+C on macOS) to select all and copy. Choose `复制截图列` for screenshots alone. The receiving app must support HTML paste with embedded images.
