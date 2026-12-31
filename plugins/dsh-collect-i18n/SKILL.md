---
name: collect-i18n
description: "Operate Collect I18n for real Vue 3/Vite/Vue I18n projects: diagnose and initialize a project, start the persistent local collector, process remaining UI translation keys with bounded Agent TriggerPlans and source-based mock data, hand irreducible tasks to the assisted manual queue, export a three-column Excel workbook for English translations and an offline HTML table with embedded screenshots, and validate or apply translated workbook returns. Use when the user asks to collect i18n screenshots, prepare translation Excel, process zh-cn/en-us locale JSON, capture data-dependent states, form validation or Element Plus messages, or import translated en-us copy."
---

# Collect I18n

Use the `collect-i18n` CLI for scanning, browser state, request mocks, evidence, SQLite state and exports. Your job is to determine how the application selects Simplified Chinese before launch, prepare any required language settings and design bounded TriggerPlans for unresolved Keys. Identify tasks by Key alone. Never infer identity from source locations or similar translations.

**Make every effort to capture and verify every requested Key.** Large mock datasets, deep interactions, a failed attempt, high coverage, `queue_empty` and `needs_manual` are never reasons to stop. Work through all safe paths within the user's authorization and time limit. When one Key is blocked, pursue the others. Never fabricate evidence, change the app, bypass access controls or write real business data to raise coverage.

## Resolve the CLI first

Resolve one command prefix once and reuse it for the whole run. The Skill ships a fully bundled engine, so the bundled CLI below is the default and needs no separate install:

1. Run `node <skill-directory>/cli/bootstrap.mjs` with Node.js 22.13+ from the full extracted release or a complete Collect I18n repository checkout. The source entry uses the matching checked-in plugin engine without a build. The bundled engine includes its Playwright driver. Never install anything in the Skill or app. Capture needs the app's own dependencies and an installed Chrome, Chromium or Edge. Check `doctor` → `browserRuntime`. To select a trusted local browser use `COLLECT_I18N_BROWSER_EXECUTABLE` with its absolute path.
2. If `COLLECT_I18N_CLI` names an absolute `dist/bin.js`, use `node <that-file>` instead.
3. Otherwise, if `collect-i18n` is on `PATH`, use it directly.
4. When this Skill is running from a source checkout, the repository-relative `packages/cli/dist/bin.js` is also valid after confirming it exists.

Run `--version` before touching the target project. Treat `<skill-directory>` as the absolute path to the installed `collect-i18n` skill folder (the one containing `SKILL.md`).

## Choose the workflow

**Returned Excel only** — Go directly to import. Skip doctor, init, scan, the collector, Playwright and the capture checklist. Use Node and the release CLI with the selected worktree's locale JSON. Never install packages or start a dev server for a return.

1. Run `import --file <absolute-xlsx> --dry-run --summary`. Specify `--session <id>` only when the origin is known and matches this checkout. Use `--locale-root <dir>` to disambiguate packages and `--key <keys...>` for a user-requested subset. Never guess the most recent session or remove a scope to get past a validation error.
2. Check `canApply`, `addedRows`, `updatedRows`, `alreadyCurrentRows`, `issueCount` and `sampleChanges`. Read `reportPath` for the full diff, files and row-level issues. Fix the cause of any blocking mismatch with the user's guidance. Never invent a translation or silently discard a row.
3. When authorized, apply the same file and scope using `--apply --preview-id <previewId> --summary` in place of `--dry-run`. A changed preview needs a fresh review. If all rows already match, report that there is nothing to write. Check `applied`, `writtenFiles` and `backupFiles`. Repeat the dry run to verify no pending changes. Return a concise summary and the report and backup paths. Stop here for an import-only task.

**Existing session** — Run `artifacts --list` to locate it and `artifacts --session <id>` to refresh its private manifest. Use `export --session <id>` for delivery without relaunching the project. Use `capture --session <id> --plan-file -` to submit an ordered batch of revised plans over stdin. Always preserve the original scope.

**New capture** — Continue below. Default outputs are session-specific. Only add `--output` for an explicit destination. Keep local diagnostics and test data private. Share only the requested deliverables.

