# TriggerPlan version 1

TriggerPlan is a bounded JSON DSL. It cannot execute JavaScript, shell commands, cross-origin navigation, or arbitrary network operations.

```json
{
  "version": 1,
  "targetKey": "users.form.nameRequired",
  "route": "/users/create",
  "mocks": [],
  "steps": [
    { "type": "capture" },
    {
      "type": "click",
      "locator": { "kind": "role", "value": "button", "name": "保存" }
    },
    {
      "type": "waitForKey",
      "key": "users.form.nameRequired",
      "timeoutMs": 10000
    }
  ],
  "rationale": "Submitting the empty source-scanned form exposes its required validation."
}
```

## Locators

Use exactly one supported locator:

```json
{ "kind": "role", "value": "button", "name": "保存" }
{ "kind": "label", "value": "用户名", "exact": true }
{ "kind": "text", "value": "高级设置", "exact": true }
{ "kind": "testId", "value": "save-user" }
{ "kind": "role", "value": "button", "name": "查看详情", "within": { "kind": "testId", "value": "row-42" } }
{ "kind": "testId", "value": "delete-row", "index": 0 }
{ "kind": "css", "value": "form.user-create button[type=submit]" }
```

Prefer role, label, and testId. Use CSS only when source evidence makes it stable. Never select by generated Element Plus class suffix or DOM index if a semantic locator exists.
Use `within` to limit the search to one enclosing row, panel or dialog. It takes one ordinary locator without another `within`. Apply `index` inside that scope. Use zero-based `index` only when the source proves that the same stable locator is intentionally repeated (for example a `v-for` row action). Prefer a row-specific accessible name when one exists; otherwise select the smallest deterministic repeated instance needed by the source-defined scenario.

## Steps

