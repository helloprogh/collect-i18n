# CLI JSON protocol

In the examples below, `<CLI>` is the command prefix resolved by `SKILL.md` (either `collect-i18n` or `node <absolute-dist/bin.js>`). Every project command must include:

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
<CLI> run --output <absolute-xlsx> --deadline-minutes 120
<CLI> run --key modal.title modal.save --route /users --hover "#menu" --click "#open"
<CLI> run --plan-file <absolute-json> --output <absolute-xlsx>
<CLI> start --background
<CLI> start --session <session-id> --background
<CLI> status --session <session-id>
<CLI> finalize --session <session-id>
<CLI> stop --session <session-id>
```

`doctor` reports `data.localePreflight.browserLocale`, the optional language cookie name in `localeCookie`, and `localeStorage` entries with `area` and `name`. This static check runs without opening a browser. Chinese capture sessions also inspect Vue I18n and rendered marker text before and after each screenshot. A task with `[locale_mismatch]` has no new screenshot. Verify the application's language selection and retry after switching to Simplified Chinese.

`run` is the Skill default. It diagnoses, initializes or refreshes, starts or reuses the service, waits for deterministic work, and exports a progress workbook with a matching offline HTML file. It returns `sessionId`, `studioUrl`, `appUrl`, `deadlineAt`, `nextAction`, status, and workbook details. Foreground runs release their ports and omit the Studio URL. Use `start --session <id> --foreground` for a long-lived service when needed. On startup issues inspect `status.lastFailure` and the reported service log. Give the command enough time for the deterministic pass.

`run` executes the specified interactions for the first selected Key. A plan file can instead supply one TriggerPlan or an ordered array for multiple targets. Read `interactions` and compare `status.scope` with the intended selection. `export --session <id>` preserves the session selection. An explicit `--key` can narrow it further.

`nextAction: restart` means the service stopped or was interrupted while unresolved work remains. Recover only with `start --session <same-session-id> --background`; an unqualified `start` creates a different session with different task IDs. Resuming restores interrupted deterministic work to `pending` and safely returns an interrupted Agent task to the appropriate Agent/manual state.

Use `stop --session <session-id>` for workflow cleanup. It refuses to stop a different live session. Never stop an active session merely because `init` or `scan` reports it; reuse it through `run`/`status` unless the user explicitly asks to discard it.

Status counts are authoritative:

- `total`: indexed source-locale keys.
- `pending`: deterministic tasks not yet attempted.
- `running`: an executor currently owns the task.
- `captured`: tasks with validated runtime screenshot evidence.
- `needs_agent`: tasks available to the Skill.
- `needs_manual`: tasks handed to assisted human fallback.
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

`agent next` returns `done`, `reason`, persisted `deadlineAt`, exact `remainingSeconds`, `task`, `routeBatch`, and current status. Stop Agent planning on `reason: deadline_reached`; finalize and export immediately. When `requiresInteraction` is true, retry the route with an action that reveals a different UI state. The task is the required evidence anchor. `routeBatch` summarizes all unresolved keys sharing its preferred route with total/returned counts, section/kind/service counts and source files, plus a small representative sample of key paths, Chinese text, locations, and source-proven action hints. It is deliberately capped and reports `truncated` when runtime checkpoints should discover additional keys.

`agent submit` performs schema and task/key correlation checks. `agent execute` owns the real browser interaction and automatically resumes the requested stopped/interrupted session when no service is alive. It refuses to hijack a different live session. Do not use a separate browser tool during execution. A task receives at most two Agent executions; after the second failure it enters `needs_manual`, and further Agent submissions or executions are rejected. A `capture` step records all currently visible unresolved Key Markers at that checkpoint; the final target capture remains mandatory.

The queue prioritizes the largest reliable route batch, then retryable/source-evidenced actions inside it. After a successful plan, `additionalEvidence` combines keys captured at explicit checkpoints and in the final browser state. Treat those keys as complete and continue with a fresh `agent next`; do not replay the same interaction once per key.

## Finalization

```text
<CLI> finalize --session <id>
```

Run only after `pending` and `running` are both zero, and after Agent processing is exhausted or the deadline is reached. The command settles remaining `needs_agent` tasks without creating evidence:

- `needsManual`: unresolved dynamic-source keys (`unresolved_dynamic_source`) and every other unresolved key (`assisted_manual_fallback`).

The result contains `settled`, the exact `keys` in each category, and the latest `status`. Keep the screenshot statuses produced by the exporter. Do not add status columns or annotate cells.

## Assisted manual queue

```text
<CLI> manual open --session <id>
<CLI> manual open --session <id> --key <key-path> --route <path>
<CLI> manual capture --session <id> --key <key-path>
<CLI> manual capture --session <id> --key <key-path> --route /users --click "#open"
```

`manual open` listens until the Key is visible. `manual capture` checks a live Key, saves the highlighted viewport and returns evidence directly. Omit the route to keep the current page. A captured Key returns `reused: true`. Neither command requires Studio.

## Export and import

```text
<CLI> export --session <id> --output <absolute-xlsx>
<CLI> import --session <id> --file <absolute-xlsx> --dry-run
<CLI> import --session <id> --file <absolute-xlsx> --apply
```

Both `run` and `export` write the requested `.xlsx` and a matching `.html` beside it. Studio can download either format separately. Report the paths returned in the JSON response.

| Command | Excel | Offline HTML |
| --- | --- | --- |
| `run` | `data.workbook.outputPath` | `data.workbook.htmlPath` |
| `export` | `data.outputPath` | `data.htmlPath` |

Both files use the same Key order, screenshot statuses and four columns (`中文`, `英文`, `截图`, `Key Path`). Missing files leave blank screenshot cells. Manual tasks may display `人工`. Review screenshots for sensitive information before sharing either file.

**Excel** is the only format for importing translations. Its single worksheet embeds screenshots at native pixel dimensions. The 75% zoom changes only the view. Translate rows with a Key Path and keep the blank spacer rows for tall images in place.

**Offline HTML** embeds the original images in one file with one row per Key. Click a cell to select it or double-click a screenshot to enlarge it. Shift-click the opposite corner to select a rectangle, or click a header to select a column. Use Ctrl+A and Ctrl+C (Cmd+A and Cmd+C on macOS) to select all and copy. Choose `复制截图列` for screenshots alone. The receiving app must support HTML paste with embedded images.