## Operating rules

- Run commands against the user's real project. Never add expected strings, test-only pages, fake routes, or forced visibility code to improve coverage.
- Add `--project <absolute-path> --json --non-interactive` to every command.
- Treat successful runtime evidence as completion. Static text matches and Agent claims are hints, not evidence.
- Playwright always captures headlessly. `--foreground` only controls the service process. Never ask the user to trigger a capture by interacting with a desktop window or a separate browser tab.
- Do not manipulate the project browser while `agent execute` is running. Wait for the CLI result, then analyze its evidence or error.
- Do not use arbitrary browser evaluation, shell steps, external navigation, or unbounded waits in a TriggerPlan.
- Use the selected worktree as `--project`, including when it links to shared `node_modules`. The collector handles Vite integration itself. Never edit the application's Vite config, install project dependencies or replace the link to enable capture. New configs use `i18n.module: "auto"` to attach at `createI18n()`. If `collector_not_ready` persists, check the reported stage and actual client import. For a pre-bundled instance, inspect its exported module and suggest `i18n.module` and `i18n.exportName` in the collector config. Never infer Key identity from translated text.
- If `init` or `scan` reports an active session, do not stop it merely to obtain a fresh run. Use `run`/`status` to reuse it, or report the conflicting owner when its session ID differs from the one returned to this workflow.
- Treat the capability embedded in `studioUrl` as a local session secret. Show or open it only for the requesting user; never copy it into TriggerPlans, project files, commits, issues, or shared logs, and redact it from summaries.
- Keep English equal to Chinese in both new exports. Do not create a status column or annotate untranslated cells.
- When importing a return, treat empty English or English equal to Chinese as untranslated and leave the target JSON unchanged.
- Never invent screenshots for locale-only or non-visual keys. After Agent work, use the CLI `finalize` command as the only authority for classifying unresolved tasks.

Read [CLI protocol](references/cli-protocol.md) before operating the tool. Read [TriggerPlan](references/trigger-plan.md) before creating an Agent plan.

## End-to-end workflow

### 1. Prepare and start

Before each new Chinese capture session, determine the language settings yourself.

