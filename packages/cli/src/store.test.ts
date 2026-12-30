import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProjectAnalysis } from "@collect-i18n/analyzer";
import { parseTriggerPlan, type CollectedEvidence } from "@collect-i18n/runner";
import { archivePlan, exportSessionFiles, refreshArtifacts, verifyArtifacts } from "./artifacts.js";
import { sessionArtifacts } from "./state-root.js";
import { EvidenceSchema, SessionCountsSchema, SessionSummarySchema } from "@collect-i18n/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentActionScore, agentTaskPriority, preferredAgentRoute, representativeRouteTasks, StateStore, type StoredTask } from "./store.js";

const temporaryRoots: string[] = [];

// Volatile state lives in an external root; tests redirect it to a temp dir
// so the suite never writes to the real user home.
beforeEach(() => {
  const base = join(tmpdir(), `collect-i18n-state-${randomUUID()}`);
  temporaryRoots.push(base);
  process.env.COLLECT_I18N_STATE_DIR = base;
});

afterEach(() => {
  delete process.env.COLLECT_I18N_STATE_DIR;
});

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function root(): string {
  const value = join(tmpdir(), `collect-i18n-store-${randomUUID()}`);
  temporaryRoots.push(value);
  return value;
}

function analysis(chinese = "保存", duplicate = false): ProjectAnalysis {
  const key = {
    id: "locale_save",
    keyPath: "form.save",
    namespace: "form",
    relativeFile: "form.json",
    jsonPath: ["save"],
    sourceText: chinese,
    sourceLocale: "zh-cn" as const,
    targetLocale: "en-us" as const,
  };
  return {
    catalog: { keys: duplicate ? [key, { ...key, id: "duplicate" }] : [key], files: [], diagnostics: [] },
    source: {
      routeHints: [],
      actionHints: [],
      diagnostics: [],
      scannedFiles: [],
    },
    unusedKeys: [],
    unknownKeys: [],
  };
}

function createAgentSession(store: StateStore, projectId: string, baseUrl: string): string {
  const id = store.createSession(projectId, baseUrl);
  for (const task of store.listAllTasks(id)) store.markTask(task.id, "needs_agent");
  return id;
}

