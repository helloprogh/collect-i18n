import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import z from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";

/**
 * collect-i18n for DeepSeek Harness (server-side cordis plugin).
 *
 * Registers a small tool family that drives the bundled collect-i18n CLI:
 *   collect_i18n_cli     - raw passthrough: node <plugin>/cli/bootstrap.mjs <args...>
 *   collect_i18n_run     - end-to-end collection run (start/reuse + deterministic queue + export)
 *   collect_i18n_status  - session status with authoritative evidence counts
 *   collect_i18n_export  - English translation workbook + offline HTML with screenshots
 *   collect_i18n_import  - translated workbook import (dry-run validation or apply)
 *
 * The plugin is self-contained: cli/bin.js is the fully bundled engine,
 * cli/runtime/* are its runtime modules, cli/bootstrap.mjs is the skill CLI
 * entry. cli/driver carries the offline Playwright runtime.
 * @module @collect-i18n/dsh-plugin
 */
const name = "collect-i18n";
const inject = ["tools", "systemPrompt"];

/** Runtime configuration for the collect-i18n plugin. */
const Config = z.object({
  /** Absolute path to a bootstrap entry; empty string = bundled engine of this package. */
  cliPath: z.string().default(""),
  /** Order for the usage prompt section in the global system prompt. */
  promptSectionOrder: z.number().default(113),
});