1. Run `doctor` before launching the browser. Read `data.localePreflight` for the suggested `localeCookie` name, project-relative `localeCookieSources.read` and `.write` paths, and `localeStorage` names and areas. `browserLocale` is only a browser preference.
2. Inspect the actual Vue I18n initialization and language switcher, even when detection found nothing. Follow imported constants and helpers. Trace the Simplified Chinese choice to the exact stored value, then check how startup reads and decodes it and which preference wins. A UI locale code can differ from the stored value.
3. If the existing settings match, omit `--locale-file`. Otherwise pipe strict JSON through `--locale-file -` or write a temporary private JSON file outside the project using the [session language settings](references/cli-protocol.md#session-language-settings) format. Include only verified, non-sensitive language preferences. Never guess, copy a cookie jar, include tokens, inject scripts or edit application code.
4. Validate the file with `doctor --locale-file <absolute-json>`. Check the resulting names and areas, then add the same `--locale-file <absolute-json>` to the `run` below or to a new `start`. Choose one launch command. Resume an existing session with its saved settings. Never replace them mid-session, launch a second collector or stop another service.

The collector checks the active locale and rendered text before and after each screenshot. Inspect actual evidence for the target and surrounding UI to catch fallback translations. Check `status.localeMismatchCount` even if `status.lastFailure` shows an unrelated error. Inspect `interactions` for `[locale_mismatch]`. If the preference cannot be safely expressed or the UI is still wrong, use a bounded TriggerPlan to select Simplified Chinese through the real switcher. If no safe UI path works, report the blocker and any correction supported by the source for a future session. Never count a rejected screenshot.

When the user specifies individual translation keys, append `--key form.save form.cancel` (using their exact Key Paths) to `run` or a new `start`. For an existing session containing those keys, use `export --session <id> --key form.save form.cancel` to deliver only the requested rows. A selected session automatically retains its scope on export. Check `status.scope` and repeat the filter only when exporting a subset of a broader session. Report unknown keys or conflicting scopes without falling back to a full run.

Run `run --deadline-minutes <user-budget>`. Leave the deterministic timeout adaptive unless necessary. Use 120 minutes only when the user supplied no deadline. Give the command an execution-tool timeout of at least 10 minutes; do not let a short default shell timeout terminate its collector. This checks the environment, initializes or refreshes the real project index, starts or reuses the collector, waits for deterministic work, and writes an Excel workbook and a standalone HTML file. Record `sessionId`, `data.artifacts`, `studioUrl` when available, `appUrl`, `deadlineAt`, `nextAction`, `data.workbook.outputPath` and `data.workbook.htmlPath`.

Stop on a failed required check and report the concrete project prerequisite. Do not replace an invalid existing configuration automatically. Report actual counts from JSON; never invent coverage.

Deliver both progress files even when some screenshots are missing. Preserve the Chinese and English text and the screenshot status from the exporter.

If `nextAction` is `restart`, or the returned session `status` is not `running` while unresolved tasks remain, run `start --session <same-sessionId> --background`. Never recover with an unqualified `start`: that creates a new session, invalidates task IDs and plans, and can associate screenshots with the wrong run. Poll `status` until `pending` and `running` are both zero, then run `export` again to refresh both files before entering the Agent queue.

If `nextAction` is `deterministic_continue`, the deterministic window ended early but the session is still running: keep polling `status` for the same session until `pending` and `running` are both zero, then run `export` again to refresh both files. The default `--deterministic-timeout-minutes` adapts to the key count as `max(15, ceil(total/60))`. If you know how to open a dialog, use `run --key <target> <sibling> --hover <selector> --click <selector>` or supply `--plan-file` with one TriggerPlan or an array. Plans run only for unresolved Agent targets in scope. Check `interactions`, then use `agent next` for the remainder. Foreground runs close the service when done. Use `start --session <id> --foreground` in a separate persistent process if background services are unavailable. The deterministic pass visits the configured application entry route, scrolls the page and performs bounded generic interactions. Only Key Markers decoded from actual DOM text nodes, supported attributes and form values are eligible for capture. No offscreen mirror, translation-text matching or source-occurrence inference is used. Teleported and transient content is captured only while its marked string exists in the DOM. An optional one-shot login is supported when `browser.login` is configured. Dynamic-prefix keys are discovered when their concrete Key Marker appears in the DOM.

If `nextAction` is `failed`, stop the workflow and report the collector startup or infrastructure error. Do not reinterpret an unavailable browser as 100% Agent work. Do not treat the session-level `status: stopped` or `status: interrupted` as an automatic-phase result; `automatic.phase` is the automatic-phase field.

Present progress using only returned fields, for example:

```text
词条总数：<counts.total>
已生成截图：<uniqueScreenshotCount>
等待 Agent：<counts.needs_agent>
等待人工：<counts.needs_manual>
当前处理：<current.key_path, if present>
```

### 2. Process the Agent queue

**Run the [multi-round recovery procedure](references/deep-recovery.md) for every incomplete session.** Use the whole manifest to group missing Keys by render condition. Work backwards to an observable prerequisite for each transition. Capture high-yield views first, then data-specific branches, then transient and deeply nested states. Reconcile the entire scope after every batch, including failed and manual tasks. A zero-gain round calls for a revised hypothesis. Never stop at a coverage percentage or a fixed number of rounds.

Call `agent next --session <id>`. Use the returned `deadlineAt` and `remainingSeconds`. When `requiresInteraction` is true, choose a new interaction for the suggested route. Saturation alone never means the queue is empty. When `done` is true, save `remainingKeys` and proceed to step 3 for both `queue_empty` and `deadline_reached`. This ends Agent dispatch only.

For each returned task:

1. Plan for the `routeBatch` as a whole. Use `sourceFiles` and sample `locations` as lookup hints. If missing, search for the exact Key or dynamic prefix and follow its call site. Reuse that analysis across the route. When `truncated` is true, let runtime checkpoints discover other Keys.
2. Determine what makes each relevant branch render. Follow template conditions, computed properties and enum mappings back to form input, local state or response fields. For data-dependent Keys, **construct the scenario yourself** using [request mocks](references/trigger-plan.md#request-mocks). Trace response transformations, types and fixtures. Check whether requests use HTTP, an [in-memory Axios adapter](references/trigger-plan.md#axios-adapters) or local state. Inspect the actual component events for validation messages. Model the smallest consistent set of synthetic records across all required requests. Never inject translated text, change the application, forge permissions or cause real writes.
3. Build a version-1 TriggerPlan within 160 steps. Use [named stages](references/trigger-plan.md#staged-plans) for multi-screen workflows or changing data. Put each rule in the stage that triggers it. Keep dependent actions together, use one consistent dataset and choose a missing Key in the last state as the target. With nonempty `mocks`, omit `steps` to explore automatically. For a known path use `route` or a leading `goto` and replay its controls. Wait for each prerequisite with `waitForMock` or `waitForLocator`. For [nested UI and canvases](references/trigger-plan.md#nested-ui-and-canvases), use `explore` after opening the correct branch or plan precise gestures such as `drag`, `wheel` or `hoverAt`.
   - Use `waitForKey → capture` before dismissing a toast or dialog, moving off a hover target, leaving a field or changing pages. The first target frame in the final stage persists. Earlier stages can safely capture sibling Keys. Use `focus` and `blur` for field hints.
   - For [hints that disappear on release](references/trigger-plan.md#capture-before-releasing-the-mouse), use `mouseDown → mouseMove → waitForKey → capture → mouseUp` on isolated, resettable data. If a key must stay down, pair `keyDown` and `keyUp` around the hover or drag in that same plan. Release the mouse first.
   - Trace [clipboard interactions](references/trigger-plan.md#clipboard) to the actual handler. Use `paste` for a paste event, or `setClipboard` before clicking a control that reads the clipboard. For asynchronous writes, use `waitForClipboard`. Keep the steps in one plan with synthetic data and capture the real Key before the hint disappears.
   - For [loading indicators](references/trigger-plan.md#loading-indicators), trigger a required mock with `delayMs`, then use `waitForMockPending → waitForKey → capture → waitForMock`. Verify the response was fulfilled.
4. Pass plan JSON over stdin with `--plan-file -`, or place a file under the returned `data.artifacts.plansDir`. Avoid loose files in the application, Skill directory and system temp. Only include sanitized test fixtures. Submitted plans are automatically archived.
   For short-lived local UI, first try its own timing control. Only for a confirmed local display timer in a test fixture, use [extendTimer](references/trigger-plan.md#local-display-timers). For network responses use request mocks.
5. Check long and generated plans first with `capture --session <id> --dry-run --plan-file -`. Then supply the JSON again for execution. Prefer `capture --session <id> --plan-file -` for an ordered JSON array of compatible recovery scenarios. Scope is validated before execution and already captured Keys are skipped. Review `interactions`, including `additionalKeys`, `mockHits` and any `deferred` paths. Check `batch.reportPath`, `batch.newCaptures` and `batch.unresolvedKeys` for this batch and the manifest for all remaining Keys. For large batches use `--summary` and read the full report. For an individual task use `agent execute --session <id> --key <key> --plan-file -`. A separate `agent submit` is optional.
6. Check every required rule has a positive count in `evidence.mockHits`. Require the actual target Key Marker, visible rectangle, route and screenshot path. Inspect the screenshot for the intended data state and Simplified Chinese UI. Count `additionalEvidence` as completed work.
7. On failure, retain `additionalKeys` from completed checkpoints. Compare `stageId`, `stageStep`, `completedStages`, `targetState`, `visibleKeys`, `locatorState` and `missingMockIds`, then [inspect failedStep, requests and mockHits](references/trigger-plan.md#verify-the-scenario). Fix the earliest unmet prerequisite, then call `agent next` and use the remaining attempt when the task returns. Track tasks moved to `needs_manual` for step 3.

`agent next` prioritizes the route with the most unresolved Keys. Run batches serially against the same session. Reuse verified routes, fixtures and controls. Split incompatible datasets and mutually exclusive states into focused plans. Keep long paths in one staged plan unless the next starting state can be independently reproduced. Revisit the rendering code when evidence reveals a missed condition. Capture related Keys at each intermediate state.

`agent execute` automatically restores its own stopped/interrupted session — both when no service is alive (resume + service boot re-drives the deterministic queue) and when the live service still owns that session in a stopped state (session resume through the service). If it reports that another session is active, stop and report the conflicting session ID; never create or switch to another session behind the user's back.

### 3. Finalize the Agent queue and pursue every missing screenshot

Poll `status` between tasks. Once `agent next` returns `done`, require `pending` and `running` to be zero, then run `finalize --session <id>` exactly once and `export` immediately. Preserve both progress files. Respect a user-imposed deadline or stop request. If only the tool's default deadline expired, continue in the same session.

Reconcile `remainingKeys`, `status` and the exported HTML against the full requested scope. Include older manual items, failed tasks and rows missing images. The `finalize` result lists only newly settled Keys. A missing source match alone cannot establish that a Key is unused.

Keep using `capture --session <id> --plan-file -` for groups, even in `needs_manual`. For a single missing Key, trace its render condition, correct the data or interaction and run `manual capture --session <id> --key <key> --plan-file <absolute-json>` yourself. This executes a single TriggerPlan headlessly, including mocks and held gestures. Recheck `additionalEvidence` before targeting siblings. For a visible Key omit the plan, or supply `--route` and ordered `--hover` and `--click` steps for simple interactions. Continue with changed, evidence-based plans while safe paths remain.

Refresh both exports after each recovery batch. Verify the Chinese screenshot and highlighted target for each requested Key. Check category counts, unique screenshots, duplicate evidence, coverage, manual percentage, row count and `htmlImageCount`. Report complete only after every requested screenshot is verified. For each genuinely blocked Key, report its Chinese text, rendering condition, attempted data and steps, concrete failure evidence and the missing prerequisite. Only request help for a condition you cannot safely satisfy.

Use `manual open --session <id>` only when the target can appear on the collector’s own headless page without further interaction. The tool listens for the exact Key Marker in real DOM text nodes, supported attributes and form values, including content rendered through slots, nested components and Teleport. When a visible marker appears, the tool highlights its DOM element and screenshots the whole viewport. The scanner keeps the key on the observed node and cleans the visible text and ARIA attribute so exact accessible-name locators can work. Repeated instances of the same Key share one task and one screenshot. Strings that never enter the DOM are outside the collector's scope. The human does not manually crop or label screenshots.

Repeat `manual open` only after the previous target is captured or the user asks to move on.

### 4. Export or import

Before delivery, run `artifacts --session <id> --verify --summary`. Check `verification.ok`, `checked`, `verified` and `problems` alongside `remaining`. The audit covers captured files only. Read `artifacts.verificationPath` for every affected Key. Restore missing originals from an earlier export with `artifacts --session <id> --restore-from <html> --summary`. Recapture any remaining issues in a scoped run. Recheck after recovery, then export and match the HTML image count to the requested scope. Inspect the Chinese UI and highlight separately.

For export, run `export --session <id>`. Keep the session default or use `--output` for a user-specified destination. Deliver the three-column Excel workbook (`中文`, `英文`, `Key Path`) at `data.outputPath` for English translations. It has one row per Key and no screenshots, so `data.imageCount` is always zero. Deliver `data.htmlPath` for offline viewing and copying of original screenshots. The HTML table includes the same Keys in the same order, with a `截图` column before `Key Path`. Confirm `data.rowCount` and `data.htmlImageCount`. Remind the user to review screenshots for sensitive information before sharing HTML or pasting images.

For returned workbooks, follow [the import workflow](#choose-the-workflow). Both the three-column format and the legacy four-column format with `截图` are accepted.

## Completion

Stop the collector only with `stop --session <id>` so a concurrent or newer workflow cannot be terminated accidentally.

Finish with session totals, unique screenshot count, duplicate evidence count, coverage, skipped count and reasons, remaining manual count, deadline result, both export paths or written en-us files, and nonfatal diagnostics. Leave genuinely blocked items in the Studio queue and include the per-Key findings.
