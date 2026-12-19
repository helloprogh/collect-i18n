---
name: collect-i18n
description: "Operate Collect I18n for real Vue 3/Vite/Vue I18n projects: diagnose and initialize a project, start the persistent local collector, process remaining UI translation keys with bounded Agent TriggerPlans, hand irreducible tasks to the assisted manual queue, export a four-column translation workbook and an offline HTML copy with embedded screenshots, and validate or apply translated workbook returns. Use when the user asks to collect i18n screenshots, prepare translation Excel, process zh-cn/en-us locale JSON, capture form validation or Element Plus messages, or import translated en-us copy."
---

# Collect I18n

Use the `collect-i18n` CLI for scanning, browser state, request mocks, evidence, SQLite state and exports. Your job is to determine how the application selects Simplified Chinese before launch, prepare any required language settings and design bounded TriggerPlans for unresolved Keys. Identify tasks by Key alone. Never infer identity from source locations or similar translations.

## Resolve the CLI first

Resolve one command prefix once and reuse it for the whole run. The Skill ships a fully bundled engine, so the bundled CLI below is the default and needs no separate install:

1. Use the Skill bundled engine: `node <skill-directory>/cli/bootstrap.mjs`. This is the default. The bootstrap reuses an explicitly configured driver, a compatible local dependency or the versioned cache. Set `COLLECT_I18N_PLAYWRIGHT_MODULE` to an absolute Playwright entry and `COLLECT_I18N_SKIP_DRIVER_INSTALL=1` for offline use. When installation is needed, it runs in the external driver cache. Vite is resolved from the target project at runtime.
2. If `COLLECT_I18N_CLI` names an absolute `dist/bin.js`, use `node <that-file>` instead.
3. Otherwise, if `collect-i18n` is on `PATH`, use it directly.
4. When this Skill is running from a source checkout, the repository-relative `packages/cli/dist/bin.js` is also valid after confirming it exists.

