# Recover missing screenshots

Use this procedure after the first pass, after every partial batch and when resuming a stopped session. Run the commands yourself with the same project and session. The CLI executes explicit plans. The Agent infers conditions, constructs fixtures, verifies the results and chooses the next plans.

## Work from the whole session

1. Run `artifacts --session <id> --summary`. Open `artifacts.manifest` and group **all** `remainingKeys` by route, parent component, prerequisite and compatible data. Include older manual and failed items. Check skipped Keys against the requested scope separately. Neither a route sample nor `batch.unresolvedKeys` lists every gap.
2. For each group trace one hard target **backwards** from the translation call to the route. Inspect parent conditions, event handlers, store updates, computed filters, disabled controls, API adapters and cache invalidation. Use the source locations from `agent next` as starting points. Verify dynamic suffixes against actual enum values. Find a second entry path if the obvious control is inaccessible.
3. For each step record the required state, action, observable proof and Keys that disappear on the next transition. Reuse the same verified setup for related branches. Choose a still-missing Key in the deepest state as `targetKey`. A plan whose target was already captured will be skipped, even if other Keys in its branch are missing.
4. Start with high-yield views, menus, tabs and pagination. Follow with separate plans for mutually exclusive data states and nested workflows. Finish with timing-sensitive, conditional, gesture and error branches. Reclassify every remaining Key after each round. If a branch is blocked, work through independent groups and return to it with new evidence.

## Build one coherent journey

For example, a delivery review screen might require all of these conditions.

| Stage | Necessary state | Establish it | Prove it before continuing |
| --- | --- | --- | --- |
| pick | A late express order exceeds the policy threshold | Serve the policy and an eligible list row on mount | Both reads completed and the overdue Marker is visible |
| qualify | That same order is a draft with required checks | Open its exact row, return its details, fill each check | Each previous field disappears and the ready Marker appears |
| submit | Approval sent with the current revision and all answers | Match the test write, then return the next revision on the same detail URL | Both requests completed, busy indicator gone, final Marker visible |

Follow the real client contract. Preserve field types, envelopes, business codes, pagination, time zones, linked IDs, revisions and totals. Use a minimal synthetic dataset with one qualifying record. Add variants only when needed. An empty list, a failed read and an eligible row usually need separate runs. For polling, put specific `once` responses before the steady-state response and wait for the expected counts. Use `query` or nested `requestBody` predicates for operations sharing a URL.