/** Plugin root: the directory that contains package.json. */
const pluginRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every CLI invocation must carry these flags (CLI truth-layer protocol). */
const MANDATORY_FLAGS = ["--json", "--non-interactive"];
const LANGUAGE_GUIDANCE = [
  "Before a new session, use collect_i18n_cli to run doctor. Read data.localePreflight (localeCookie name, project-relative localeCookieSources.read/write paths, localeStorage names and areas). browserLocale alone cannot confirm the UI language.",
  "Trace createI18n and the language switcher's actual cookie or storage writes. Resolve imported constants and serialization, then verify how startup and login read them and which preference wins. Preserve the stored string for Simplified Chinese, even when it differs from the catalog code.",
  "If settings match, omit localeFile. For a verified override, write a temporary strict JSON file outside the project with top-level localeCookie {name,value}, localeStorage [{area,name,value}] (localStorage or sessionStorage), or both. Include all required language keys and only short non-sensitive values. Never guess, copy full cookies, include tokens, inject scripts or edit the app.",
  "Validate the file with doctor --locale-file <absolute-json>, check the names and areas, then pass the same path as collect_i18n_run.localeFile or to start --locale-file. Resume via collect_i18n_cli start --session <id> with saved settings. To correct your stopped session, add --locale-file with the validated replacement. Never replace live settings, start a duplicate or stop another service.",
  "The collector checks locale and text before and after capture. Inspect real screenshots for fallback text. Check status.localeMismatchCount even when status.lastFailure is unrelated. Inspect interactions for locale_mismatch. Use a verified UI switcher TriggerPlan if needed or report a source-backed correction for the next session.",
].join(" ");
const MOCK_GUIDANCE = [
  "Make every effort to capture and verify every requested Key. Never stop because of large mock datasets, deep interactions, high coverage, a failed plan, queue_empty or needs_manual. Reuse working paths and fixtures, split incompatible states and capture related Keys at intermediate steps.",
  "For data-dependent Keys use agent next. Treat routeBatch.sourceFiles and tasks[].locations as search hints. Trace the Key or dynamic prefix through render conditions, computed fields, enums, client transforms, types and fixtures.",
  "Use real controls for input. For remote state build minimal synthetic TriggerPlan v1 mocks with unique IDs, exact methods, URLs and raw response envelopes. Match IDs, totals and field types across requests. Combine compatible rows and separate empty, populated and error states. Never inject copy, modify the app, forge access or cause real writes. Use an isolated test backend. Unmatched requests can reach the network.",
  "Follow references/deep-recovery.md for every incomplete session. Group the whole manifest by prerequisite. Choose a missing final target. Preflight with capture --session <id> --dry-run --plan-file - and resubmit without --dry-run. Compare batch.newCaptures to remainingKeys and rebuild the next batch, including manual tasks.",
  "Trace the request source. Use ordinary HTTP rules for XHR and fetch. For a function-valued Axios adapter, use transport=axios with method and the resolved URL on each matching rule. For local validation, inspect change, clear and blur events in the actual component.",
  "Use stage steps for long workflows and changing data. Put local mocks in each stage before its actions. Only the final stage can freeze the primary. Checkpoint siblings as you go. Staged plans block unmatched HTTP writes intercepted on the collector page and discard the page afterward. Reuse verified setup in the next plan. Diagnose stageId, completedStages, missingMockIds, visibleKeys, locatorState and additionalKeys after failure.",
  "Use query or requestBody to distinguish reads on the same endpoint. Reserve optional:true for auxiliary requests. Set route or lead with goto. Open the known branch and wait for prerequisites with waitForMock and waitForLocator. Use explore for nested layers or precise drag, wheel and hoverAt gestures on safe canvas backgrounds. Only DOM labels can supply Markers. End with waitForKey for persistent targets.",
  "Use waitForKey → capture before dismissing a toast or dialog, leaving hover or focus, or changing pages. The first successful target screenshot in the final stage persists. Avoid earlier captures of that Key in a different state. Use focus and blur for field hints.",
  "For hints hidden on release, use mouseDown → mouseMove → waitForKey → capture → mouseUp in one plan. Move to a locator or by relative deltaX/deltaY. Pair keyDown and keyUp around hover or drag when needed. Release the mouse first. Use isolated resettable data because release can commit the drop.",
  "For clipboard interactions, use setClipboard with synthetic text and optional HTML, or copy a selection and waitForClipboard. Use paste for a native paste event. Keep these steps in one plan, then waitForKey and capture the prompt. Never use secrets.",
  "For loading indicators trigger a required mock with delayMs (1–10000), then waitForMockPending → waitForKey → capture → waitForMock. Capture only visible content and verify the request was fulfilled.",
  "Only for a confirmed local UI timer in an isolated test fixture, put extendTimer (fromMs, toMs) before a same-page interaction and capture. Prefer the built-in delay control or delayMs on a real request mock.",
  "Use collect_i18n_cli for agent submit --plan-file then agent execute. Verify each required evidence.mockHits count, the exact visible Marker and the Chinese screenshot. On failure inspect failedStep, requests and mockHits in error.details or run interactions[].details. Correct the earliest unmet condition before the bounded retry.",
  "When agent next returns done, check remainingKeys and exported HTML for missing screenshots. Respect user deadlines. After Agent attempts or the default tool budget expire, continue in the same session with revised manual capture --plan-file scenarios. Re-export and verify every screenshot. For each genuinely blocked Key, report its render condition, attempts, observed failure and missing prerequisite. Continue all other Keys.",
].join(" ");

/**
 * Spawn the bundled CLI synchronously and capture stdout/stderr in full.
 * The CLI is the truth layer: callers must check both the exit code and the
 * ok field of the JSON envelope printed on stdout, never guess from text.
 * @param {string} cliPath - absolute path to cli/bootstrap.mjs
 * @param {string[]} args - CLI arguments (project flags, command, options)
 * @param {object} [options]
 * @param {string} [options.cwd] - working directory for the child process
 * @param {number} [options.timeoutMs] - kill the child after this many ms
 * @returns {Promise<{ok: boolean, exitCode: number, stdout: string, stderr: string, command: string}>}
 */
async function runCli(cliPath, args, options = {}) {
  const command = [cliPath, ...args].join(" ");
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: options.cwd ?? process.cwd(),
    input: options.stdin,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 15 * 60 * 1000,
    windowsHide: true,
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  const exitCode = result.error ? -1 : (result.status ?? -1);
  let ok = false;
  if (exitCode === 0) {
    // The CLI contract: project commands print one JSON envelope (ok must be
    // true inside it); simple commands like --version print plain text and
    // a zero exit is success.
    let envelope = null;
    try {
      envelope = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? "");
    } catch {
      envelope = null;
    }
    ok = envelope === null ? true : envelope.ok === true;
  }
  return { ok, exitCode, stdout, stderr, command };
}