Run `--version` before touching the target project. Treat `<skill-directory>` as the absolute path to the installed `collect-i18n` skill folder (the one containing `SKILL.md`).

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
3. If the existing settings match, omit `--locale-file`. Otherwise write a temporary, strict JSON file outside the project using the [session language settings](references/cli-protocol.md#session-language-settings) format. Include only verified, non-sensitive language preferences. Never guess, copy a cookie jar, include tokens, inject scripts or edit application code.
4. Validate the file with `doctor --locale-file <absolute-json>`. Check the resulting names and areas, then add the same `--locale-file <absolute-json>` to the `run` below or to a new `start`. Choose one launch command. Resume an existing session with its saved settings. Never replace them mid-session, launch a second collector or stop another service.

The collector checks the active locale and rendered text before and after each screenshot. Inspect actual evidence for the target and surrounding UI to catch fallback translations. Check `status.localeMismatchCount` even if `status.lastFailure` shows an unrelated error. Inspect `interactions` for `[locale_mismatch]`. If the preference cannot be safely expressed or the UI is still wrong, use a bounded TriggerPlan to select Simplified Chinese through the real switcher. If no safe UI path works, report the blocker and any correction supported by the source for a future session. Never count a rejected screenshot.

When the user specifies individual translation keys, append `--key form.save form.cancel` (using their exact Key Paths) to `run` or a new `start`. For an existing session containing those keys, use `export --session <id> --key form.save form.cancel --output <absolute-xlsx-path>` to deliver only the requested rows. A selected session automatically retains its scope on export. Check `status.scope` and repeat the filter only when exporting a subset of a broader session. Report unknown keys or conflicting scopes without falling back to a full run.

Run `run --output <absolute-xlsx-path> --deadline-minutes <user-budget> --deterministic-timeout-minutes 8`. Use 120 minutes only when the user supplied no deadline. Give the command an execution-tool timeout of at least 10 minutes; do not let a short default shell timeout terminate its collector. This checks the environment, initializes or refreshes the real project index, starts or reuses the collector, waits for deterministic work, and writes an Excel workbook and a standalone HTML file. Record `sessionId`, `studioUrl` when available, `appUrl`, `deadlineAt`, `nextAction`, `data.workbook.outputPath` and `data.workbook.htmlPath`.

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

Call `agent next --session <id>`. It returns the persisted end-to-end `deadlineAt` and `remainingSeconds`; do not estimate the budget from wall-clock memory. If `done` is true, leave the loop. `reason: deadline_reached` means finalize and export immediately. When `requiresInteraction` is true, choose a new interaction for the suggested route. Saturation alone never means the queue is empty. The response may include route-level hints and a small task sample. Treat each Key as the task identity; source locations and occurrence metadata are not part of the capture contract.

For each returned task:

1. Treat `routeBatch` as the unit of work, not the single anchor key. Use its aggregate counts to understand the route; do not enumerate or classify every key in the representative sample. Read each listed source file at most once for that route, using reported occurrence lines and only directly referenced handlers, validation rules, request clients, or local mock fixtures. When `truncated` is true, let runtime checkpoints discover the omitted keys rather than requesting or reconstructing a complete static list.
2. Build a source-evidenced route coverage path. Start from the route's initial state, then visit the smallest set of high-fan-out states: tabs, drawers, dialogs, validation groups, table loads, request outcomes, and Element Plus services. Insert a `capture` checkpoint after the initial state and after every state transition; each checkpoint records every visible unresolved Key Marker before the next transition changes the page.
3. Create one strict version-1 TriggerPlan for the route batch, within the 40-step limit. Keep the returned task as `targetKey` and make its state the final state so primary evidence remains attributable. Prefer stable role, label, test-id, or exact source-derived CSS locators. Prefer role locators for semantic radio and checkbox controls: the executor clicks their visible wrapping label even when a component library covers the native input. Use a zero-based locator `index` only when the source proves the same stable locator is intentionally repeated. Use request mocks only when the target is an API success/error state and the response contract is source-evidenced.
4. Save the JSON below `.collect-i18n/plans/`.
5. Run `agent submit`, then `agent execute`.
6. Accept the task only when execution returns evidence with the target key, visible rectangle, route, and screenshot path. Count checkpoint and final-state `additionalEvidence` as completed work. A successful route plan should normally remove dozens of keys; do not create separate plans for keys captured at checkpoints.
7. On the first failure, call `agent next` again and make one evidence-driven correction only when the task is returned. A task moves to `needs_manual` after the bounded retry budget. Do not infer success from a similar translation string; wait for the exact Key Marker to appear in the DOM.

`agent next` prioritizes the unresolved route with the largest fan-out, then an actionable anchor inside that route. Process one route plan at a time so browser state and failure evidence remain attributable. If the same route remains, make one focused follow-up plan only for states the first route plan missed; do not restart source analysis. Never alter source code to make an Agent plan succeed.

`agent execute` automatically restores its own stopped/interrupted session — both when no service is alive (resume + service boot re-drives the deterministic queue) and when the live service still owns that session in a stopped state (session resume through the service). If it reports that another session is active, stop and report the conflicting session ID; never create or switch to another session behind the user's back.

### 3. Finalize, deliver on time, and hand off the irreducible remainder

Poll `status` between tasks. When `deadlineAt` is reached, or when `agent next` returns `done`, first require `pending` and `running` to be zero, then run `finalize --session <id>` exactly once. Do not classify keys from prose or coverage targets. Do not classify a Key as dead because static source scanning did not find it. Only a valid Marker in a real DOM node can establish that the Key rendered; unresolved Keys remain available for Agent or manual handling.

After finalization, run `export` immediately even if manual items remain. Confirm finalized category counts, unique screenshot count, duplicate evidence count, coverage, manual percentage, row count, and embedded image count.

Confirm that both exports exist. Report screenshot collection as complete only when no manual items remain.

To capture a currently visible Key without Studio, run `manual capture --session <id> --key <key>`. For interactive targets, supply `--route` and ordered `--hover` and `--click` steps as needed, or use `--plan-file` with one TriggerPlan. If you need the user’s help, ask for the missing workflow steps. Summarize the exact target Key, Chinese text, route hints and any last error.

Use `manual open --session <id>` only when the target can appear on the collector’s own headless page without further interaction. The tool listens for the exact Key Marker in real DOM text nodes, supported attributes and form values, including content rendered through slots, nested components and Teleport. When a visible marker appears, the tool highlights its DOM element and screenshots the whole viewport. The scanner keeps the key on the observed node and cleans the visible text and ARIA attribute so exact accessible-name locators can work. Repeated instances of the same Key share one task and one screenshot. Strings that never enter the DOM are outside the collector's scope. The human does not manually crop or label screenshots.

Repeat `manual open` only after the previous target is captured or the user asks to move on.

### 4. Export or import

For export, run `export --session <id> --output <absolute-xlsx-path>`. Confirm the returned row and image counts. Deliver the Excel workbook at `data.outputPath` for translation and the offline copy at `data.htmlPath` for viewing and copying original screenshots. Both exports contain all selected Keys and the same four columns (`中文`, `英文`, `截图`, `Key Path`). Full screenshots can contain sensitive data. Remind the user to review them before sharing either file or pasting images elsewhere.

Use only the returned `.xlsx` for import. Run `import --file <absolute-xlsx-path> --session <id> --dry-run` first. Report duplicate, unknown, missing, or modified-Chinese issues from the JSON response. Run the same command with `--apply` only when validation has no fatal issues and the user's request authorizes importing the return.

## Completion

Stop the collector only with `stop --session <id>` so a concurrent or newer workflow cannot be terminated accidentally.

Finish with session totals, unique screenshot count, duplicate evidence count, coverage, skipped count and reasons, remaining manual count, deadline result, both export paths or written en-us files, and nonfatal diagnostics. If manual items remain, identify the outstanding screenshots and hand those Keys to the Studio queue.