function database(store: StateStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

function analysisForKeys(keyPaths: string[]): ProjectAnalysis {
  const seed = analysis();
  const keys = keyPaths.map((keyPath, index) => ({
    ...seed.catalog.keys[0]!,
    id: `locale_${index}`,
    keyPath,
    namespace: keyPath.split(".")[0] ?? "fixture",
    relativeFile: `${keyPath.split(".")[0] ?? "fixture"}.json`,
    jsonPath: keyPath.split("."),
    sourceText: `text-${index}`,
  }));
  return { ...seed, catalog: { ...seed.catalog, keys }, unusedKeys: [] };
}

function evidence(source: CollectedEvidence["source"] = "deterministic"): CollectedEvidence {
  return {
    key: "form.save",
    text: "保存",
    route: "http://127.0.0.1:5173/form",
    rect: { x: 1, y: 2, width: 30, height: 20 },
    screenshotPath: "D:/evidence/form.save.png",
    screenshotSha256: "0".repeat(64),
    capturedAt: new Date().toISOString(),
    source,
  };
}

describe("StateStore transactions", () => {
  it("verifies original bytes and identifies missing, corrupted, replaced or out-of-scope evidence", async () => {
    const project = root();
    const store = await StateStore.open(project);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+DvVQAAAAAElFTkSuQmCC", "base64");
    try {
      const keys = ["ok", "gone", "corrupt", "changed", "outside"];
      const id = store.syncProject(project, {}, analysisForKeys(keys));
      const session = store.createSession(id, "http://localhost");
      const paths = sessionArtifacts(dirname(store.databasePath), session);
      await mkdir(paths.evidenceDir, { recursive: true });
      for (const key of keys) {
        const file = join(key === "outside" ? paths.root : paths.evidenceDir, key + ".png");
        if (key !== "gone") await writeFile(file, key === "corrupt" ? "not PNG" : png);
        const screenshotSha256 = key === "changed" ? "f".repeat(64) : createHash("sha256").update(png).digest("hex");
        store.addEvidence(store.taskByKey(session, key)!.id, { ...evidence(), key, screenshotPath: file, screenshotSha256 });
      }
      const result = await verifyArtifacts(store, session);
      expect(result).toMatchObject({ checked: 5, verified: 1, ok: false,
        problems: [
          { keyPath: "changed", reason: "hash_mismatch" },
          { keyPath: "corrupt", reason: "invalid_png" },
          { keyPath: "gone", reason: "missing" },
          { keyPath: "outside", reason: "invalid_path" },
        ],
      });
      expect(JSON.parse(await readFile(paths.verificationPath, "utf8"))).toEqual({ sessionId: session, ...result });
      expect(store.status(session)).toMatchObject({ counts: { captured: 5 } });
    } finally { store.close(); }
  });

  it("preserves an earlier HTML and restores only absent session PNGs with verified bytes", async () => {
    const project = root();
    const store = await StateStore.open(project);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+DvVQAAAAAElFTkSuQmCC", "base64");
    try {
      const keys = ["a", "b", "c"];
      const id = store.syncProject(project, {}, analysisForKeys(keys));
      const session = store.createSession(id, "http://localhost");
      const paths = sessionArtifacts(dirname(store.databasePath), session);
      await mkdir(paths.evidenceDir, { recursive: true });
      const file = (key: string) => join(paths.evidenceDir, key + ".png");
      for (const key of keys) {
        await writeFile(file(key), png);
        store.addEvidence(store.taskByKey(session, key)!.id, { ...evidence(), key, screenshotPath: file(key),
          screenshotSha256: createHash("sha256").update(png).digest("hex") });
      }
      const output = await exportSessionFiles(store, session);
      const original = await readFile(output.htmlPath, "utf8");
      await rm(file("a"));
      await rm(file("b"));
      await expect(exportSessionFiles(store, session)).rejects.toThrow("--restore-from");
      expect(await readFile(output.htmlPath, "utf8")).toBe(original);
      await writeFile(file("c"), "user replacement");
      const other = join(paths.root, "different.html");
      const changed = Buffer.from(png);
      changed[changed.length - 1] = 0;
      await writeFile(other, original.replaceAll(png.toString("base64"), changed.toString("base64")));
      expect(await verifyArtifacts(store, session, other)).toMatchObject({ restored: 0, problemCount: 3 });
      expect(await verifyArtifacts(store, session, output.htmlPath)).toMatchObject({
        ok: false, verified: 2, restored: 2, restoredKeys: ["a", "b"], problems: [{ keyPath: "c", reason: "invalid_png" }],
      });
      expect(await readFile(file("a"))).toEqual(png);
      expect(await readFile(file("b"))).toEqual(png);
      expect(await readFile(file("c"), "utf8")).toBe("user replacement");
      expect(await verifyArtifacts(store, session, output.htmlPath)).toMatchObject({ restored: 0 });
    } finally { store.close(); }
  });

  it("persists preferences for resume and retries only language mismatches after a correction", async () => {
    const project = root();
    const store = await StateStore.open(project);
    try {
      const projectId = store.syncProject(project, {}, analysisForKeys(["form.save", "form.edit"]));
      const settings = { localeCookie: { name: "uiRegion", value: "CN_1" } };
      const replacement = { localeCookie: { name: "uiRegion", value: "CN_2" } };
      const session = store.createSession(projectId, "http://localhost", undefined, undefined, settings);
      expect(() => store.resumeSession(session, replacement)).toThrow(/运行中/);
      expect(JSON.stringify(store.status(session))).not.toContain("CN_1");
      const [first, second] = store.listAllTasks(session);
      store.markTask(first!.id, "needs_agent", "[locale_mismatch] wrong language");
      store.markTask(second!.id, "needs_manual", "missing target");
      expect(store.status(session).localeMismatchCount).toBe(1);
      store.closeSession(session);
      store.resumeSession(session);
      expect(store.sessionLocaleSettings(session)).toEqual(settings);
      store.closeSession(session);
      store.resumeSession(session, replacement);
      expect(store.sessionLocaleSettings(session)).toEqual(replacement);
      expect(store.status(session).localeMismatchCount).toBe(0);
      expect(store.listAllTasks(session)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: first!.id, status: "pending", stage: "deterministic" }),
        expect.objectContaining({ id: second!.id, status: "needs_manual" }),
      ]));
      store.closeSession(session);
      expect(store.sessionLocaleSettings(store.createSession(projectId, "http://localhost"))).toBeUndefined();
    } finally { store.close(); }
  });

  it("protects an edited translation workbook and reuses only unchanged generated pairs", async () => {
    const project = root();
    const store = await StateStore.open(project);
    try {
      const id = store.syncProject(project, {}, analysisForKeys(["form.save"]));
      const session = store.createSession(id, "http://localhost");
      const first = await exportSessionFiles(store, session);
      expect(store.exportHistory(session)[0]?.workbookSha256).toBe(
        createHash("sha256").update(await readFile(first.outputPath)).digest("hex"));
      await writeFile(first.outputPath, "edited by translator");
      const html = await readFile(first.htmlPath);
      const next = await exportSessionFiles(store, session);
      expect(next.outputPath).toBe(first.outputPath.replace(/\.xlsx$/, "-2.xlsx"));
      expect(next.htmlPath).toBe(first.htmlPath.replace(/\.html$/, "-2.html"));
      expect((await exportSessionFiles(store, session)).outputPath).toBe(next.outputPath);
      expect(await readFile(first.outputPath, "utf8")).toBe("edited by translator");
      expect(await readFile(first.htmlPath)).toEqual(html);
      expect(store.exportHistory(session)).toHaveLength(2);
    } finally { store.close(); }
  });

  it("isolates session files, redacts the manifest and indexes explicit and subset exports", async () => {
    const project = root();
    const store = await StateStore.open(project);
    try {
      const id = store.syncProject(project, {}, analysisForKeys(["form.save", "form.cancel"]));
      const first = store.createSession(id, "http://localhost", "http://localhost/?token=private");
      const state = dirname(store.databasePath);
      expect(() => sessionArtifacts(state, "../secret")).toThrow("会话 ID");
      const paths = sessionArtifacts(state, first);
      expect(store.status(first).artifacts).toEqual(paths);
      const plan = parseTriggerPlan({ version: 1, targetKey: "form.save", steps: [
        { type: "setClipboard", text: "sensitive clipboard" }, { type: "waitForKey", key: "form.save" },
      ] });
      const path = archivePlan(store, first, plan);
      expect(archivePlan(store, first, plan)).toBe(path);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(plan);
      const whole = await exportSessionFiles(store, first);
      const subset = await exportSessionFiles(store, first, undefined, ["form.save"]);
      expect(subset.outputPath).not.toBe(whole.outputPath);
      expect(whole.rowCount).toBe(2);
      expect(subset.rowCount).toBe(1);
      const explicit = await exportSessionFiles(store, first, join(project, "chosen.xlsx"));
      expect(explicit.outputPath).toBe(join(project, "chosen.xlsx"));
      const summary = refreshArtifacts(store, first);
      expect(summary).toMatchObject({ total: 2, remaining: 2, plans: [path] });
      expect(summary.exports.map(pair => pair.outputPath)).toEqual([explicit.outputPath, subset.outputPath, whole.outputPath]);
      const manifest = await readFile(paths.manifest, "utf8");
      expect(manifest).not.toMatch(/private|sensitive clipboard/);
      expect(JSON.parse(manifest).remainingKeys).toEqual(["form.cancel", "form.save"]);
      if (process.platform !== "win32") expect((await stat(paths.manifest)).mode & 0o077).toBe(0);
      store.closeSession(first);
      const second = store.createSession(id, "http://localhost");
      expect((await exportSessionFiles(store, second)).outputPath).not.toBe(whole.outputPath);
      expect(store.artifactSessions().map(item => item.sessionId)).toEqual([second, first]);
      expect(await readFile(whole.htmlPath, "utf8")).toContain("form.cancel");
    } finally { store.close(); }
  });

  it("isolates selected keys across tasks, session reuse and workbook exports", async () => {
    const project = root();
    const store = await StateStore.open(project);
    try {
      const all = ["form.save", "form.saveAs", "menu.保存"];
      const id = store.syncProject(project, {}, analysisForKeys(all));
      const url = "http://localhost";
      for (const keys of [[], [" "], ["form.save", "unknown"]]) {
        expect(() => store.createSession(id, url, undefined, keys)).toThrow(/Key Path/);
      }
      expect(store.latestSession()).toBeFalsy();
      const session = store.createSession(id, url, undefined, ["menu.保存", "form.save", "form.save"]);
      expect(store.listAllTasks(session).map(task => task.keyPath).sort()).toEqual(["form.save", "menu.保存"]);
      store.assertSessionScope(session, ["form.save", "menu.保存"]);
      expect(() => store.assertSessionScope(session)).toThrow(/范围/);
      expect(() => store.assertSessionScope(session, ["menu.保存", "form.saveAs"])).toThrow(/范围/);
      expect(() => store.localeCatalog(session, project, ["form.save", "form.saveAs"])).toThrow(/form.saveAs/);
      expect(store.localeCatalog(session, project, ["form.save", "form.save"]).map(row => row.keyPath)).toEqual(["form.save"]);
      expect(store.localeCatalog(session, project)).toHaveLength(2);
      store.closeSession(session);
      const full = store.createSession(id, url);
      store.assertSessionScope(full);
      expect(store.localeCatalog(full, project)).toHaveLength(3);
    } finally { store.close(); }
  });


  it("prioritizes retryable and actionable Agent tasks over descriptor-only keys", () => {
    const base: StoredTask = {
      id: "task",
      sessionId: "session",
      keyPath: "dialog.body",
      status: "needs_agent",
      stage: "agent",
      chinese: "Body",
      relativeFile: "dialog.json",
      routeHints: [],
      actionHints: [],
      attempts: 0,
    };
    const actionable = {
      ...base,
      routeHints: [{ path: "/dialog", confidence: 0.99 }],
      actionHints: [{ kind: "click", selector: "[data-testid=dialog-open]" }],
    };

    expect(agentTaskPriority(actionable)).toBeGreaterThan(agentTaskPriority(base));
    expect(agentTaskPriority({ ...base, attempts: 1 })).toBeGreaterThan(
      agentTaskPriority(actionable),
    );
  });

  it("prefers an explicit router route over a component fallback route", () => {
    const task = {
      id: "task",
      sessionId: "session",
      keyPath: "orders.title",
      status: "needs_agent",
      stage: "agent",
      chinese: "Orders",
      relativeFile: "orders.json",
      routeHints: [
        { path: "/components/OrdersView.vue", source: "component_usage", confidence: 0.9 },
        { path: "/orders", source: "router_config", confidence: 0.8 },
      ],
      actionHints: [],
      attempts: 0,
    } satisfies StoredTask;

    expect(preferredAgentRoute(task)).toBe("/orders");
    expect(preferredAgentRoute({ ...task, plan: { route: "/orders/live" } })).toBe("/orders/live");
  });

  it("keeps route planning context small, anchored, and representative", () => {
    const makeTask = (index: number, section: string): StoredTask => ({
      id: `task_${index}`,
      sessionId: "session",
      keyPath: `permissions.${section}.key${index}`,
      status: "needs_agent",
      stage: "agent",
      chinese: `Text ${index}`,
      relativeFile: "permissions.json",
      routeHints: [{ path: "/permissions", source: "router_config", confidence: 0.99 }],
      actionHints: index % 4 === 3 ? [{ kind: "click" }] : [],
      attempts: 0,
    });
    const tasks = Array.from({ length: 40 }, (_, index) =>
      makeTask(index, ["dialog", "members", "tree", "log"][index % 4]!),
    );
    const anchor = tasks[37]!;

    const selected = representativeRouteTasks(tasks, anchor);

    expect(selected).toHaveLength(12);
    expect(selected[0]).toBe(anchor);
    expect(new Set(selected.map((task) => task.keyPath.split(".")[1])).size).toBeGreaterThan(1);
  });

  it("persists the end-to-end workflow deadline on the session", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const deadlineAt = "2030-01-02T03:04:05.000Z";

    store.setDeadline(sessionId, deadlineAt);

    expect(store.session(sessionId)?.deadline_at).toBe(deadlineAt);
    expect(store.status(sessionId).deadline_at).toBe(deadlineAt);
    store.close();
  });

  it("resumes an interrupted session and recovers in-flight tasks by stage", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const deterministicProject = store.syncProject(
      projectRoot,
      {},
      analysis(),
    );
    const deterministicSession = store.createSession(
      deterministicProject,
      "http://127.0.0.1:5173",
    );
    const deterministicTask = store.taskByKey(deterministicSession, "form.save");
    if (!deterministicTask) throw new Error("missing deterministic fixture task");
    store.markTask(deterministicTask.id, "running");
    store.closeSession(deterministicSession, "interrupted");

    store.resumeSession(deterministicSession);
    expect(store.session(deterministicSession)?.status).toBe("running");
    expect(store.task(deterministicTask.id)).toMatchObject({
      status: "pending",
      stage: "deterministic",
      lastError: undefined,
    });
    store.closeSession(deterministicSession);

    const agentProject = store.syncProject(projectRoot, {}, analysis());
    const agentSession = createAgentSession(store, agentProject, "http://127.0.0.1:5173");
    const agentTask = store.taskByKey(agentSession, "form.save");
    if (!agentTask) throw new Error("missing Agent fixture task");
    store.submitPlan(agentTask.id, { version: 1 });
    store.closeSession(agentSession, "interrupted");

    store.resumeSession(agentSession);
    expect(store.task(agentTask.id)).toMatchObject({
      status: "needs_agent",
      stage: "agent",
      attempts: 1,
      lastError: "Agent 执行被中断；重试前请检查已保存的计划",
    });
    expect(store.events(agentSession).find((event) => event.type === "session.resumed")).toMatchObject({
      origin: "system",
      data: { previousStatus: "interrupted", origin: "system" },
    });
    store.close();
  });

  it("does not resume a failed session or displace another active session", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const firstSession = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    store.closeSession(firstSession);
    const activeSession = createAgentSession(store, projectId, "http://127.0.0.1:5173");

    expect(() => store.resumeSession(firstSession)).toThrow(activeSession);
    store.closeSession(activeSession, "failed");
    expect(() => store.resumeSession(activeSession)).toThrow("不能恢复");
    store.close();
  });

  it("rolls back a catalog refresh and protects an active session snapshot", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    expect(() => store.syncProject(projectRoot, {}, analysis("新值"))).toThrow("活动采集会话");
    store.closeSession(sessionId);
    expect(() => store.syncProject(projectRoot, {}, analysis("破坏值", true))).toThrow();
    expect(store.localeCatalog(sessionId, join(projectRoot, "en-us"))[0]?.chinese).toBe("保存");
    store.close();
  });

  it("keeps a closed session catalog stable after the project is rescanned", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const original = analysis("旧文案");
    original.catalog.keys[0]!.targetText = "Old translation";
    const projectId = store.syncProject(projectRoot, {}, original);
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");
    store.closeSession(sessionId);

    const updated = analysis("新文案");
    updated.catalog.keys[0]!.targetText = "New translation";
    updated.catalog.keys[0]!.relativeFile = "renamed.json";
    updated.catalog.keys[0]!.jsonPath = ["renamed"];
    store.syncProject(projectRoot, {}, updated);

    expect(store.task(task.id)).toMatchObject({ chinese: "旧文案", relativeFile: "form.json" });
    expect(store.nextTask(sessionId, ["needs_agent"])).toMatchObject({ chinese: "旧文案", relativeFile: "form.json" });
    expect(store.localeCatalog(sessionId, join(projectRoot, "en-us"))).toEqual([
      expect.objectContaining({
        keyPath: "form.save",
        chinese: "旧文案",
        english: "Old translation",
        relativeFile: "form.json",
        jsonPath: ["save"],
      }),
    ]);

    const newSessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    expect(store.nextTask(newSessionId, ["needs_agent"])).toMatchObject({ chinese: "新文案", relativeFile: "renamed.json" });
    store.close();
  });

  it("backfills session locale snapshots for a legacy database", async () => {
    const projectRoot = root();
    const legacyStore = await StateStore.open(projectRoot);
    const projectId = legacyStore.syncProject(projectRoot, {}, analysis("历史文案"));
    const sessionId = createAgentSession(legacyStore, projectId, "http://127.0.0.1:5173");
    const taskId = legacyStore.taskByKey(sessionId, "form.save")?.id;
    if (!taskId) throw new Error("missing fixture task");
    legacyStore.closeSession(sessionId);
    database(legacyStore).exec("DROP TABLE session_locale_keys");
    legacyStore.close();

    const migratedStore = await StateStore.open(projectRoot);
    expect(migratedStore.task(taskId)).toMatchObject({ chinese: "历史文案", relativeFile: "form.json" });
    expect(migratedStore.localeCatalog(sessionId, join(projectRoot, "en-us"))).toEqual([
      expect.objectContaining({ keyPath: "form.save", chinese: "历史文案" }),
    ]);
    migratedStore.close();
  });

  it("keeps status() output and evidence rows valid against the core protocol schemas", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");
    const evidenceId = store.addEvidence(task.id, evidence("agent"));
    const status = store.status(sessionId);
    const row = store.evidence(evidenceId) as { data_json: string };

    // Drift guard: the store output must keep satisfying the shared protocol
    // contracts. A rename here that the schema does not follow breaks every
    // JSON consumer (Skill, DSH tools, studio) without this test noticing.
    expect(SessionCountsSchema.parse(status.counts)).toBeDefined();
    expect(
      SessionSummarySchema.parse({
        id: status.id,
        project_root: status.project_root,
        status: status.status,
        counts: status.counts,
      }),
    ).toBeDefined();
    expect(EvidenceSchema.parse(JSON.parse(row.data_json))).toBeDefined();
    store.close();
  });

  it("guards markTask against clobbering a state another writer already moved", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");

    // Guarded update applies while the status matches...
    expect(store.markTask(task.id, "running", undefined, ["needs_agent"])).toBe(true);
    expect(store.task(task.id)?.status).toBe("running");
    // Another writer (the deterministic queue) captures the task...
    expect(store.markTask(task.id, "captured")).toBe(true);
    // ...and the CLI auto-drive's guarded demotion must NOT regress it:
    expect(store.markTask(task.id, "needs_agent", "自动驱动未能执行计划", ["running"])).toBe(false);
    expect(store.task(task.id)?.status).toBe("captured");

    // Unguarded calls keep working (backward compatible).
    expect(store.markTask(task.id, "needs_agent", "legacy")).toBe(true);
    expect(store.task(task.id)?.status).toBe("needs_agent");
    store.close();
  });

  it("rolls back the session row when task creation fails", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    database(store).exec("CREATE TRIGGER reject_task BEFORE INSERT ON tasks BEGIN SELECT RAISE(FAIL, 'reject task'); END;");
    expect(() => createAgentSession(store, projectId, "http://127.0.0.1:5173")).toThrow("reject task");
    expect(store.latestSession()).toBeUndefined();
    store.close();
  });

  it("rolls back evidence when the task transition fails", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");
    database(store).exec("CREATE TRIGGER reject_capture BEFORE UPDATE OF status ON tasks WHEN NEW.status='captured' BEGIN SELECT RAISE(FAIL, 'reject capture'); END;");
    expect(() => store.addEvidence(task.id, evidence())).toThrow("reject capture");
    expect(store.listEvidence(sessionId)).toHaveLength(0);
    expect(store.task(task.id)?.status).toBe("needs_agent");
    store.close();
  });

  it("rejects evidence for a different key without changing task state", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");

    expect(() => store.addEvidence(task.id, { ...evidence(), key: "form.other" }))
      .toThrow("does not match task key");
    expect(store.listEvidence(sessionId)).toHaveLength(0);
    expect(store.task(task.id)?.status).toBe("needs_agent");
    expect(store.events(sessionId).some((event) => event.type === "task.captured")).toBe(false);
    store.close();
  });

  it("clears a stale error when manual listening restarts", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");

    store.markTask(task.id, "needs_manual", "previous timeout");
    store.startManual(task.id);

    expect(store.task(task.id)).toMatchObject({
      status: "needs_manual",
      stage: "manual",
      lastError: undefined,
    });
    store.close();
  });

  it("records the execution stage and evidence source on task events", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");

    store.submitPlan(task.id, { version: 1 });
    store.addEvidence(task.id, evidence("agent"));

    expect(store.events(sessionId).find((event) => event.type === "agent.plan_submitted")).toMatchObject({
      origin: "agent",
      data: { taskId: task.id, stage: "agent", origin: "agent" },
    });
    expect(store.events(sessionId).find((event) => event.type === "task.captured")).toMatchObject({
      origin: "agent",
      data: {
        taskId: task.id,
        evidenceId: expect.stringMatching(/^evidence_/),
        stage: "agent",
        source: "agent",
        origin: "agent",
      },
    });
    store.close();
  });

  it("enforces the Agent retry budget and does not reopen manual tasks", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const task = store.nextTask(sessionId, ["needs_agent"]);
    if (!task) throw new Error("missing fixture task");

    store.submitPlan(task.id, { version: 1 });
    store.markTask(task.id, "needs_agent", "first failure");
    store.submitPlan(task.id, { version: 1 });
    store.markTask(task.id, "needs_manual", "second failure");

    expect(() => store.savePlan(task.id, { version: 1 })).toThrow("needs_manual");
    expect(() => store.submitPlan(task.id, { version: 1 })).toThrow("needs_manual");
    expect(store.task(task.id)).toMatchObject({ status: "needs_manual", attempts: 2 });
    store.close();
  });

  it("pages tasks by a stable key cursor and applies status filters", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysisForKeys(["z.last", "a.first", "m.middle"]));
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    store.markTask(store.taskByKey(sessionId, "z.last")!.id, "needs_manual");

    const first = store.taskPage(sessionId, undefined, undefined, 2);
    expect(first.items.map((task) => task.keyPath)).toEqual(["a.first", "m.middle"]);
    expect(first).toMatchObject({ nextAfterKey: "m.middle", hasMore: true });
    expect(store.taskPage(sessionId, undefined, first.nextAfterKey ?? undefined, 2)).toMatchObject({
      items: [expect.objectContaining({ keyPath: "z.last" })],
      nextAfterKey: null,
      hasMore: false,
    });
    expect(store.taskPage(sessionId, ["needs_manual"], undefined, 10).items.map((task) => task.keyPath)).toEqual(["z.last"]);

    const taskIndexes = database(store).prepare("PRAGMA index_list('tasks')").all() as Array<{ name: string }>;
    const eventIndexes = database(store).prepare("PRAGMA index_list('events')").all() as Array<{ name: string }>;
    expect(taskIndexes.map((index) => index.name)).toContain("idx_tasks_session_status_key_path");
    expect(eventIndexes.map((index) => index.name)).toContain("idx_events_session_id");
    store.close();
  });

  it("pages events and maps only safe legacy namespaces to an origin", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysis());
    const sessionId = createAgentSession(store, projectId, "http://127.0.0.1:5173");
    const insert = database(store).prepare("INSERT INTO events(session_id,type,data_json,created_at) VALUES(?,?,?,?)");
    const now = new Date().toISOString();
    insert.run(sessionId, "agent.legacy", "{}", now);
    insert.run(sessionId, "manual.legacy", "{}", now);
    insert.run(sessionId, "session.legacy", "{}", now);
    insert.run(sessionId, "task.captured", JSON.stringify({ stage: "agent", source: "agent" }), now);
    insert.run(sessionId, "other.legacy", JSON.stringify({ origin: "unsafe" }), now);

    const first = store.eventPage(sessionId, 0, 2);
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextAfter).toBe(first.items[1]!.id);
    const remaining = store.eventPage(sessionId, first.nextAfter, 10);
    expect(remaining.hasMore).toBe(false);
    expect(remaining.nextAfter).toBe(remaining.items.at(-1)!.id);

    const origins = new Map([...first.items, ...remaining.items].map((event) => [event.type, event.origin]));
    expect(origins.get("session.created")).toBe("system");
    expect(origins.get("agent.legacy")).toBe("agent");
    expect(origins.get("manual.legacy")).toBe("manual");
    expect(origins.get("session.legacy")).toBe("system");
    expect(origins.get("task.captured")).toBe("unknown");
    expect(origins.get("other.legacy")).toBe("unknown");
    store.close();
  });
});

  it("scores interaction potential from bounded action hints", () => {
    const base: StoredTask = {
      id: "task",
      sessionId: "session",
      keyPath: "dialog.body",
      status: "needs_agent",
      stage: "agent",
      chinese: "Body",
      relativeFile: "dialog.json",
      routeHints: [],
      actionHints: [],
      attempts: 0,
    };
    expect(agentActionScore(base)).toBe(0);
    expect(agentActionScore({ ...base, actionHints: [{ kind: "click" }, { kind: "click" }] })).toBe(4_000);
    expect(agentActionScore({ ...base, actionHints: Array(10).fill({ kind: "click" }) })).toBe(10_000);
  });

  it("tracks consecutive low-yield capture rounds per route", async () => {
    const store = await StateStore.open(root());
    const sessionId = createAgentSession(store, store.syncProject(root(), {}, analysis()), "http://127.0.0.1:5173");
    store.recordRouteCapture(sessionId, "/dashboard", 5);
    expect(store.saturatedRoutes(sessionId)).toEqual([]);
    store.recordRouteCapture(sessionId, "/dashboard", 0);
    expect(store.saturatedRoutes(sessionId)).toEqual([]);
    store.recordRouteCapture(sessionId, "/dashboard", 1);
    expect(store.saturatedRoutes(sessionId)).toContain("/dashboard");
    store.recordRouteCapture(sessionId, "/dashboard", 9);
    expect(store.saturatedRoutes(sessionId)).not.toContain("/dashboard");
    store.close();
  });