- [`stage`](#staged-plans) starts a named group of actions, optionally with local `mocks`.
- `goto`: `{ "type": "goto", "path": "/users/create" }`; same project origin only.
- `reload` reloads the current document and reruns startup requests. It also resets transient UI state.
- `click`: locator plus optional `timeoutMs`. A semantic role locator that resolves to a covered native radio/checkbox is activated through its visible wrapping label, so prefer `role: radio` / `role: checkbox` over component-library CSS.
- `fill`: locator and a literal `value`. Resolves to the inner editable control when the locator targets a component-library wrapper (for example an Element Plus `.el-input` whose `data-testid` sits on the wrapper div). Never place credentials or secrets in a plan.
- `press`: locator and `key`; also resolves to the inner editable control for wrapped inputs.
- Use [clipboard steps](#clipboard) for copy and paste handlers or a control that reads the clipboard.
- `select`: locator and `value`, where `value` is the visible option label. Works with native `<select>` and with custom dropdowns (for example Element Plus `el-select`): it opens the dropdown and clicks the option whose label matches.
- `hover`: locator.
- `focus` and `blur` give a control focus or remove it. Both take a `locator` and optional `timeoutMs` (100–30000). For hints shown only on focus, use `focus → waitForKey → capture → blur`. For validation triggered on blur, move `blur` before the wait.
- Use [`keyDown` and `keyUp`](#capture-while-holding-a-key) to keep one key pressed during hover or drag.
- Use [`mouseDown`, `mouseMove` and `mouseUp`](#capture-before-releasing-the-mouse) for hints that disappear on release.
- `waitForLocator` accepts `state`. Use `visible` (default) or `attached` for entry, `enabled` or `disabled` for a visible control, and `hidden` or `detached` for exit. Confirm an actual transition with a positive prerequisite before a negative wait. A never-mounted element is already hidden.
- `waitForMock` waits until mock `id` has fulfilled `count` responses (default 1, maximum 100). Use a known ID and a count of 1 for a `once` rule. Waiting for an optional rule explicitly also requires it to respond.
- [`waitForMockPending`](#loading-indicators) waits for an active delayed request by `id` with optional `timeoutMs` (100–30000).
- `explore` follows nested controls from the current state. See [nested UI and canvases](#nested-ui-and-canvases) for gestures and limits.
- [`extendTimer`](#local-display-timers) extends one known display timer in a controlled test fixture.
- `wait`: `milliseconds`, maximum 5000.
- `waitForKey`: target key and optional timeout, maximum 60000.
- `waitForText`: exact visible-source text hint and optional timeout.
- `capture` records visible unresolved Key Markers. It can freeze the primary target during the final stage or anywhere in a plan without stages. Wait for all required mock responses first, except for [loading indicators](#loading-indicators).

The engine does not replay plans for evidence verification. A Key is recognized only by decoding its exact Marker from a real DOM node, and a screenshot is accepted only after the marked element is visible.

A plan has at most 160 steps, including stage headers. The full-plan timeout is 90 seconds for up to 40 ordinary steps, or 180 seconds with stages or more steps. Supply top-level `timeoutMs` (1000–240000) only if needed. Check the user’s remaining time before dispatch and shorten `timeoutMs` if needed. The runner can impose a shorter limit. For persistent targets end with `waitForKey`. For a hover hint, toast, temporary dialog or paginated result, use `waitForKey → capture` before dismissing it or turning the page. The first successful target capture is retained. If the same Key appears earlier in another state, defer the first `capture` until the intended state.

## Staged plans

Follow [the recovery procedure and working JSON example](deep-recovery.md#example-staged-plan) when a workflow spans several views or the same endpoint must return different data. A header is a step such as `{"type":"stage","id":"review","mocks":[{"id":"revision2","url":"/api/orders/42","method":"GET","body":{"revision":2}}]}`.

- Start `steps` with the first header. Use up to 16 stages with unique IDs of 1–64 letters, digits, underscores, dots or hyphens. Each must have an action. Stage one activates before initial navigation. A staged plan with an entry route remounts that document, even if the browser is already on that route. Changing stages keeps the same page, form and clipboard. Explicit navigation and reload still reset the document.
- Top-level rules are shared. They keep their counts and `once` usage. Required shared rules must match before the first checkpoint. Local rules take priority and expire when leaving their stage. Use up to 30 rules active at once, including shared rules, and up to 120 across the plan. Rule IDs must be unique throughout. Wait only for active IDs. Keep future requests out of shared rules.
- Before every stage transition the runner checks required responses and checkpoints visible sibling Keys unless the previous step already captured them. A missing required response stops the transition. For overlapping polls, wait for the required count before switching stages. The runner drains requests already in flight at the boundary. Later unfinished reads from a retired stage cannot supply stale responses. Add explicit `waitForKey → capture` before any earlier state disappears. Only the final stage can capture `targetKey`. Use `waitForMockPending` only in that stage. Pair held inputs and display timers inside one stage.
- Staged plans and plans with Axios adapter rules automatically block unmatched methods other than GET, HEAD and OPTIONS intercepted by the collector page or its active adapter bridge. Ordinary plans can opt in with `"blockUnmockedWrites":true`. Use exact method, URL and payload predicates for each synthetic write. A miss yields `unmocked_write`. Guarded plans discard the document before removing interception, so repeat the verified setup on retry. This guard cannot cover other windows, service workers, WebSockets or unsafe GETs. Always use an authorized isolated test environment.
- Preflight with `capture --session <id> --dry-run --plan-file -`. Each normalized service request must fit in 2,000,000 bytes. Preflight verifies structure and scope only. Execute a corrected full plan in the same session. Never assume the browser was paused at the last successful stage.

## Clipboard

Trace the event that makes the target Key visible. Use `paste` for a paste handler. `fill` cannot trigger that event. For a button that calls `navigator.clipboard.readText()`, use `setClipboard` followed by `click`. Clipboard API access requires a secure project origin such as HTTPS or localhost.

- `setClipboard` requires `text`. An empty string clears the clipboard. Supply optional nonempty `html` alongside the plain text for rich editors.
- `copy` selects the text of a supplied `locator` and sends the copy shortcut. With `selectAll: false`, it focuses the target and sends the shortcut without selecting all. Omit both fields to copy the current selection or send the shortcut to an already focused canvas.
- `waitForClipboard` waits for an exact `text` match, or any nonempty text if omitted. It ignores valid collector markers during comparison and never returns or rewrites the clipboard contents.
- `paste` sends the native paste shortcut to an optional `locator` or the current focus. Omit `text` to use the current clipboard. Supply `text` to write it first. Nonempty `html` requires `text` in the same step.

If the page reads on load, omit the top-level `route` and start with `setClipboard → goto`. For a canvas that handles shortcuts itself, select the node first and omit both locators. Some editors keep copied nodes in memory. In that case skip `waitForClipboard` and check the resulting UI after `paste`.

Each step accepts optional `timeoutMs` (100–30000). `text` and `html` each accept up to 10000 characters. Plans with clipboard steps clear the clipboard at the beginning and end. Keep the entire interaction in one plan. Plan literals are stored locally. Use only synthetic, non-sensitive values and trusted HTML. Check whether a paste can commit changes before trying it.

For an asynchronous copy button, wait for the expected test value before pasting. Adapt the route, locators, value and Keys to the application. If the copy confirmation itself is the target, capture it before pasting.

```json
{
  "version": 1,
  "targetKey": "editor.pasteSuccess",
  "route": "/editor",
  "steps": [
    { "type": "click", "locator": { "kind": "testId", "value": "copy-code" } },
    { "type": "waitForClipboard", "text": "DEMO-42", "timeoutMs": 3000 },
    { "type": "paste", "locator": { "kind": "testId", "value": "code-input" } },
    { "type": "waitForKey", "key": "editor.pasteSuccess" },
    { "type": "capture" }
  ]
}
```

## Nested UI and canvases

Work backwards from the target to its parent dialog, tab, row and route. Reproduce the known path with precise locators. An intermediate control can matter even when it reveals no new Keys. For the remaining safe branch, use `{"type":"explore","maxSteps":12}`. This walks foreground layers, tries details, tabs, hover controls and eligible pans, and stops looking once the target is visible and required mocks have responded.

Automatic interaction and `explore` default to 16 actions. `explore.maxSteps` accepts 1–60, capped by a configured `browser.sweep.maxInteractions`. Both respect disabled sweeps. Automatic pans target grab-cursor canvases and supported diagram or map backgrounds and check visible Keys before release. Use `browser.sweep.panSelector` only for a verified pannable background. Set `browser.sweep.canvasPan` to false for editable boards.

When source code establishes an exact action, prefer it over broad exploration. Suppose the details tab opens a read-only board. Panning left exposes a DOM tooltip trigger on the right. Adapt these steps to the real selectors and rendered geometry.

```json
[
  { "type": "click", "locator": { "kind": "role", "value": "tab", "name": "流程详情" } },
  { "type": "waitForLocator", "locator": { "kind": "testId", "value": "board" } },
  { "type": "drag", "locator": { "kind": "testId", "value": "board" },
    "from": { "x": 420, "y": 120 }, "to": { "x": 160, "y": 120 } },
  { "type": "hoverAt", "locator": { "kind": "testId", "value": "board" },
    "position": { "x": 460, "y": 120 } },
  { "type": "waitForKey", "key": "diagram.nodeHint" }
]
```

Use rendered CSS pixels from the top left of the locator's border box. Keep the drag path inside the viewport and clear of frames. The following gestures take a `locator` and optional `timeoutMs` (100–30000).

- `drag` starts at `from` or the center, moves to `to` and releases before the next step. If `target` is a second locator, measure `to` from that element or omit it for its center. `steps` defaults to 16 and accepts 1–100.
- `hoverAt` and `clickAt` require `position`. `doubleClick` and `rightClick` use the center when `position` is omitted.
- `wheel` uses `position` or the center, required `deltaY` and optional `deltaX`. Deltas range from −5000 to 5000 with at least one nonzero value. Wait for the resulting UI before continuing.

Avoid drags that could edit or save real data. Look for DOM labels or popovers released by the gesture. Text painted exclusively as Canvas or WebGL pixels carries no decodable DOM Marker.

### Capture before releasing the mouse

If the last interaction is a `drag` and the target was invisible before it started, the collector checks for the target just before release. A final `mouseUp` or a pan inside a final `explore` also checks the held state. Only `capture` and `waitForKey` for the same target may follow for this automatic check. Without a verified earlier screenshot, the runner still requires a final target capture.

For a pause, a multi-segment path or an asynchronous hint, split the gesture into steps. Trace the events that show and hide the hint. If `node:moving` shows the drop hint and `node:moved` hides it, target the draggable node explicitly. Use isolated, resettable test data because releasing the button can commit the drop. Replace the route, both Key references, locator and movement with values from the project.

```json
{
  "version": 1,
  "targetKey": "diagram.layerDropHint",
  "route": "/diagram",
  "steps": [
    { "type": "mouseDown", "locator": { "kind": "testId", "value": "demo-node" } },
    { "type": "mouseMove", "deltaX": 120, "deltaY": 40 },
    { "type": "waitForKey", "key": "diagram.layerDropHint" },
    { "type": "capture" },
    { "type": "mouseUp" }
  ]
}
```

- `mouseDown` presses the left button at `position` within a required `locator`, defaulting to its center.
- `mouseMove` moves while held. Supply either a `locator` with optional `position` (default center) or relative `deltaX` and/or `deltaY` in CSS pixels from the previous pointer position. At least one delta must be nonzero. Never combine these modes. Repeat moves to follow a path. Each move accepts `steps` from 1 to 100 (default 16). Both `mouseDown` and `mouseMove` accept optional `timeoutMs` (100–30000).
- `mouseUp` releases at the current position and takes no arguments. Pair every press with a release in the same plan. Only `mouseMove`, wait steps and `capture` can occur between them.

Once the target screenshot is saved, release the button. The hint can disappear immediately. No post-release wait is needed.

### Capture while holding a key

`keyDown` holds one of `Shift`, `Control`, `Alt`, `Meta` or `Space`. Supply a `locator` to focus it first and optional `timeoutMs` (100–30000). Match it with `keyUp` using the same `key` in the same plan. A final `keyUp` checks the target before release. While holding one key you can use `hover`, `hoverAt`, wait steps, `capture` or a split mouse gesture. To drag with Shift held, insert `{"type":"keyDown","key":"Shift"}` before `mouseDown` in the example above and `{"type":"keyUp","key":"Shift"}` after `mouseUp`. Always release the mouse first.

## Request mocks

If only the data conditions are known, provide `route` and nonempty `mocks` and omit `steps` entirely. This runs one `explore` step. Supply explicit `steps` to follow a known path, or just `waitForKey` to wait without exploring.

Build data that makes the application itself choose the translation. Do this for ordinary business states as well as request errors.

1. Find the Key or dynamic prefix in the component. Write down the full condition, including parent visibility, selected tab, row filters, computed values, props, store selectors and permission checks. For dynamic Keys, trace the exact enum-to-suffix mapping.
2. Separate local conditions from remote data. Use real controls (`fill`, `select`, `click`, `hover`) for input, validation and open panels. Trace remote fields through the store, adapters and request interceptors to the browser's method, URL and raw response. Check types, enums, existing fixtures and tests for the contract.
3. Build minimal synthetic responses. Keep real user data and secrets out of plans and screenshots. Preserve the HTTP status, business code, envelope, value types, nullability, nested fields, pagination totals and shared IDs. Use an empty page with total zero for an empty state. For a table, combine compatible enum variants in visible rows. Use separate plans for incompatible states such as populated, empty and failed loads. Distinguish an HTTP failure from a business error returned with HTTP 200.
4. Use up to 30 active `mocks` with unique IDs. For initial requests set `route` or start with `goto`. The runner installs rules before a full navigation even on the same hash route. For lazy requests replay the tab, search or detail action that issues the request. After every required response has been served, capture related Keys. Use [staged plans](#staged-plans) to capture a list before the detail request.

Use authorized test access for permission-dependent UI. Never forge identities, credentials, roles or grants. Never inject translations, Markers or DOM nodes, edit the project or perform real writes. Unmatched requests reach the network unless blocked by the [write guard](#staged-plans). If a contract is unknown or an action could mutate real data, report the missing fixture or safe test setup for manual handling.

### Axios adapters

Check how the project creates its client. Axios using ordinary XHR or fetch uses the default `"transport":"http"`. An app can instead supply `axios.create({adapter: async config => ...})` and return synthetic responses entirely in memory. In that case, set `"transport":"axios"` **on each affected rule** and specify `method`. For example, `{"id":"unavailable","transport":"axios","method":"POST","url":"/api/orders/export","status":503,"body":{"code":"SERVICE_UNAVAILABLE"}}`. Use the actual contract. Include `baseURL` in the matched path. Match transformed query and JSON or form fields. Check the response interceptors and `validateStatus` to choose status and body. Wait for the correct ID and then the actual Key. A failed request alone cannot prove which message appeared.

Use a full TriggerPlan with an explicit route. The collector remounts the document and installs the adapter hook before the app initializes. It handles clients created through the bare `axios` import in the collector's Vite page. Rules do not match other clients, prebundled copies, iframes or service workers. Unmatched reads may reach the original adapter. All adapter plans enable the [write guard](#staged-plans). A cancelled adapter response cannot authorize a pending screenshot. Use fixture data only.

### Example scenario

This example is illustrative only. Derive every path, value and locator from the current project's source. Suppose a list loads on mount. Each row has an `orders.details` button that fetches details. The component renders `orders.status.overdue` only when the selected ID matches, the detail status maps from `OVERDUE` to `overdue`, and `daysLate > 30`. Both clients unwrap `data` on `code === 0`.

```json
{
  "version": 1,
  "targetKey": "orders.status.overdue",
  "route": "/#/orders",
  "mocks": [
    {
      "id": "orders",
      "method": "GET",
      "url": "/api/orders",
      "body": { "code": 0, "data": { "rows": [{ "id": 42 }], "total": 1 } }
    },
    {
      "id": "detail",
      "method": "GET",
      "url": "/api/orders/42",
      "body": { "code": 0, "data": { "id": 42, "status": "OVERDUE", "daysLate": 31 } }
    }
  ],
  "steps": [
    { "type": "waitForKey", "key": "orders.details" },
    { "type": "click", "locator": { "kind": "testId", "value": "order-details-42" } },
    { "type": "waitForKey", "key": "orders.status.overdue" }
  ],
  "rationale": "Opening row 42 loads its detail. OVERDUE and 31 days satisfy the overdue badge condition."
}
```

### Rule matching

- A leading `/` matches the path. `*` stays in one segment and `**` may cross slashes. Require specific query fields with `/api/orders?page=2` or `"query":{"page":"2"}`. Extra fields and a different order are fine. Without query conditions, path rules ignore the query.
- Other patterns match the full URL including scheme, host and query. `*` stops at `?` and `**` crosses it.
- For shared read endpoints use `requestBody` to match outgoing fields and `body` to return the response. For example, `"requestBody":{"operationName":"OrderDetail","variables":{"id":42}}` permits extra fields. JSON matching is recursive and type-sensitive. Arrays require equal length and order. URL-encoded forms accept string field values.
- Rules are required by default. Use `optional: true` only for ancillary calls that may be cached or skipped. Keep every request proving the target state required.
- Specify `method` to avoid intercepting other verbs. The first matching rule wins. `once: true` consumes it on first use. Use it only for a verified sequence of reads. `status` defaults to 200. JSON responses can also set `headers` and `delayMs` (up to 10000).

### Loading indicators

For a Key shown only while a request is in flight, use one required delayed rule at a time (`delayMs` 1–10000). Trigger the read and wait for the pending request. Capture the visible loading label before the response arrives. Never capture content hidden under an overlay. All other required responses must already have arrived. Use `waitForMock` to confirm fulfillment after the screenshot. A pending match alone cannot establish success.

```json
{
  "version": 1,
  "targetKey": "orders.loading",
  "route": "/orders",
  "mocks": [
    { "id": "search", "method": "GET", "url": "/api/orders/search",
      "delayMs": 4000, "body": { "data": { "rows": [], "total": 0 } } }
  ],
  "steps": [
    { "type": "click", "locator": { "kind": "testId", "value": "search-orders" } },
    { "type": "waitForMockPending", "id": "search" },
    { "type": "waitForKey", "key": "orders.loading" },
    { "type": "capture" },
    { "type": "waitForMock", "id": "search" }
  ]
}
```

### Local display timers

For an animated dialog or toast, the collector retries a displaced frame up to twice on the same live node, without replaying the user action. If a short-lived view still disappears, inspect what ends it. Use the application's delay control when possible, or a delayed mock for an actual request.

For a purely local display timer confirmed in source, put `{"type":"extendTimer","fromMs":260,"toMs":2500}` immediately before the trigger, followed by `waitForKey` and `capture`. Use the project's actual delay. Only the first matching `window.setTimeout` function callback is delayed. `fromMs` is 50–5000 and `toMs` must be greater and at most 10000. Use once per stage before its first capture, or once per ordinary plan. Keep the trigger on the same document, without navigation, reload or explore. If unmatched at capture the command reports `timer_not_matched`. An unrelated timer with the same delay may match. Use only in isolated test data for display logic. Keep it away from authentication, timeouts and writes. Verify the visible Key and state.

### Verify the scenario

When available, `targetState` counts mounted, visible and in-viewport Markers for a failed `waitForKey` or the primary Key. It is a diagnostic snapshot and may change after the failure. For a failed plan check the [recovery table](deep-recovery.md#execute-diagnose-repair-and-verify). `failedStep.index` counts from 1 across the whole plan, including headers. Zero indicates initial navigation. `stageStep` counts actions from 1 after the current header. A failed transition points at the next header and reports the stage still awaiting validation. `visibleKeys` and `locatorState` are best-effort hints, never evidence.

- Check every ID and count in `evidence.mockHits` or `run`'s `interactions[].mockHits`. For this example expect both `orders` and `detail` to have positive counts. Then verify the real, visible target Marker, highlighted screenshot, intended business state and Simplified Chinese text.
- For a failed step inspect `error.details` on `agent execute` or `data.interactions[].details` on `run`. Check `failedStep.type` and its one-based `index` (0 for initial opening). Compare `mockHits` with `requests`, a bounded list of recent fetch/XHR methods, redacted paths and rule hints. A `matched` ID indicates rule selection. Check the count for actual response fulfillment.
- If a required rule is missing, use `misses[].reason` to correct method, query, request body or single-use restrictions. Check path and first-match ordering too. If the detail request never fired, check the returned list IDs, row predicate, cache and opener. Trigger the read before waiting for it.
- If rules hit but `key_not_found` persists, recheck unwrapping, field types, enum values, linked IDs, filters and visibility. For `locale_mismatch`, correct the session language using the [CLI protocol](cli-protocol.md#session-language-settings). Follow the Agent retry budget. Never claim a capture from counts alone.
- Keep working through every missing screenshot. Split large fixture sets or incompatible states into plans, reuse verified setup steps and capture each intermediate state. When Agent attempts run out, use [manual capture with a revised plan](cli-protocol.md#assisted-manual-queue). For a genuinely blocked Key, record the rendering condition, attempts, observed failure and missing prerequisite, then continue with other Keys.

## Planning patterns

- Required validation: navigate, click the source-identified submit control, wait for target key.
- Character validation: fill the source-identified field with a boundary-invalid value supported by its rule, blur or submit, wait for target key.
- Tab/drawer/dialog: navigate, click the semantic opener, wait for target key.
- Dropdown option / custom select: open the source-identified select, then `select` the option by its visible label (or click the option by role/text) and wait for the target key.
- Element Plus message/notification: perform the source-identified command; runtime service binding and document observer locate the Teleport node.
- HTTP error: install the smallest matching mock, perform the request action, wait for the error key.

Prefer a route path that reveals several related pending Keys at each checkpoint. The service captures visible Key Markers at each eligible `capture` step and after the target succeeds, including DOM text rendered through custom components, fragments, slots and Teleport. A TriggerPlan still has exactly one `targetKey`; checkpoints may cover related states on the same route, never unrelated pages.

## High-fan-out table sweep

When the route's source or the route batch shows a paginated table (`.el-pagination`, `el-table` with `page` state), cover every page with one sweep plan instead of authoring one plan per row key:

```json
{
  "version": 1,
  "targetKey": "orders.rows.9.amount",
  "route": "/orders",
  "steps": [
    { "type": "goto", "path": "/orders" },
    { "type": "capture" },
    { "type": "click", "locator": { "kind": "css", "value": ".el-pagination .btn-next" } },
    { "type": "wait", "milliseconds": 300 },
    { "type": "capture" },
    { "type": "click", "locator": { "kind": "css", "value": ".el-pagination .btn-next" } },
    { "type": "wait", "milliseconds": 300 },
    { "type": "capture" },
    { "type": "waitForKey", "key": "orders.rows.9.amount", "timeoutMs": 10000 }
  ],
  "rationale": "Sweep every orders page; each capture checkpoint records the visible row keys on that page."
}
```

Put a `capture` checkpoint on every relevant page once you have ruled out earlier occurrences of the same target in a different state. Prefer the largest safe page sweep within the 160-step budget. A single plan can cover dozens of row Keys.

## Dynamic keys and renamed render targets

Dynamic Key instances are discovered only when the concrete Key Marker appears in a scanned DOM surface. Do not infer a Key from source expressions or matching visible text.
