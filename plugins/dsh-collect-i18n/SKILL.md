---
name: collect-i18n
description: Collect real Vue I18n Key markers from a Vue 3 + Vite application, capture one screenshot per Key, and export or safely import the translation workbook.
---

# Collect I18n Skill

Use this Skill when the user asks to collect internationalized UI text, capture translation screenshots, prepare the translation workbook, or validate and write back translated Excel.

## Identity rules

- The i18n Key Path is the only translation-task identity.
- Translation text is display data only. Never use translated text to infer or merge Keys.
- Different Keys remain different tasks even when their rendered text is identical.
- The same Key appearing in multiple places is one task and needs at most one successful screenshot.
- Do not request or use source occurrence IDs, source line numbers, component names, VNode anchors, or evidence grades.
- A task is captured only after a valid Key Marker is found in real DOM, its element is visible and screenshotable, and the screenshot is persisted.
- Text that never enters DOM is outside the collector's responsibility.

## Runtime model

Collect I18n starts the target project's own Vite dev server with a temporary Bootstrap plugin. The plugin imports the configured existing vue-i18n instance and registers the public post-translation handler before the application entry runs. It does not edit business source files or the target Vite config.

The handler appends a deterministic, reversible invisible Marker for the Key. The browser runtime scans supported DOM text nodes and attributes, maintains a Key Registry, and watches dynamic DOM changes. The marker protocol is self-contained and does not depend on a process-local mapping table.

The base adapter targets the global Composer. Do not claim local Composer, `i18n-t`, `v-t`, or `rt()` coverage unless the project has an explicit verified adapter for that path.

## Default workflow

Run from the target project root:

```text
node <skill-root>/cli/bootstrap.mjs --project <project-root> --json --non-interactive run --output <output.xlsx> --deadline-minutes 120
```

The CLI checks the environment, initializes or refreshes the locale Key Catalog, starts or reuses the capture service, runs deterministic capture, and exports the current four-column workbook.

Check both process exit code and JSON `ok`. Preserve the returned `sessionId`, `studioUrl`, `appUrl`, `deadlineAt`, task counts, and `nextAction`.

If `nextAction` indicates deterministic work remains, continue polling the same session. Do not create a new session to resume an active run.

## Agent queue

When deterministic capture has finished, process remaining Key tasks:

1. `agent next --session <session-id>` obtains the next Key task.
2. Use the Key Path and source-language text as the identity and context.
3. Start from the configured application entry route unless the task context or observed UI provides a better route.
4. Inspect the actual page and plan only the minimum navigation or UI actions required to render the Key.
5. Submit a TriggerPlan whose `targetKey` exactly matches the task Key.
6. Execute the plan through the CLI. The runtime waits for the Key Marker and captures the first valid visible target.
7. If execution fails, inspect the actual error and make at most one evidence-based correction. Do not invent a screenshot or use text similarity as proof.

TriggerPlan supports only its documented navigation, click, fill, press, select, hover, wait, waitForKey, waitForText, capture, reload and bounded request-mock steps. Never add arbitrary JavaScript or Shell execution.

## Manual assistance

When a task reaches `needs_manual`, use:

```text
manual open --session <session-id> --key <key-path>
```

Perform the normal business operation in the opened target page. The collector watches for the Key Marker and captures the first valid visible DOM target. Do not record or replay the user's business actions as reusable automation.

## Export and translation import

Export at any time:

```text
export --session <session-id> --output <absolute-xlsx-path>
```

The workbook has exactly four columns: `中文`, `英文`, `截图`, `Key Path`. Missing screenshots remain blank; they are never fabricated.

Validate a returned workbook before applying:

```text
import --session <session-id> --file <translated.xlsx> --dry-run
import --session <session-id> --file <translated.xlsx> --apply
```

Only `import --apply` writes to the configured target-language JSON files. Review the dry-run result and Git diff before accepting the changes.

## Safety and privacy

- Run only against a local, trusted project for which the user has authorization.
- The tool executes the target Vite config, plugins, and application code.
- Use a test environment and minimal request mocks for workflows with side effects.
- Screenshots, browser profiles, cookies, workbooks, and local service capabilities may contain sensitive data. Keep them in the configured local state directory and do not upload or commit them without review.
- Do not put passwords or long-lived tokens in TriggerPlans or shared logs.