describe("StateStore Key-centric migration", () => {
  it("starts every catalog Key pending without occurrence-based skipping", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const projectId = store.syncProject(projectRoot, {}, analysisForKeys(["unused.title", "dynamic.label", "aria.label"]));
    const sessionId = store.createSession(projectId, "http://127.0.0.1:5173");
    expect(store.listAllTasks(sessionId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyPath: "unused.title", status: "pending", stage: "deterministic", routeHints: [], actionHints: [] }),
      expect.objectContaining({ keyPath: "dynamic.label", status: "pending", stage: "deterministic" }),
      expect.objectContaining({ keyPath: "aria.label", status: "pending", stage: "deterministic" }),
    ]));
    expect(store.status(sessionId)).toMatchObject({ counts: { total: 3, pending: 3, skipped: 0 }, exportReady: false });
    expect(() => store.finalizeUnresolved(sessionId)).toThrow("仍在运行");
    expect(store.events(sessionId).some((event) => event.type === "task.skipped")).toBe(false);
    store.close();
  });

  it("finalizes all unresolved Keys to manual without inventing dead/non-visual classifications", async () => {
    const store = await StateStore.open(root());
    const sessionId = createAgentSession(store, store.syncProject(root(), {}, analysisForKeys(["aria.label", "unused.title"])), "http://127.0.0.1:5173");
    expect(store.finalizeUnresolved(sessionId)).toEqual({
      skippedNoSource: [], skippedNonVisual: [], deadKeys: [], needsManual: ["aria.label", "unused.title"],
    });
    expect(store.finalizeUnresolved(sessionId).needsManual).toEqual([]);
    expect(store.status(sessionId)).toMatchObject({ counts: { needs_manual: 2, skipped: 0 }, manualPercent: 100, exportReady: true });
    expect(store.localeCatalog(sessionId, root()).every((key) => key.manualReason === "no_visible_key_marker" && key.deprecated === undefined && key.nonVisual === undefined)).toBe(true);
    expect(store.events(sessionId).filter((event) => event.type === "task.needs_manual")).toHaveLength(2);
    store.close();
  });

  it("keeps the first successful screenshot per Key even when later captures have different pixels", async () => {
    const store = await StateStore.open(root());
    const sessionId = createAgentSession(store, store.syncProject(root(), {}, analysis()), "http://127.0.0.1:5173");
    const task = store.taskByKey(sessionId, "form.save")!;
    const first = evidence("agent");
    const id = store.addEvidence(task.id, first);
    expect(store.addEvidence(task.id, { ...evidence("manual"), screenshotPath: "D:/later.png", screenshotSha256: "1".repeat(64) })).toBe(id);
    expect(store.listEvidence(sessionId)).toEqual([expect.objectContaining({ id, screenshot_path: first.screenshotPath, source: "agent" })]);
    expect(store.localeCatalog(sessionId, root())[0]).toMatchObject({ screenshotPath: first.screenshotPath, screenshotSha256: first.screenshotSha256 });
    expect(store.status(sessionId)).toMatchObject({ evidenceCount: 1, capturedKeyCount: 1, historicalEvidenceCount: 0, duplicateHashCount: 0 });
    store.closeSession(sessionId);
    expect(() => store.addEvidence(task.id, evidence())).toThrow("会话已结束");
    store.close();
  });

  it("migrates the old hash index, duplicate Keys and missing columns atomically and idempotently", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const sessionId = createAgentSession(store, store.syncProject(projectRoot, {}, analysis()), "http://127.0.0.1:5173");
    const task = store.taskByKey(sessionId, "form.save")!;
    const first = { ...evidence("agent"), capturedAt: "2026-01-01T00:00:00.000Z" };
    const firstId = store.addEvidence(task.id, first);
    const db = database(store);
    db.exec(`
      DROP INDEX idx_evidence_session_key_unique;
      ALTER TABLE tasks DROP COLUMN skip_reason;
      ALTER TABLE agent_route_stats DROP COLUMN plans;
      ALTER TABLE evidence DROP COLUMN screenshot_sha256;
    `);
    db.prepare(`INSERT INTO evidence(id,session_id,task_id,key_path,source,screenshot_path,route,data_json,captured_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run("later", sessionId, task.id, task.keyPath, "manual", "D:/later.png", first.route, JSON.stringify({ ...first, screenshotSha256: "1".repeat(64) }), first.capturedAt);
    // Recreate the pre-v0.9 hash identity after introducing the old column.
    db.exec(`ALTER TABLE evidence ADD COLUMN screenshot_sha256 TEXT;
      CREATE UNIQUE INDEX idx_evidence_task_sha ON evidence(session_id,task_id,screenshot_sha256) WHERE screenshot_sha256 IS NOT NULL;`);
    store.close();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const reopened = await StateStore.open(projectRoot);
      expect(reopened.listEvidence(sessionId)).toEqual([expect.objectContaining({ id: firstId, screenshot_sha256: first.screenshotSha256 })]);
      expect(reopened.task(task.id)?.skipReason).toBeNull();
      reopened.recordRoutePlan(sessionId, "/form");
      const columns = database(reopened).prepare("PRAGMA index_info('idx_evidence_session_key_unique')").all() as Array<{ name: string }>;
      expect(columns.map((column) => column.name)).toEqual(["session_id", "key_path"]);
      reopened.close();
    }
  });

  it("repairs evidence databases predating the screenshot hash column", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const sessionId = createAgentSession(store, store.syncProject(projectRoot, {}, analysis()), "http://127.0.0.1:5173");
    const task = store.taskByKey(sessionId, "form.save")!;
    store.addEvidence(task.id, evidence());
    database(store).exec("ALTER TABLE evidence DROP COLUMN screenshot_sha256");
    store.close();
    const reopened = await StateStore.open(projectRoot);
    expect(reopened.listEvidence(sessionId)[0]?.screenshot_sha256).toBe("0".repeat(64));
    reopened.close();
  });

  it("enumerates, batches, and selects Keys beyond the interactive 2,000-row limit without occurrences", async () => {
    const store = await StateStore.open(root());
    const keys = Array.from({ length: 2_101 }, (_, index) => `bulk.section${index % 4}.key_${String(index).padStart(4, "0")}`);
    const sessionId = createAgentSession(store, store.syncProject(root(), {}, analysisForKeys(keys)), "http://127.0.0.1:5173");
    const all = store.listAllTasks(sessionId, ["needs_agent"]);
    expect(all).toHaveLength(keys.length);
    expect(store.listTaskSummaries(sessionId, ["needs_agent"])).toHaveLength(keys.length);
    const tail = all.at(-1)!;
    const excluded = new Set(all.slice(0, -1).map((task) => task.id));
    expect(store.nextAgentTask(sessionId, [], 5, excluded)?.id).toBe(tail.id);
    const batch = store.agentRouteBatch(sessionId, tail);
    expect(batch).toMatchObject({ total: keys.length, returned: 12, truncated: true, sourceFiles: [], countsByKind: {}, countsByService: {} });
    expect(batch.tasks[0]).toMatchObject({ id: tail.id, kinds: [], services: [], locations: [] });
    expect(batch.sections).toHaveLength(4);
    store.close();
  });

  it("counts explicit plan routes and preserves saturation/budget rules without static route discovery", async () => {
    const store = await StateStore.open(root());
    const sessionId = createAgentSession(store, store.syncProject(root(), {}, analysisForKeys(["users.one", "users.two", "orders.one", "unknown.one"])), "http://127.0.0.1:5173");
    for (const key of ["users.one", "users.two", "orders.one"]) {
      const task = store.taskByKey(sessionId, key)!;
      store.savePlan(task.id, { route: key.startsWith("users") ? "/users" : "/orders" });
    }
    const user = store.taskByKey(sessionId, "users.one")!;
    store.submitPlan(user.id, { route: "/users" });
    expect(store.routePlanCounts(sessionId).get("/users")).toBe(1);
    store.markTask(user.id, "needs_agent");
    for (let i = 1; i < 5; i += 1) store.recordRoutePlan(sessionId, "/users");
    expect(store.nextAgentTask(sessionId)?.keyPath).toBe("orders.one");
    for (let i = 0; i < 5; i += 1) store.recordRoutePlan(sessionId, "/orders");
    expect(preferredAgentRoute(store.nextAgentTask(sessionId)!)).toBe("/users");
    for (const route of ["/users", "/orders"]) {
      store.recordRouteCapture(sessionId, route, 0);
      store.recordRouteCapture(sessionId, route, 0);
    }
    expect(store.nextAgentTask(sessionId)?.keyPath).toBe("unknown.one");
    store.markTask(store.taskByKey(sessionId, "unknown.one")!.id, "captured");
    expect(store.nextAgentTask(sessionId)).toBeUndefined();
    store.close();
  });

  it("persists discovered router mode and static routes and maps single-file zh-cn.json targets to en-us.json", async () => {
    const projectRoot = root();
    const store = await StateStore.open(projectRoot);
    const singleFileAnalysis: ProjectAnalysis = {
      ...analysis(),
      routerMode: "hash",
      discoveredRoutes: ["/", "/orders", "/settings"],
      catalog: {
        ...analysis().catalog,
        keys: [
          {
            ...analysis().catalog.keys[0]!,
            namespace: "",
            relativeFile: "zh-cn.json",
            jsonPath: ["common", "Request failed."],
          },
        ],
      },
    };
    const projectId = store.syncProject(projectRoot, {}, singleFileAnalysis);
    const sessionId = store.createSession(projectId, "http://127.0.0.1:5173");

    expect(store.projectRouterMode(projectId)).toBe("hash");
    expect(store.projectDiscoveredRoutes(projectId)).toEqual(["/", "/orders", "/settings"]);
    expect(store.localeCatalog(sessionId, join(projectRoot, "locales"))[0]).toMatchObject({
      relativeFile: "zh-cn.json",
      targetFile: join(projectRoot, "locales", "en-us.json"),
      jsonPath: ["common", "Request failed."],
    });
    store.close();
  });
});

it("keeps hash route hints and selected keys in the session when the only route is saturated", async () => {
  const project = root();
  const store = await StateStore.open(project);
  try {
    const keys = Array.from({ length: 34 }, (_, i) => `dialog.k${i}`);
    const routeHints = [{ path: "/", source: "router_config" as const, confidence: 0.9 }];
    const projectId = store.syncProject(project, {}, {
      ...analysisForKeys([...keys, "unrelated"]), routerMode: "hash", discoveredRoutes: ["/"],
      keyRouteHints: Object.fromEntries(keys.map(key => [key, routeHints])),
    });
    const id = store.createSession(projectId, "http://localhost", undefined, keys);
    for (const task of store.listAllTasks(id)) store.markTask(task.id, "needs_agent");
    store.recordRouteCapture(id, "/", 0);
    store.recordRouteCapture(id, "/", 0);
    expect(store.nextAgentTask(id)).toBeUndefined();
    const task = store.nextInteractiveAgentTask(id)!;
    expect(task.routeHints).toEqual(routeHints);
    expect(store.agentRouteBatch(id, task).total).toBe(34);
    expect(store.status(id).scope).toEqual({ mode: "selected", keyCount: 34, keys: [...keys].sort() });
    store.startManual(task.id);
    store.addEvidence(task.id, { ...evidence("manual"), key: task.keyPath });
    expect(() => store.startManual(task.id)).toThrow();
    expect(store.task(task.id)?.status).toBe("captured");
    store.closeSession(id);
    store.syncProject(project, {}, analysisForKeys(["other"]));
    expect(store.localeCatalog(id, project)).toHaveLength(34);
    expect(store.task(task.id)?.routeHints).toEqual(routeHints);
    expect(() => store.localeCatalog("bad-session", project)).toThrow("会话不存在");
  } finally { store.close(); }
});