/** Render a CLI result for the model: stdout, marked stderr, then exit marker. */
function renderResult(value) {
  let text = "";
  if (value.stdout) text += value.stdout.replace(/\s+$/, "") + "\n";
  if (value.stderr) text += "\n[stderr]\n" + value.stderr.replace(/\s+$/, "") + "\n";
  if (value.exitCode !== 0) text += "[exit code: " + value.exitCode + "]" + (value.ok ? "" : " (ok=false)");
  if (!value.stdout && !value.stderr) text = "(no output)" + (value.exitCode !== 0 ? "\n[exit code: " + value.exitCode + "]" : "");
  return text;
}

/** Shared output schema for all collect_i18n_* tools. */
const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean", required: true },
    exitCode: { type: "number", required: true },
    stdout: { type: "string", required: true },
    stderr: { type: "string", required: true },
    command: { type: "string", required: true },
  },
  additionalProperties: false,
};

function registerCollectI18nTools(ctx, config) {
  const cliPath = config.cliPath || join(pluginRoot, "cli", "bootstrap.mjs");
  const run = (args, cwd, timeoutMs, stdin) => runCli(cliPath, args, { cwd, timeoutMs, stdin });

  ctx.tools.register(defineTool({
    name: "collect_i18n_cli",
    description: "Run the bundled collect-i18n CLI with raw arguments (passthrough to `node <plugin>/cli/bootstrap.mjs <args>`). Use for any command (doctor, init, scan, start, stop, capture, artifacts, finalize, agent next/submit/execute, manual open, ...) when the dedicated collect_i18n_run/status/export/import tools do not fit. The CLI is the truth layer: it prints one JSON envelope on stdout (ok true/false, data), and you must check both the process exit code and the ok field. Every project-scoped command needs --project <absolute-path> plus --json and --non-interactive (added automatically unless you pass --no-mandatory-json). Pass each argument as its own array element.",
    parameters: {
      args: {
        type: "array",
        required: true,
        description: "Raw CLI arguments, one element per token, e.g. {\"args\":[\"status\",\"--session\",\"s_123\"]}. --json and --non-interactive are prepended automatically; pass \"--no-mandatory-json\" as the first element to suppress them.",
      },
      cwd: {
        type: "string",

        description: "Working directory for the CLI subprocess (defaults to the session working directory).",
      },
      stdin: {
        type: "string",
        description: "One JSON document passed over stdin to --plan-file - or --locale-file -. Only use non-sensitive test data.",
      },
      timeoutMs: {
        type: "number",

        description: "Kill the CLI after this many milliseconds (default 900000). Long runs should rely on the CLI's own --deadline-minutes instead.",
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const raw = Array.isArray(args.args) ? args.args : [];
      const withJson = raw[0] === "--no-mandatory-json" ? raw.slice(1) : [...MANDATORY_FLAGS, ...raw];
      const cwd = args.cwd || exec?.agent?.session?.header?.cwd || process.cwd();
      return run(withJson, cwd, args.timeoutMs, args.stdin);
    },
  }));

  ctx.tools.register(defineTool({
    name: "collect_i18n_run",
    description: "Collect Vue translation screenshots and export a text-only Excel workbook and offline HTML with screenshots. " + LANGUAGE_GUIDANCE +
      " This initializes or refreshes the project index, starts or reuses the collector, then waits for deterministic capture. The tool timeout is deadlineMinutes plus one minute (default 121 minutes). Read workbook.outputPath, workbook.htmlPath and workbook.htmlImageCount. Use collect_i18n_status and collect_i18n_cli (agent next/submit/execute) for unresolved keys, then finalize and collect_i18n_export. " + MOCK_GUIDANCE,
    parameters: {
      project: {
        type: "string",
        required: true,
        description: "Absolute path of the target Vue project root.",
      },
      localeFile: {
        type: "string",
        description: "Absolute path to the temporary language preferences JSON validated with doctor --locale-file. Omit for matching defaults or when resuming.",
      },
      output: {
        type: "string",

        description: "Absolute .xlsx path. Defaults to the session exports directory. HTML uses the same name with the .html extension.",
      },
      deadlineMinutes: {
        type: "number",

        description: "Deterministic capture budget in minutes (CLI default 120; minimum 1). The tool's subprocess timeout is deadlineMinutes * 60s + 60s buffer, so the call never cuts the workflow deadline short.",
      },
      keys: {
        type: "array",
        description: "Optional exact Key Paths for a subset. Keep the same selection on preview and apply.",
      },
      session: {
        type: "string",

        description: "Resume/continue an existing session id; omit to create or reuse the latest session.",
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const deadlineMinutes = Math.max(1, Number(args.deadlineMinutes) || 120);
      const explicit = args.deadlineMinutes != null;
      const flags = ["run", "--project", args.project, ...(args.localeFile ? ["--locale-file", args.localeFile] : []), ...(args.output ? ["--output", args.output] : []), ...(explicit ? ["--deadline-minutes", String(deadlineMinutes)] : []), ...(args.session ? ["--session", args.session] : [])];
      if (args.keys?.length) flags.push("--key", ...args.keys);
      const cwd = exec?.agent?.session?.header?.cwd || process.cwd();
      const timeoutMs = deadlineMinutes * 60 * 1000 + 60 * 1000;
      return run([...MANDATORY_FLAGS, ...flags], cwd, timeoutMs);
    },
  }));

  ctx.tools.register(defineTool({
    name: "collect_i18n_status",
    description: "Authoritative session status for a project: task counts (total/pending/running/captured/needs_agent/needs_manual/failed/skipped), capturedKeyCount, evidenceCount, localeMismatchCount, coveragePercent, manualPercent, exportReady and the automatic phase feed. Prefer this over guessing from logs. Omit session to read the latest session.",
    parameters: {
      project: {
        type: "string",
        required: true,
        description: "Absolute path of the target Vue project root.",
      },
      session: {
        type: "string",

        description: "Session id; omitted = latest session.",
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const flags = ["status", "--project", args.project, ...(args.session ? ["--session", args.session] : [])];
      const cwd = exec?.agent?.session?.header?.cwd || process.cwd();
      return run([...MANDATORY_FLAGS, ...flags], cwd);
    },
  }));

  ctx.tools.register(defineTool({
    name: "collect_i18n_export",
    description: "Export one row per Key to Excel (中文/英文/Key Path) for translation and offline HTML (中文/英文/截图/Key Path) for viewing and copying screenshots. Both start the English column with the Chinese source. Report outputPath, htmlPath, rowCount and htmlImageCount. Excel contains no images, so imageCount is always zero.",
    parameters: {
      project: {
        type: "string",
        required: true,
        description: "Absolute path of the target Vue project root.",
      },
      output: {
        type: "string",
        description: "Absolute .xlsx path. Defaults to the session exports directory with a matching .html file.",
      },
      keys: {
        type: "array",
        description: "Optional exact Key Paths for a subset. Keep the same selection on preview and apply.",
      },
      session: {
        type: "string",
        required: true,
        description: "Session id returned by run or start.",
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const flags = ["export", "--project", args.project, "--session", args.session];
      if (args.output) flags.push("--output", args.output);
      if (args.keys?.length) flags.push("--key", ...args.keys);
      const cwd = exec?.agent?.session?.header?.cwd || process.cwd();
      return run([...MANDATORY_FLAGS, ...flags], cwd);
    },
  }));

  ctx.tools.register(defineTool({
    name: "collect_i18n_import",
    description: "Preflight a returned Excel workbook against current Chinese JSON. No init, browser or prior session is required. Summary includes actual changes, sampleChanges, reportPath and previewId. Only apply when authorized and canApply, using the same file, keys, localeRoot, optional session and previewId. Backups are kept with the report.",
    parameters: {
      project: {
        type: "string",
        required: true,
        description: "Absolute path of the target Vue project root.",
      },
      file: {
        type: "string",
        required: true,
        description: "Absolute .xlsx path of the translated workbook.",
      },
      keys: {
        type: "array",
        description: "Optional exact Key Paths for a subset. Keep the same selection on preview and apply.",
      },
      session: {
        type: "string",

        description: "Optional session for an extra snapshot and scope check. Omit to import from the current worktree alone.",
      },
      localeRoot: {
        type: "string",
        description: "Optional project-relative language package directory to disambiguate modules.",
      },
      previewId: {
        type: "string",
        description: "Use the previewId returned by the dry run when applying.",
      },
      apply: {
        type: "boolean",

        description: "Apply the changes to locale files (default false = dry-run validation only).",
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const flags = ["import", "--project", args.project, "--file", args.file, ...(args.session ? ["--session", args.session] : []), args.apply ? "--apply" : "--dry-run"];
      if (args.keys?.length) flags.push("--key", ...args.keys);
      flags.push("--summary");
      if (args.localeRoot) flags.push("--locale-root", args.localeRoot);
      if (args.previewId && args.apply) flags.push("--preview-id", args.previewId);
      const cwd = exec?.agent?.session?.header?.cwd || process.cwd();
      return run([...MANDATORY_FLAGS, ...flags], cwd);
    },
  }));
}

/** Condensed operating rules mirrored from SKILL.md for the global prompt. */
function usageSectionText() {
  return [
    "collect-i18n: use the collect_i18n_* tools to collect Chinese-to-English translation evidence (runtime screenshots) from Vue projects and deliver a three-column Excel workbook (中文/英文/Key Path) for translation and an offline HTML table (中文/英文/截图/Key Path) for screenshots. Check htmlImageCount for embedded images. Excel imageCount is always zero.",
    "The bundled CLI is the truth layer: every tool prints one JSON envelope (ok/data or ok/error) and returns the process exit code; trust only that, never console text.",
    "For a returned workbook go directly to collect_i18n_import. Skip all browser and capture setup. Review reportPath and canApply, then pass the same previewId to an authorized apply. Never use an arbitrary latest session.",
    "Keep plans and results in data.artifacts. Use collect_i18n_cli artifacts --list to locate sessions. Send ordered recovery batches to capture --session <id> --plan-file - with stdin. It skips captured siblings and continues after a failed plan. Export once when the batch is done.",
    "Before delivery run artifacts --session <id> --verify --summary. Restore missing PNGs by hash with artifacts --session <id> --restore-from <previous-html>. Check data.verification.ok, verified and problems for original files. Check the remaining Keys, HTML image count and Chinese content separately.",
    LANGUAGE_GUIDANCE,
    MOCK_GUIDANCE,
    "Playwright always captures headlessly, even with legacy browser.headless=false. Loading the config leaves it unchanged. --foreground only controls the service process. manual open listens only on the collector page. Never ask users to trigger a capture in a desktop window. Use manual capture with ordered --hover and --click steps or a single --plan-file for interactions.",
    "Rules: (1) always pass --project <absolute-project-root>; the plugin does it for the dedicated tools. (2) Only an authorized import may write English locale data. Never edit app code. (3) A Key is complete only after a valid Key Marker is found in visible DOM and its screenshot is saved; no source occurrences, evidence grades or canary probes are used. Unresolved Keys stay in the agent/manual queue; execute bounded TriggerPlan v1 plans (160 steps max, use stdin or artifacts.plansDir). (4) Do not operate the project browser while the CLI is running a session; single session per project. (5) studioUrl/appUrl returned by run/start are session secrets - do not share or leak them. (6) finalize is only valid after pending and running counts reach zero; then export and let the user review.",
  ].join("\n");
}

function apply(ctx, config = {}) {
  const resolved = { cliPath: "", promptSectionOrder: 113, ...config };
  registerCollectI18nTools(ctx, resolved);
  ctx.systemPrompt.section({
    name: "collect-i18n:usage",
    order: resolved.promptSectionOrder,
    text: usageSectionText(),
  });
}

export { Config, apply, inject, name };