Find where the data comes from **before** building mocks. Default HTTP rules see browser traffic. For a function-valued Axios adapter that resolves in memory, use [an adapter rule](trigger-plan.md#axios-adapters). For local state or cached data use the actual UI, a documented test selector, or the control that invalidates the cache. Inspect the implementation of third-party controls when necessary. A library can render the input inside a different element, and a required-field message may need a real transition. Try a valid test value, clear it and press Enter or blur, then wait for the error Marker. Verify whether the component emits validation on change or only after a model update.

For delayed local interactions, check whether the UI reads a flag at start, at completion, or both. For a flag captured when a request starts but read again in the error handler, reproduce the two values on the correct sides of the request using the UI. Keep time-sensitive actions together without an intervening screenshot. Use [transient capture techniques](trigger-plan.md#loading-indicators) when applicable.

Keep a single in-memory journey in **one** plan. A new invocation can lose the current dialog, form and page. Split only at a reproducible entry such as a route that reconstructs the same fixture. Generate repeated steps from the fixture array with the host's built-in JSON tools if useful. Submit only expanded JSON, never page code. Use `locator.within` for repeated row controls. Prefer explicit waits for a changed control, response or Marker over fixed sleeps. Limit `explore` to safe branches with unknown controls.

## Example staged plan

This isolated fixture uses one required check. For a longer wizard, repeat the four field steps per item with the actual field ID and value, and keep the submitted array consistent. Adapt every condition from the project. Do not paste this example into a different app unchanged.

```json
{
  "version": 1,
  "targetKey": "flow.review",
  "route": "/",
  "mocks": [{ "id": "policy", "url": "/api/policy.json", "once": true, "body": { "threshold": 30 } }],
  "steps": [
    { "type": "stage", "id": "pick", "mocks": [
      { "id": "list", "url": "/api/orders.json", "once": true,
        "body": { "items": [{ "id": 42, "days": 45, "kind": "EXPRESS" }] } }
    ] },
    { "type": "waitForMock", "id": "list" },
    { "type": "waitForMock", "id": "policy" },
    { "type": "waitForKey", "key": "flow.overdue" },
    { "type": "capture" },
    { "type": "stage", "id": "qualify", "mocks": [
      { "id": "draft", "url": "/api/orders/42", "method": "GET", "query": { "view": "full" },
        "body": { "data": { "id": 42, "revision": 7, "state": "DRAFT", "checks": ["item-1"] } } }
    ] },
    { "type": "click", "locator": { "kind": "testId", "value": "open" } },
    { "type": "waitForMock", "id": "draft" },
    { "type": "waitForLocator", "locator": { "kind": "testId", "value": "field-0" } },
    { "type": "fill", "locator": { "kind": "testId", "value": "field-0" }, "value": "item-1" },
    { "type": "click", "locator": { "kind": "testId", "value": "next" } },
    { "type": "waitForLocator", "locator": { "kind": "testId", "value": "field-0" }, "state": "detached" },
    { "type": "waitForKey", "key": "flow.ready" },
    { "type": "stage", "id": "submit", "mocks": [
      { "id": "submit", "url": "/api/orders/42/submit", "method": "POST", "once": true,
        "requestBody": { "revision": 7, "checks": ["item-1"] }, "body": { "ok": true } },
      { "id": "refreshed", "url": "/api/orders/42", "method": "GET", "query": { "view": "full" },
        "body": { "data": { "id": 42, "revision": 8, "state": "REVIEW" } } }
    ] },
    { "type": "click", "locator": { "kind": "testId", "value": "submit" } },
    { "type": "waitForMock", "id": "submit" },
    { "type": "waitForMock", "id": "refreshed" },
    { "type": "waitForLocator", "locator": { "kind": "testId", "value": "saving" }, "state": "hidden" },
    { "type": "waitForKey", "key": "flow.review" },
    { "type": "capture" }
  ]
}
```

Use isolated test data. Verify that writes are safely simulated before triggering them. [Stage rules and limits](trigger-plan.md#staged-plans) cover interception, checkpoints and teardown. Never forge access, fabricate a Marker, change the app or invoke real mutations for coverage.

## Execute, diagnose, repair and verify

- Preflight long or generated batches with `capture --session <id> --dry-run --plan-file -`. Check the target, stage order, required Mock IDs, `usesAxios`, capture indices and budgets. Send the same JSON again without `--dry-run`. Archive only sanitized data in the session. Process batches serially.
- Read `batch.reportPath` after execution. Compare `batch.newCaptures` and the full manifest before and after. Keep earlier successful checkpoints, including `additionalKeys` of failed attempts. Reuse the verified prefix when building a corrected full plan. Stage IDs describe progress, they do not restore live browser state.
- Find the **earliest** failed prerequisite and change the evidence-backed cause before retrying. Keep related inputs consistent when one ID or status changes.

| Observation | Next action |
| --- | --- |
| `stageId`, `stageStep` or `failedStep` points to a control | Check `completedStages` and `visibleKeys`. For zero locator matches inspect the parent and route. For several use `within`. For hidden or disabled controls check permissions, selections, validation and loading. |
| `targetState.mounted` is zero | The requested Marker was absent at diagnosis. Check the data branch, dynamic Key, selected item and rendering time. For virtual lists, scroll to mount the row. |
| Mounted but `visible` is zero | Inspect the parent tab, collapsed panel, closing overlay or hidden component template. `attributes` lists names such as `aria-label`, never their values. Find a visible rendering. |
| Visible but `inViewport` is zero | Scroll the correct nested container or canvas before the gesture. Avoid scrolling during a held input or active hover. |
| `missingMockIds` with no corresponding request | Verify the triggering action, cache, mount order and adapter. Arm the rule in the stage containing the triggering action. If the source resolves in a function-valued Axios adapter, check `transport` and the final URL after `baseURL`. |
| Request has `misses` or `unmocked_write` | Compare method, path, query, body, order and `once` against source. Correct the narrow rule in the right stage. Never send the operation to the real backend as a fallback. |
| All required responses matched, target absent | Compare `visibleKeys` with the intended branch. A caught timeout can become an ordinary error. Recheck exception handling, the response envelope, derived enum, selected ID, filters, active tab, virtual scrolling and timing. Verify the actual visible state and choose another reachable route if needed. |
| `target_changed` during a series of notifications | The previous notification may have closed and displaced this one. Isolate the missing trigger in a fresh staged plan. Prefer a stable, visible result over replaying an operation. Never repeat a real submission. |
| Temporary state or deadline lost | Capture during the event, before release, dismissal or navigation. Reduce unrelated checkpoints, or use a bounded longer plan. Preserve all dependent steps. |

For safe, repeatable branches you can queue a narrower alternate plan for the same missing Key after the first plan. The CLI checks live task status before dispatch, skips captured targets and reports `batch.recoveredKeys` when a later attempt resolves an earlier failure. Use a separate missing target for any sibling that the original plan might skip.

After a zero-gain batch, change the route, fixture, selector, timing or prerequisite using the observations above. Avoid identical retries. Continue through `needs_manual` and an empty Agent queue using `capture` in the same session. Respect user stop requests and hard deadlines. Export after each recovery batch, verify the PNGs with `artifacts --session <id> --verify --summary` and inspect the Chinese UI, intended state and highlighted Key. Check missing rows independently. Report genuine blockers by Key with the attempted path, data conditions, observed failure and missing prerequisite. Never declare success from queue exhaustion, a high percentage or a fixed count.
