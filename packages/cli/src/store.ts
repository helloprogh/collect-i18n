import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { LocaleSettingsSchema, type LocaleSettings } from "@collect-i18n/core";
import type { ProjectAnalysis } from "@collect-i18n/analyzer";
import type { CollectedEvidence } from "@collect-i18n/runner";
import { legacyStateRoot, resolveStateRoot, sessionArtifacts } from "./state-root.js";

export type TaskStatus = "pending" | "running" | "captured" | "needs_agent" | "needs_manual" | "failed" | "skipped";
export const MAX_AGENT_ATTEMPTS = 2;
/** Per-route Agent anchor budget per session: a route stops providing anchors
 * after this many plans (R4); the cap prevents low-yield routes from
 * consuming the whole Agent phase. */
export const MAX_AGENT_ANCHORS_PER_ROUTE = 5;

/**
 * One-time migration from the pre-v0.4.0 in-project state directory: copy
 * the database, evidence screenshots and browser profile to the external
 * state root and rewrite recorded evidence paths. Idempotent — it only runs
 * while the external database does not exist and the legacy database does.
 */
function migrateLegacyState(projectRoot: string, stateDirectory: string, databasePath: string,
  Database: typeof DatabaseSync): void {
  if (existsSync(databasePath)) return;
  const legacy = legacyStateRoot(projectRoot);
  const legacyDatabase = join(legacy, "state.sqlite");
  if (!existsSync(legacyDatabase)) return;
  for (const entry of ["state.sqlite", "state.sqlite-wal", "state.sqlite-shm", "evidence", "browser-profile"]) {
    const source = join(legacy, entry);
    if (!existsSync(source)) continue;
    try { cpSync(source, join(stateDirectory, entry), { recursive: true, force: true }); }
    catch { /* A partial copy of a regenerable folder (profile) must not block startup. */ }
  }
  if (!existsSync(databasePath)) return;
  const from = legacy.endsWith("\\") ? legacy : legacy + "\\";
  const to = stateDirectory.endsWith("\\") ? stateDirectory : stateDirectory + "\\";
  try {
    const db = new Database(databasePath);
    db.prepare("UPDATE evidence SET screenshot_path = ? || substr(screenshot_path, ?) WHERE substr(screenshot_path, 1, ?) = ?")
      .run(to, from.length + 1, from.length, from);
    db.close();
  } catch { /* Path rewriting is best-effort; absolute legacy paths stay readable. */ }
}

export type EventOrigin = "system" | "deterministic" | "agent" | "manual" | "unknown";

export interface StoredTask {
  id: string;
  sessionId: string;
  keyPath: string;
  status: TaskStatus;
  stage: "deterministic" | "agent" | "manual";
  chinese: string;
  relativeFile: string;
  routeHints: unknown[];
  actionHints: unknown[];
  attempts: number;
  lastError?: string;
  /** ISO datetime of the last task update; used by fair next-task ordering. */
  updatedAt?: string;
  skipReason?: string | null;
  plan?: unknown;
}

interface AgentRouteHint {
  path: string
  confidence: number
  source: string | undefined
}

export interface AgentRouteBatch {
  route?: string
  total: number
  returned: number
  truncated: boolean
  sourceFiles: string[]
  sections: Array<{ name: string; count: number }>
  countsByKind: Record<string, number>
  countsByService: Record<string, number>
  tasks: Array<{
    id: string
    keyPath: string
    chinese: string
    relativeFile: string
    attempts: number
    kinds: string[]
    services: string[]
    locations: Array<{ file?: string; line?: number }>
    actionHints: unknown[]
  }>
}

export function representativeRouteTasks(
  candidates: StoredTask[],
  anchor: StoredTask,
  limit = 12,
): StoredTask[] {
  const bounded = Math.max(1, Math.trunc(limit));
  const ordered = [anchor, ...candidates.filter((task) => task.id !== anchor.id)]
    .sort((left, right) => {
      if (left.id === anchor.id) return -1;
      if (right.id === anchor.id) return 1;
      return agentTaskPriority(right) - agentTaskPriority(left) || left.keyPath.localeCompare(right.keyPath);
    });
  const selected: StoredTask[] = [];
  const signatures = new Set<string>();
  for (const task of ordered) {
    const section = task.keyPath.split(".").slice(0, 2).join(".");
    const signature = section;
    if (task.id !== anchor.id && signatures.has(signature)) continue;
    signatures.add(signature);
    selected.push(task);
    if (selected.length >= bounded) return selected;
  }
  for (const task of ordered) {
    if (selected.some((item) => item.id === task.id)) continue;
    selected.push(task);
    if (selected.length >= bounded) break;
  }
  return selected;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : undefined;
}

export function preferredAgentRoute(task: StoredTask): string | undefined {
  const hints = task.routeHints
    .map(asRecord)
    .filter((hint): hint is Record<string, unknown> => Boolean(hint))
    .map((hint) => ({
      path: typeof hint.path === "string" ? hint.path : "",
      confidence: Number(hint.confidence ?? 0),
      source: typeof hint.source === "string" ? hint.source : undefined,
    }))
    .filter((hint): hint is AgentRouteHint => hint.path.startsWith("/"))
    .sort((left, right) =>
      (right.source === "router_config" ? 1 : 0) - (left.source === "router_config" ? 1 : 0)
      || right.confidence - left.confidence
      || left.path.localeCompare(right.path),
    );
  const planRoute = asRecord(task.plan)?.route;
  return (typeof planRoute === "string" && planRoute.startsWith("/") ? planRoute : undefined) ?? hints[0]?.path;
}

/** Interaction potential of a task: how much a plan for this key can
 * drive new visible states (dialogs, form validation, pagination, messages). */
export function agentActionScore(task: StoredTask): number {
  const actionableHints = task.actionHints.filter(
    (hint) => typeof hint === "object" && hint !== null,
  ).length;
  return Math.min(actionableHints, 5) * 2_000;
}

export function agentTaskPriority(task: StoredTask): number {
  const reliableRoutes = task.routeHints.filter(
    (hint) =>
      typeof hint === "object" &&
      hint !== null &&
      "confidence" in hint &&
      Number((hint as { confidence?: unknown }).confidence) >= 0.8,
  ).length;
  return (
    (task.attempts > 0 ? 100_000 : 0) +
    agentActionScore(task) +
    Math.min(reliableRoutes, 2) * 300 +
    0
  );
}

export interface TaskPage {
  items: StoredTask[];
  nextAfterKey: string | null;
  hasMore: boolean;
}

export interface StoredEvent {
  id: number;
  type: string;
  created_at: string;
  origin: EventOrigin;
  data: Record<string, unknown>;
  data_json: string;
}

export interface EventPage {
  items: StoredEvent[];
  nextAfter: number;
  hasMore: boolean;
}

/** One no-source (dead) key plus the locale file it can be removed from. */
export interface FinalizeDeadKey {
  keyPath: string;
  /** Relative locale file (the Chinese source) containing the key. */
  file: string;
}

export interface FinalizeUnresolvedResult {
  skippedNoSource: string[];
  skippedNonVisual: string[];
  needsManual: string[];
  deadKeys: FinalizeDeadKey[];
}

function stableId(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 20)}`;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

const eventOrigins = new Set<EventOrigin>(["system", "deterministic", "agent", "manual", "unknown"]);

function legacyEventOrigin(type: string): EventOrigin {
  const namespace = type.split(".", 1)[0];
  if (namespace === "agent" || namespace === "manual" || namespace === "deterministic") return namespace;
  if (namespace === "session" || namespace === "system") return "system";
  // A historical task.* event does not reliably identify which executor
  // caused the transition. In particular, stage/source fields were not
  // consistently present, so do not guess an origin for those rows.
  return "unknown";
}

function hydrateEvent(row: Record<string, unknown>): StoredEvent {
  const data = parseJson<Record<string, unknown>>(row.data_json, {});
  const explicitOrigin = typeof data.origin === "string" && eventOrigins.has(data.origin as EventOrigin)
    ? data.origin as EventOrigin
    : undefined;
  return {
    id: Number(row.id),
    type: String(row.type),
    created_at: String(row.created_at),
    origin: explicitOrigin ?? legacyEventOrigin(String(row.type)),
    data,
    data_json: String(row.data_json),
  };
}

function validateSelection(requested: string[] | undefined, rows: { key_path: string }[]): void {
  if (!requested) return;
  if (!requested.length || requested.some(key => !key.trim())) throw new Error("指定的 Key Path 不能为空");
  const found = new Set(rows.map(row => row.key_path));
  const missing = [...new Set(requested)].filter(key => !found.has(key));
  if (missing.length) throw new Error(`找不到指定的 Key Path：${missing.join("、")}`);
}

export class StateStore {
  readonly databasePath: string;
  private readonly db: DatabaseSync;

  private constructor(databasePath: string, db: DatabaseSync) {
    this.databasePath = databasePath;
    this.db = db;
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  /**
   * Opens the external state root for a project (see resolveStateRoot): the
   * database, evidence screenshots and browser profile all live outside the
   * project so its own watcher never observes high-frequency writes. When
   * the external database does not exist yet but a pre-v0.4.0 in-project
   * `.collect-i18n` directory does, the volatile state is migrated over and
   * recorded evidence paths are rewritten to the new location.
   */
  static async open(projectRoot: string, options?: { stateRoot?: string }): Promise<StateStore> {
    // Resolve the built-in lazily. A bundled import can lose the mandatory
    // node: prefix, and neither standalone workbook import nor doctor needs it.
    const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
    if (!sqlite?.DatabaseSync) throw new Error("采集会话需要 Node.js 22.13+ 内置的 node:sqlite，请检查版本和启动参数");
    const { DatabaseSync } = sqlite;
    const resolvedRoot = resolve(projectRoot);
    const stateDirectory = options?.stateRoot ?? resolveStateRoot(resolvedRoot);
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    const databasePath = join(stateDirectory, "state.sqlite");
    migrateLegacyState(resolvedRoot, stateDirectory, databasePath, DatabaseSync);
    const db = new DatabaseSync(databasePath);
    try { return new StateStore(databasePath, db); }
    catch (error) { db.close(); throw error; }
  }

  close(): void { this.db.close(); }

  private transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* Preserve the original error. */ }
      throw error;
    }
  }

  private migrate(): void {
    // Deliberately unconditional: beyond first-run schema creation this also
    // repairs databases damaged by crashed pre-release writers (missing
    // columns, duplicated evidence hashes, backfilled snapshots). Gating it
    // behind a user_version stamp would skip that repair on reopen.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        root TEXT NOT NULL UNIQUE,
        config_json TEXT NOT NULL,
        router_mode TEXT,
        discovered_routes_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS locale_keys (
        project_id TEXT NOT NULL,
        key_path TEXT NOT NULL,
        chinese TEXT NOT NULL,
        english TEXT,
        relative_file TEXT NOT NULL,
        json_path TEXT NOT NULL,
        PRIMARY KEY (project_id, key_path),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        status TEXT NOT NULL,
        service_url TEXT,
        base_url TEXT NOT NULL,
        deadline_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS session_locale_settings (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        settings_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_locale_keys (
        session_id TEXT NOT NULL,
        key_path TEXT NOT NULL,
        chinese TEXT NOT NULL,
        english TEXT,
        relative_file TEXT NOT NULL,
        json_path TEXT NOT NULL,
        PRIMARY KEY (session_id, key_path),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        key_path TEXT NOT NULL,
        status TEXT NOT NULL,
        stage TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        plan_json TEXT,
        last_error TEXT,
        skip_reason TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(session_id, key_path),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        key_path TEXT NOT NULL,
        source TEXT NOT NULL,
        screenshot_path TEXT NOT NULL,
        screenshot_sha256 TEXT,
        route TEXT NOT NULL,
        data_json TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_session_status ON tasks(session_id, status);
      CREATE INDEX IF NOT EXISTS idx_tasks_session_key_path ON tasks(session_id, key_path);
      CREATE INDEX IF NOT EXISTS idx_tasks_session_status_key_path ON tasks(session_id, status, key_path);
      CREATE INDEX IF NOT EXISTS idx_evidence_session_key ON evidence(session_id, key_path);
      CREATE INDEX IF NOT EXISTS idx_events_session_id ON events(session_id, id);
      CREATE TABLE IF NOT EXISTS agent_route_stats (
        session_id TEXT NOT NULL,
        route TEXT NOT NULL,
        last_new_captured INTEGER NOT NULL DEFAULT 0,
        consecutive_low INTEGER NOT NULL DEFAULT 0,
        plans INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, route),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      INSERT OR IGNORE INTO session_locale_keys(session_id,key_path,chinese,english,relative_file,json_path)
      SELECT t.session_id,t.key_path,k.chinese,k.english,k.relative_file,k.json_path
      FROM tasks t
      JOIN sessions s ON s.id=t.session_id
      JOIN locale_keys k ON k.project_id=s.project_id AND k.key_path=t.key_path;
    `);
    const sessionColumns = this.db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    if (!sessionColumns.some((column) => column.name === "deadline_at")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN deadline_at TEXT");
    }
    if (!sessionColumns.some((column) => column.name === "scope_kind")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN scope_kind TEXT NOT NULL DEFAULT 'snapshot'");
    }
    const keyColumns = this.db.prepare("PRAGMA table_info(locale_keys)").all() as Array<{ name: string }>;
    if (!keyColumns.some((column) => column.name === "route_hints_json")) {
      this.db.exec("ALTER TABLE locale_keys ADD COLUMN route_hints_json TEXT");
    }
    const projectColumns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!projectColumns.some((column) => column.name === "router_mode")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN router_mode TEXT");
    }
    if (!projectColumns.some((column) => column.name === "discovered_routes_json")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN discovered_routes_json TEXT");
    }
    const evidenceColumns = this.db.prepare("PRAGMA table_info(evidence)").all() as Array<{ name: string }>;
    if (!evidenceColumns.some((column) => column.name === "screenshot_sha256")) {
      this.db.exec("ALTER TABLE evidence ADD COLUMN screenshot_sha256 TEXT");
    }
    const taskColumns = this.db.prepare("PRAGMA table_info(tasks)").all() as Array<{ name: string }>;
    if (!taskColumns.some((column) => column.name === "skip_reason")) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN skip_reason TEXT");
    }
    if (!taskColumns.some((column) => column.name === "route_hints_json")) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN route_hints_json TEXT");
    }
    const routeColumns = this.db.prepare("PRAGMA table_info(agent_route_stats)").all() as Array<{ name: string }>;
    if (!routeColumns.some((column) => column.name === "plans")) {
      this.db.exec("ALTER TABLE agent_route_stats ADD COLUMN plans INTEGER NOT NULL DEFAULT 0");
    }
    // Pre-v0.9 databases allowed several screenshots per Key. Preserve the
    // first successful capture (the same rule as addEvidence), then enforce
    // Key identity with a new index name: idx_evidence_task_sha in older
    // databases indexed task/hash rather than session/Key.
    this.transaction(() => {
      const legacyEvidence = this.db.prepare("SELECT id,data_json FROM evidence WHERE screenshot_sha256 IS NULL")
        .all() as Array<{ id: string; data_json: string }>;
      const backfill = this.db.prepare("UPDATE evidence SET screenshot_sha256=? WHERE id=?");
      for (const row of legacyEvidence) {
        const data = asRecord(parseJson<unknown>(row.data_json, {}));
        backfill.run(typeof data?.screenshotSha256 === "string" ? data.screenshotSha256 : null, row.id);
      }
      this.db.exec(`
        DELETE FROM evidence WHERE rowid IN (
          SELECT rowid FROM (
            SELECT rowid, ROW_NUMBER() OVER (
              PARTITION BY session_id,key_path ORDER BY captured_at,rowid
            ) AS position FROM evidence
          ) WHERE position>1
        );
        DROP INDEX IF EXISTS idx_evidence_task_sha;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_evidence_session_key_unique ON evidence(session_id,key_path);
      `);
    });
  }

  syncProject(projectRoot: string, config: unknown, analysis: ProjectAnalysis): string {
    const root = resolve(projectRoot);
    const projectId = stableId("project", root.toLowerCase());
    const now = new Date().toISOString();
    this.transaction(() => {
      const active = this.db.prepare("SELECT id FROM sessions WHERE project_id=? AND status='running' LIMIT 1").get(projectId) as { id: string } | undefined;
      if (active) throw new Error(`项目存在活动采集会话，请先停止服务：${active.id}`);
      const routerMode = analysis.routerMode ?? analysis.source.routerMode ?? null;
      const discoveredRoutes = JSON.stringify(analysis.discoveredRoutes ?? []);
      this.db.prepare("INSERT INTO projects(id, root, config_json, router_mode, discovered_routes_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET root=excluded.root,config_json=excluded.config_json,router_mode=excluded.router_mode,discovered_routes_json=excluded.discovered_routes_json,updated_at=excluded.updated_at")
        .run(projectId, root, JSON.stringify(config), routerMode, discoveredRoutes, now, now);
      // Refreshing the shared catalog while a session is active would make its
      // task-to-key joins observe a half-new snapshot, so the active-session
      // guard and the replacement live in this same write transaction.
      this.db.prepare("DELETE FROM locale_keys WHERE project_id=?").run(projectId);
      const insertKey = this.db.prepare("INSERT INTO locale_keys(project_id,key_path,chinese,english,relative_file,json_path,route_hints_json) VALUES(?,?,?,?,?,?,?)");
      for (const key of analysis.catalog.keys) {
        insertKey.run(projectId, key.keyPath, key.sourceText, key.targetText ?? null, key.relativeFile, JSON.stringify(key.jsonPath),
          JSON.stringify(analysis.keyRouteHints?.[key.keyPath] ?? []));
      }
    });
    return projectId;
  }

  /** Check the surrounding UI even for --key, keeping the session's source
   * snapshot authoritative when an older session is resumed. */
  captureSourceTexts(sessionId: string): Map<string, string> {
    const rows = this.db.prepare(`
      SELECT k.key_path, k.chinese FROM locale_keys k
      JOIN sessions s ON s.project_id=k.project_id WHERE s.id=?
      UNION ALL
      SELECT key_path, chinese FROM session_locale_keys WHERE session_id=?
    `).all(sessionId, sessionId) as Array<{ key_path: string; chinese: string }>;
    return new Map(rows.map(row => [row.key_path, row.chinese]));
  }

  assertSessionScope(sessionId: string, requested?: string[]): void {
    const expected = requested ?? (this.db.prepare(`
      SELECT key_path FROM locale_keys WHERE project_id=(SELECT project_id FROM sessions WHERE id=?)
    `).all(sessionId) as { key_path: string }[]).map(row => row.key_path);
    const keys = new Set(expected);
    const actual = this.db.prepare("SELECT key_path FROM session_locale_keys WHERE session_id=?").all(sessionId) as { key_path: string }[];
    if (!this.session(sessionId) || actual.length !== keys.size || actual.some(row => !keys.has(row.key_path))) {
      throw new Error(`当前会话 ${sessionId} 的词条范围与请求不一致，请使用 export --key 导出已有词条或停止该会话后重新采集`);
    }
  }

  // Keep values outside sessions.* so status, exports and events do not disclose them.
  sessionLocaleSettings(sessionId: string): LocaleSettings | undefined {
    const row = this.db.prepare("SELECT settings_json FROM session_locale_settings WHERE session_id=?").get(sessionId);
    return row ? LocaleSettingsSchema.parse(JSON.parse(String(row.settings_json))) : undefined;
  }

  private saveLocaleSettings(sessionId: string, settings: LocaleSettings): void {
    this.db.prepare("INSERT OR REPLACE INTO session_locale_settings(session_id, settings_json) VALUES (?,?)")
      .run(sessionId, JSON.stringify(LocaleSettingsSchema.parse(settings)));
  }

  createSession(projectId: string, baseUrl: string, serviceUrl?: string, requested?: string[], settings?: LocaleSettings): string {
    const id = `session_${randomUUID()}`;
    const now = new Date().toISOString();
    this.transaction(() => {
      const active = this.db.prepare("SELECT id FROM sessions WHERE project_id=? AND status='running' LIMIT 1").get(projectId) as { id: string } | undefined;
      if (active) throw new Error(`项目已存在活动采集会话：${active.id}`);
      this.db.prepare("INSERT INTO sessions(id,project_id,status,service_url,base_url,created_at,updated_at,scope_kind) VALUES(?,?,?,?,?,?,?,?)")
        .run(id, projectId, "running", serviceUrl ?? null, baseUrl, now, now, requested ? "selected" : "all");

      this.db.prepare(`
        INSERT INTO session_locale_keys(session_id,key_path,chinese,english,relative_file,json_path)
        SELECT ?,key_path,chinese,english,relative_file,json_path
        FROM locale_keys
        WHERE project_id=? AND (? IS NULL OR key_path IN (SELECT value FROM json_each(?)))
      `).run(id, projectId, requested ? 1 : null, JSON.stringify(requested ?? []));
      const keys = this.db.prepare(`
        SELECT sk.key_path,k.route_hints_json FROM session_locale_keys sk
        JOIN locale_keys k ON k.project_id=? AND k.key_path=sk.key_path
        WHERE sk.session_id=? ORDER BY sk.key_path
      `).all(projectId, id) as Array<{ key_path: string; route_hints_json: string | null }>;
      validateSelection(requested, keys);
      const insertTask = this.db.prepare("INSERT INTO tasks(id,session_id,key_path,status,stage,route_hints_json,updated_at) VALUES(?,?,?,?,?,?,?)");
      for (const key of keys) {
        insertTask.run(stableId("task", `${id}:${key.key_path}`), id, key.key_path, "pending", "deterministic", key.route_hints_json, now);
      }
      if (settings) this.saveLocaleSettings(id, settings);
      this.addEvent(id, "session.created", { projectId, keyCount: keys.length, origin: "system" });
    });
    return id;
  }

  private addEvent(sessionId: string, type: string, data: unknown): void {
    this.db.prepare("INSERT INTO events(session_id,type,data_json,created_at) VALUES(?,?,?,?)")
      .run(sessionId, type, JSON.stringify(data), new Date().toISOString());
  }

  updateService(sessionId: string, serviceUrl: string, appUrl?: string): void {
    this.db.prepare("UPDATE sessions SET service_url=?,base_url=COALESCE(?,base_url),updated_at=? WHERE id=?")
      .run(serviceUrl, appUrl ?? null, new Date().toISOString(), sessionId);
  }

  setDeadline(sessionId: string, deadlineAt: string): void {
    if (!Number.isFinite(Date.parse(deadlineAt))) throw new Error(`Invalid workflow deadline: ${deadlineAt}`);
    this.db.prepare("UPDATE sessions SET deadline_at=?,updated_at=? WHERE id=?")
      .run(deadlineAt, new Date().toISOString(), sessionId);
  }

  closeSession(sessionId: string, status: "stopped" | "interrupted" | "failed" = "stopped"): void {
    this.transaction(() => {
      const session = this.session(sessionId);
      if (!session || session.status !== "running") return;
      const now = new Date().toISOString();
      this.db.prepare("UPDATE sessions SET status=?,updated_at=? WHERE id=?").run(status, now, sessionId);
      this.addEvent(sessionId, `session.${status}`, { origin: "system" });
    });
  }

  resumeSession(sessionId: string, settings?: LocaleSettings): void {
    this.transaction(() => {
      const session = this.session(sessionId);
      if (!session) throw new Error(`会话不存在：${sessionId}`);
      if (session.status === "failed") throw new Error(`失败会话不能恢复：${sessionId}`);
      if (session.status === "running") {
        if (settings) throw new Error("采集服务运行中，不能替换会话语言设置");
        return;
      }

      const active = this.db.prepare(
        "SELECT id FROM sessions WHERE project_id=? AND status='running' AND id<>? LIMIT 1",
      ).get(String(session.project_id), sessionId) as { id: string } | undefined;
      if (active) throw new Error(`项目已存在活动采集会话：${active.id}`);

      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE tasks
        SET status='pending',last_error=NULL,updated_at=?
        WHERE session_id=? AND status='running' AND stage='deterministic'
      `).run(now, sessionId);
      this.db.prepare(`
        UPDATE tasks
        SET status=CASE WHEN attempts>=? THEN 'needs_manual' ELSE 'needs_agent' END,
            last_error='Agent 执行被中断；重试前请检查已保存的计划',
            updated_at=?
        WHERE session_id=? AND status='running' AND stage='agent'
      `).run(MAX_AGENT_ATTEMPTS, now, sessionId);
      this.db.prepare(`
        UPDATE tasks
        SET status='needs_manual',last_error=NULL,updated_at=?
        WHERE session_id=? AND status='running' AND stage='manual'
      `).run(now, sessionId);
      this.db.prepare(
        "UPDATE sessions SET status='running',service_url=NULL,updated_at=? WHERE id=?",
      ).run(now, sessionId);
      if (settings) {
        this.saveLocaleSettings(sessionId, settings);
        this.db.prepare(`
          UPDATE tasks SET status='pending',stage='deterministic',last_error=NULL,updated_at=?
          WHERE session_id=? AND status IN ('needs_agent','needs_manual') AND instr(last_error,'[locale_mismatch]')>0
        `).run(now, sessionId);
      }
      this.addEvent(sessionId, "session.resumed", { previousStatus: session.status, origin: "system" });
    });
  }

  interruptProjectSessions(projectRoot: string): string[] {
    const projectId = stableId("project", resolve(projectRoot).toLowerCase());
    return this.transaction(() => {
      const sessions = this.db.prepare("SELECT id FROM sessions WHERE project_id=? AND status='running' ORDER BY created_at").all(projectId) as Array<{ id: string }>;
      const now = new Date().toISOString();
      const update = this.db.prepare("UPDATE sessions SET status='interrupted',updated_at=? WHERE id=? AND status='running'");
      for (const session of sessions) {
        update.run(now, session.id);
        this.addEvent(session.id, "session.interrupted", { reason: "stale_service_recovery", origin: "system" });
      }
      return sessions.map((session) => session.id);
    });
  }

  session(sessionId: string): Record<string, unknown> | undefined {
    return this.db.prepare(`SELECT s.*, p.root AS project_root FROM sessions s JOIN projects p ON p.id=s.project_id WHERE s.id=?`).get(sessionId) as Record<string, unknown> | undefined;
  }

  /** Router history mode detected for the project, if any. */
  projectRouterMode(projectId: string): "hash" | "history" | undefined {
    const row = this.db.prepare("SELECT router_mode FROM projects WHERE id=?").get(projectId) as { router_mode: string | null } | undefined;
    return row?.router_mode === "hash" || row?.router_mode === "history" ? row.router_mode : undefined;
  }

  /** Static concrete routes discovered from the project's Vue Router configuration. */
  projectDiscoveredRoutes(projectId: string): string[] {
    const row = this.db.prepare("SELECT discovered_routes_json FROM projects WHERE id=?").get(projectId) as { discovered_routes_json?: string | null } | undefined;
    const parsed = parseJson<unknown>(row?.discovered_routes_json, []);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.startsWith("/")) : [];
  }

  latestSession(): Record<string, unknown> | undefined {
    return this.db.prepare(`SELECT s.*, p.root AS project_root FROM sessions s JOIN projects p ON p.id=s.project_id ORDER BY s.created_at DESC,s.rowid DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  }

  artifactSessions() {
    const sessions = this.db.prepare(`
      SELECT id AS sessionId, status, created_at AS createdAt, scope_kind AS scope
      FROM sessions ORDER BY created_at DESC,rowid DESC
    `).all() as Array<{ sessionId: string; status: string; createdAt: string; scope: string }>;
    return sessions.map(session => ({ ...session, artifacts: sessionArtifacts(dirname(this.databasePath), session.sessionId) }));
  }

  recordExport(sessionId: string, data: { outputPath: string; htmlPath: string; rowCount: number; htmlImageCount: number }, workbookSha256: string) {
    const { outputPath, htmlPath, rowCount, htmlImageCount } = data;
    this.addEvent(sessionId, "session.exported", { outputPath, htmlPath, rowCount, htmlImageCount, workbookSha256 });
  }

  exportHistory(sessionId: string) {
    return this.db.prepare(`
      SELECT json_extract(data_json,'$.outputPath') AS outputPath, json_extract(data_json,'$.htmlPath') AS htmlPath,
             json_extract(data_json,'$.rowCount') AS rowCount, json_extract(data_json,'$.htmlImageCount') AS htmlImageCount,
             json_extract(data_json,'$.workbookSha256') AS workbookSha256,
             created_at AS exportedAt, max(id) AS eventId
      FROM events WHERE session_id=? AND type='session.exported' GROUP BY outputPath ORDER BY eventId DESC
    `).all(sessionId) as Array<{ outputPath: string; htmlPath: string; rowCount: number; htmlImageCount: number;
      workbookSha256: string | null; exportedAt: string; eventId: number }>;
  }

  artifactSnapshot(sessionId: string) {
    const session = this.session(sessionId);
    if (!session) throw new Error(`会话不存在：${sessionId}`);
    const tasks = this.db.prepare(`
      SELECT t.key_path AS keyPath,t.stage,t.status,t.attempts,t.skip_reason AS reason,
             e.screenshot_path AS screenshotPath,e.screenshot_sha256 AS sha256
      FROM tasks t LEFT JOIN evidence e ON e.session_id=t.session_id AND e.key_path=t.key_path AND e.task_id=t.id
      WHERE t.session_id=? ORDER BY t.key_path
    `).all(sessionId) as Array<{ keyPath: string; status: TaskStatus; screenshotPath: string | null; sha256: string | null }>;
    const exports = this.exportHistory(sessionId);
    const remainingKeys = tasks.filter(task => !["captured", "skipped"].includes(task.status)).map(task => task.keyPath);
    return { sessionId, status: session.status, scope: session.scope_kind, createdAt: session.created_at,
      updatedAt: new Date().toISOString(), exports, remainingKeys, tasks };
  }

  /**
   * Copy verified TriggerPlans from the same project's previous sessions
   * into this session's tasks, so an Agent can select a known recipe without
   * re-deriving them. Plans match by key_path; only tasks without a plan
   * inherit, and the newest plan wins.
   */
  inheritPlans(sessionId: string, projectId: string): number {
    const result = this.db.prepare(`
      UPDATE tasks SET plan_json = (
        SELECT t2.plan_json FROM tasks t2
        JOIN sessions s2 ON s2.id = t2.session_id
        WHERE s2.project_id = ? AND s2.id != ? AND t2.key_path = tasks.key_path
          AND t2.plan_json IS NOT NULL AND t2.status='captured' AND t2.stage='agent'
          AND EXISTS (SELECT 1 FROM evidence e WHERE e.task_id=t2.id AND e.source='agent')
        ORDER BY s2.created_at DESC LIMIT 1
      )
      WHERE session_id = ? AND plan_json IS NULL
    `).run(projectId, sessionId, sessionId);
    return Number(result.changes);
  }

  status(sessionId: string): Record<string, unknown> {
    const session = this.session(sessionId);
    if (!session) throw new Error(`会话不存在：${sessionId}`);
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) AS count,
        COUNT(CASE WHEN status IN ('needs_agent','needs_manual','failed')
          AND instr(last_error,'[locale_mismatch]')>0 THEN 1 END) AS mismatches
      FROM tasks WHERE session_id=? GROUP BY status
    `).all(sessionId) as Array<{ status: string; count: number; mismatches: number }>;
    const counts: Record<string, number> = { total: 0, pending: 0, running: 0, captured: 0, needs_agent: 0, needs_manual: 0, failed: 0, skipped: 0 };
    for (const row of rows) { counts[row.status] = Number(row.count); counts.total += Number(row.count); }
    const current = this.db.prepare("SELECT key_path,stage,status,last_error FROM tasks WHERE session_id=? AND status IN ('running','needs_manual') ORDER BY updated_at LIMIT 1").get(sessionId) as Record<string, unknown> | undefined;
    const evidenceCounts = this.db.prepare(`
      SELECT
        COUNT(*) AS total,
        COUNT(DISTINCT key_path) AS captured_keys,
        COUNT(*) - COUNT(DISTINCT task_id || ':' || COALESCE(screenshot_sha256,id)) AS duplicate_hashes
      FROM evidence WHERE session_id=?
    `).get(sessionId) as { total: number; captured_keys: number; duplicate_hashes: number };
    const evidenceCount = Number(evidenceCounts.total);
    const capturedKeyCount = Number(evidenceCounts.captured_keys);
    const historicalEvidenceCount = Math.max(0, evidenceCount - capturedKeyCount);
    const duplicateHashCount = Math.max(0, Number(evidenceCounts.duplicate_hashes));
    const coveragePercent = counts.total === 0 ? 100 : Number(((counts.captured / counts.total) * 100).toFixed(2));
    const manualPercent = counts.total === 0 ? 0 : Number(((counts.needs_manual / counts.total) * 100).toFixed(2));
    const automaticProcessed = Math.max(0, counts.total - counts.pending - counts.running);
    const automaticPercent = counts.total === 0
      ? 100
      : Number(((automaticProcessed / counts.total) * 100).toFixed(2));
    return {
      ...session,
      artifacts: sessionArtifacts(dirname(this.databasePath), sessionId),
      scope: {
        mode: session.scope_kind,
        keyCount: counts.total,
        keys: session.scope_kind === "selected"
          ? (this.db.prepare("SELECT key_path FROM session_locale_keys WHERE session_id=? ORDER BY key_path").all(sessionId) as { key_path: string }[]).map(row => row.key_path)
          : undefined,
      },
      localeMismatchCount: rows.reduce((sum, row) => sum + Number(row.mismatches), 0),
      lastFailure: this.db.prepare(`
        SELECT key_path AS keyPath,stage,last_error AS message FROM tasks
        WHERE session_id=? AND last_error IS NOT NULL AND status IN ('failed','needs_agent','needs_manual')
        ORDER BY updated_at DESC LIMIT 1
      `).get(sessionId),
      counts,
      evidenceCount,
      capturedKeyCount,
      historicalEvidenceCount,
      duplicateHashCount,
      // Backward-compatible aliases for v0.3.x clients. These now describe
      // actual content identity instead of treating every historical state as
      // a duplicate.
      screenshotCount: evidenceCount,
      uniqueScreenshotCount: capturedKeyCount,
      duplicateEvidenceCount: duplicateHashCount,
      coveragePercent,
      manualPercent,
      exportReady: counts.pending === 0 && counts.running === 0,
      current,
      automatic: {
        phase: counts.pending > 0 || counts.running > 0 ? "running" : "complete",
        processed: automaticProcessed,
        total: counts.total,
        percent: automaticPercent,
        captured: counts.captured,
        deferred: counts.needs_agent + counts.needs_manual,
        failed: counts.failed,
        currentKey:
          current?.status === "running" &&
          current?.stage === "deterministic" &&
          typeof current.key_path === "string"
            ? current.key_path
            : undefined,
      },
    };
  }

  task(taskId: string): StoredTask | undefined {
    const row = this.db.prepare(`
      SELECT t.*, k.chinese, k.relative_file, s.project_id
      FROM tasks t JOIN sessions s ON s.id=t.session_id
      JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
      WHERE t.id=?
    `).get(taskId) as Record<string, unknown> | undefined;
    return row ? this.hydrateTask(row) : undefined;
  }

  nextTask(sessionId: string, statuses: TaskStatus[] = ["needs_agent"]): StoredTask | undefined {
    const placeholders = statuses.map(() => "?").join(",");
    const row = this.db.prepare(`
      SELECT t.*, k.chinese, k.relative_file, s.project_id
      FROM tasks t JOIN sessions s ON s.id=t.session_id
      JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
      WHERE t.session_id=? AND t.status IN (${placeholders}) ORDER BY t.updated_at,t.key_path LIMIT 1
    `).get(sessionId, ...statuses) as Record<string, unknown> | undefined;
    return row ? this.hydrateTask(row) : undefined;
  }

  recordRouteCapture(sessionId: string, route: string, newCaptured: number): void {
    const row = this.db.prepare(
      "SELECT last_new_captured,consecutive_low FROM agent_route_stats WHERE session_id=? AND route=?",
    ).get(sessionId, route) as { last_new_captured: number; consecutive_low: number } | undefined;
    const low = newCaptured <= 1;
    const consecutiveLow = low ? (row?.consecutive_low ?? 0) + 1 : 0;
    this.db.prepare(
      "INSERT INTO agent_route_stats(session_id,route,last_new_captured,consecutive_low,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id,route) DO UPDATE SET last_new_captured=excluded.last_new_captured, consecutive_low=excluded.consecutive_low, updated_at=excluded.updated_at",
    ).run(sessionId, route, newCaptured, consecutiveLow, new Date().toISOString());
  }

  routePlanCounts(sessionId: string): Map<string, number> {
    const rows = this.db.prepare(
      "SELECT route,plans FROM agent_route_stats WHERE session_id=? AND plans>0",
    ).all(sessionId) as Array<{ route: string; plans: number }>;
    return new Map(rows.map((row) => [row.route, Number(row.plans)]));
  }

  /**
   * Count one submitted Agent plan against the route anchor budget
   * (MAX_AGENT_ANCHORS_PER_ROUTE plans per session).
   */
  recordRoutePlan(sessionId: string, route: string): void {
    this.db.prepare(
      "INSERT INTO agent_route_stats(session_id,route,last_new_captured,consecutive_low,plans,updated_at) VALUES(?,?,0,0,1,?) ON CONFLICT(session_id,route) DO UPDATE SET plans=plans+1, updated_at=excluded.updated_at",
    ).run(sessionId, route, new Date().toISOString());
  }

  saturatedRoutes(sessionId: string, threshold = 2): string[] {
    const rows = this.db.prepare(
      "SELECT route FROM agent_route_stats WHERE session_id=? AND consecutive_low>=?",
    ).all(sessionId, threshold) as Array<{ route: string }>;
    return rows.map((row) => row.route);
  }

  /**
   * Next Agent anchor with saturation and budget hardening (R4):
   * - Saturated routes (consecutive low-yield runs) are hard-excluded; when
   *   every candidate route is saturated the queue reports no anchor instead
   *   of grinding the same low-yield route, so consecutive_low can never
   *   grow unbounded from repeated anchoring.
   * - Each route gets at most MAX_AGENT_ANCHORS_PER_ROUTE plans per session;
   *   over-budget routes stop providing anchors. The budget relaxes only
   *   when every remaining non-saturated route is over budget, so a healthy
   *   route is never left idling.
   */
  nextAgentTask(sessionId: string, excludedRoutes: string[] = [], maxAnchorsPerRoute = MAX_AGENT_ANCHORS_PER_ROUTE, excludeTaskIds: ReadonlySet<string> = new Set()): StoredTask | undefined {
    const excluded = new Set(excludedRoutes);
    // Every unresolved Key remains eligible for Agent discovery.
    const tasks = this.listAllTasks(sessionId, ["needs_agent"])
      .filter((task) => !excludeTaskIds.has(task.id));
    const routeCounts = new Map<string, number>();
    const routeActionScores = new Map<string, number>();
    for (const task of tasks) {
      const route = preferredAgentRoute(task);
      if (!route) continue;
      routeCounts.set(route, (routeCounts.get(route) ?? 0) + 1);
      routeActionScores.set(route, (routeActionScores.get(route) ?? 0) + agentActionScore(task));
    }
    const candidateRoutes = [...routeCounts.keys()];
    const saturated = new Set(this.saturatedRoutes(sessionId));
    // Unknown-route Keys remain eligible even if every known route is
    // saturated. allowRoute below excludes only tasks on saturated routes.
    const routeBudget = this.routePlanCounts(sessionId);
    const unsaturated = candidateRoutes.filter((route) => !saturated.has(route));
    const unsaturatedUnderBudget = unsaturated.filter(
      (route) => (routeBudget.get(route) ?? 0) < maxAnchorsPerRoute,
    );
    const relaxBudget = unsaturated.length > 0 && unsaturatedUnderBudget.length === 0;
    const allowRoute = (route: string | undefined): boolean => {
      if (!route) return true;
      if (saturated.has(route)) return false;
      const plans = routeBudget.get(route) ?? 0;
      return plans < maxAnchorsPerRoute || relaxBudget;
    };
    return tasks
      .map((task, index) => {
        const route = preferredAgentRoute(task);
        const routeFanout = route ? routeCounts.get(route) ?? 1 : 0;
        const routeActionScore = route ? routeActionScores.get(route) ?? 0 : 0;
        const priority =
          (route && excluded.has(route) ? -1_000_000 : 0) +
          routeFanout * 10_000 +
          Math.min(routeActionScore, 60_000) +
          agentTaskPriority(task);
        return { task, index, priority, route };
      })
      .filter((item) => allowRoute(item.route))
      // Stable picker: on priority ties, least-attempted first, then least
      // recently touched. A just-failed task therefore sinks below un-picked
      // ones instead of being re-chosen forever (stuck auto-drive / agent).
      .map((item) => ({ ...item, attempts: item.task?.attempts ?? 0, updated: item.task?.updatedAt ?? "" }))
      .sort(
        (left, right) =>
          right.priority - left.priority ||
          left.attempts - right.attempts ||
          (left.updated < right.updated ? -1 : left.updated > right.updated ? 1 : 0) ||
          left.index - right.index,
      )[0]?.task;
  }

  // Saturation limits automatic retries, never a person/agent asking for a new interaction.
  nextInteractiveAgentTask(sessionId: string): StoredTask | undefined {
    return this.nextAgentTask(sessionId) ?? this.nextTask(sessionId, ["needs_agent"]);
  }

  agentRouteBatch(sessionId: string, anchor: StoredTask, limit = 12): AgentRouteBatch {
    const route = preferredAgentRoute(anchor);
    // Cursor-paginated so the route census covers queues beyond the
    // interactive 2_000-row cap.
    const candidates = this.listAllTasks(sessionId, ["needs_agent"])
      .filter((task) => route ? preferredAgentRoute(task) === route : task.relativeFile === anchor.relativeFile);
    const selected = representativeRouteTasks(candidates, anchor, limit);
    const sections = new Map<string, number>();
    for (const task of candidates) {
      const section = task.keyPath.split(".").slice(0, 2).join(".");
      sections.set(section, (sections.get(section) ?? 0) + 1);
    }
    const tasks = selected.map((task) => {
      return {
        id: task.id,
        keyPath: task.keyPath,
        chinese: task.chinese,
        relativeFile: task.relativeFile,
        attempts: task.attempts,
        kinds: [],
        services: [],
        locations: [],
        actionHints: task.actionHints.slice(0, 5),
      };
    });
    return {
      route,
      total: candidates.length,
      returned: tasks.length,
      truncated: candidates.length > tasks.length,
      sourceFiles: [],
      sections: [...sections].map(([name, count]) => ({ name, count })),
      countsByKind: {},
      countsByService: {},
      tasks,
    };
  }

  private hydrateTask(
    row: Record<string, unknown>,
  ): StoredTask {
    const hints = parseJson<unknown>(row.route_hints_json, []);
    const routeHints = Array.isArray(hints) ? hints : [];
    const actionHints: unknown[] = [];
    return {
      id: row.id as string,
      sessionId: row.session_id as string,
      keyPath: row.key_path as string,
      status: row.status as TaskStatus,
      stage: row.stage as StoredTask["stage"],
      chinese: row.chinese as string,
      relativeFile: row.relative_file as string,
      routeHints,
      actionHints,
      attempts: Number(row.attempts),
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : undefined,
      lastError: typeof row.last_error === "string" ? row.last_error : undefined,
      skipReason: typeof row.skip_reason === "string" ? row.skip_reason : null,
      plan: parseJson(row.plan_json, undefined),
    };
  }

  private hydrateTasks(rows: Array<Record<string, unknown>>): StoredTask[] {
    if (rows.length === 0) return [];
    return rows.map((row) => this.hydrateTask(row));
  }

  submitPlan(taskId: string, plan: unknown): void {
    const now = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE tasks
      SET plan_json=?,status='running',stage='agent',attempts=attempts+1,last_error=NULL,updated_at=?
      WHERE id=? AND status='needs_agent' AND attempts<?
    `).run(JSON.stringify(plan), now, taskId, MAX_AGENT_ATTEMPTS);
    if (Number(result.changes) !== 1) {
      const task = this.task(taskId);
      if (!task) throw new Error(`任务不存在：${taskId}`);
      if (task.status !== "needs_agent") throw new Error(`任务状态为 ${task.status}，不能执行 Agent 计划：${task.keyPath}`);
      throw new Error(`任务已达到 Agent 最大尝试次数 ${MAX_AGENT_ATTEMPTS}：${task.keyPath}`);
    }
    const task = this.task(taskId);
    if (task) {
      this.addEvent(task.sessionId, "agent.plan_submitted", { taskId, keyPath: task.keyPath, stage: "agent", origin: "agent" });
      // R4: count the plan against the route anchor budget.
      const route = preferredAgentRoute(task);
      if (route) this.recordRoutePlan(task.sessionId, route);
    }
  }

  savePlan(taskId: string, plan: unknown): void {
    const result = this.db.prepare("UPDATE tasks SET plan_json=?,updated_at=? WHERE id=? AND status='needs_agent' AND attempts<?")
      .run(JSON.stringify(plan), new Date().toISOString(), taskId, MAX_AGENT_ATTEMPTS);
    if (Number(result.changes) !== 1) {
      const task = this.task(taskId);
      if (!task) throw new Error(`任务不存在：${taskId}`);
      if (task.status !== "needs_agent") throw new Error(`任务状态为 ${task.status}，不能提交 Agent 计划：${task.keyPath}`);
      throw new Error(`任务已达到 Agent 最大尝试次数 ${MAX_AGENT_ATTEMPTS}：${task.keyPath}`);
    }
    const task = this.task(taskId);
    if (task) this.addEvent(task.sessionId, "agent.plan_saved", { taskId, keyPath: task.keyPath, stage: "agent", origin: "agent" });
  }

  /**
   * Mark a task, optionally guarded: when `expected` statuses are given the
   * update only applies while the task is still in one of them. The CLI
   * auto-drive and the background service write the same database from two
   * processes, so every demotion/transition must refuse to clobber a state
   * another writer has already moved forward (e.g. captured). Returns true
   * when the update applied.
   */
  markTask(taskId: string, status: TaskStatus, error?: string, expected?: readonly TaskStatus[]): boolean {
    const guardClause = expected?.length ? ` AND status IN (${expected.map(() => "?").join(",")})` : "";
    const result = this.db.prepare(`UPDATE tasks SET status=?,last_error=?,updated_at=? WHERE id=?${guardClause}`)
      .run(status, error ?? null, new Date().toISOString(), taskId, ...(expected ?? []));
    if (Number(result.changes) !== 1) return false;
    const task = this.task(taskId);
    if (task) this.addEvent(task.sessionId, `task.${status}`, { taskId, keyPath: task.keyPath, error, stage: task.stage, origin: task.stage });
    return true;
  }

  finalizeUnresolved(sessionId: string): FinalizeUnresolvedResult {
    const status = this.status(sessionId);
    const counts = status.counts as Record<string, number>;
    if (Number(counts.pending ?? 0) > 0 || Number(counts.running ?? 0) > 0) {
      throw new Error("自动或 Agent 任务仍在运行，不能执行 finalize");
    }

    const unresolved: StoredTask[] = [];
    let afterKey: string | undefined;
    for (;;) {
      const page = this.taskPage(sessionId, ["needs_agent"], afterKey, 500);
      unresolved.push(...page.items);
      if (!page.hasMore) break;
      afterKey = page.nextAfterKey ?? undefined;
    }
    const result: FinalizeUnresolvedResult = {
      skippedNoSource: [],
      skippedNonVisual: [],
      needsManual: [],
      deadKeys: [],
    };

    this.transaction(() => {
      const update = this.db.prepare(
        "UPDATE tasks SET status=?,stage=?,last_error=NULL,skip_reason=?,updated_at=? WHERE id=? AND status='needs_agent'",
      );
      for (const task of unresolved) {
        const nextStatus: TaskStatus = "needs_manual";
        const nextStage = "manual";
        const reason = "no_visible_key_marker";
        const changed = update.run(
          nextStatus,
          nextStage,
          null,
          new Date().toISOString(),
          task.id,
        );
        if (Number(changed.changes) !== 1) continue;
        result.needsManual.push(task.keyPath);
        this.addEvent(sessionId, `task.${nextStatus}`, {
          taskId: task.id,
          keyPath: task.keyPath,
          stage: nextStage,
          origin: "system",
          reason,
        });
      }
    });
    return result;
  }

  addEvidence(taskId: string, evidence: CollectedEvidence): string {
    let id = `evidence_${randomUUID()}`;
    this.transaction(() => {
      const task = this.task(taskId);
      if (!task) throw new Error(`任务不存在：${taskId}`);
      if (evidence.key !== task.keyPath) {
        throw new Error(`Evidence key ${evidence.key} does not match task key ${task.keyPath}`);
      }
      const session = this.session(task.sessionId);
      if (!session || session.status !== "running") throw new Error(`会话已结束，不能写入截图证据：${task.sessionId}`);
      const existing = this.db.prepare(`
        SELECT id,source,screenshot_path,data_json,captured_at
        FROM evidence
        WHERE session_id=? AND key_path=?
        LIMIT 1
      `).get(task.sessionId, task.keyPath) as {
        id: string; source: string; screenshot_path: string;
        data_json: string; captured_at: string
      } | undefined;
      if (existing) {
        id = existing.id;
        // A Key has one evidence record per session. Keep the first successful screenshot; later sightings do not create duplicate captures.
      } else {
        this.db.prepare("INSERT INTO evidence(id,session_id,task_id,key_path,source,screenshot_path,screenshot_sha256,route,data_json,captured_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(id, task.sessionId, taskId, task.keyPath, evidence.source, evidence.screenshotPath, evidence.screenshotSha256, evidence.route, JSON.stringify(evidence), evidence.capturedAt);
      }
      const now = new Date().toISOString();
      this.db.prepare("UPDATE tasks SET status='captured',last_error=NULL,updated_at=? WHERE id=?").run(now, taskId);
      this.addEvent(task.sessionId, "task.captured", {
        taskId,
        evidenceId: id,
        keyPath: task.keyPath,
        stage: task.stage,
        source: evidence.source,
        origin: evidence.source,
      });
    });
    return id;
  }

  startManual(taskId: string): void {
    const result = this.db.prepare("UPDATE tasks SET status='needs_manual',stage='manual',last_error=NULL,updated_at=? WHERE id=? AND status IN ('pending','needs_manual','needs_agent','failed')")
      .run(new Date().toISOString(), taskId);
    if (!result.changes) throw new Error("任务已完成、正在执行或不存在，不能切换到手动采集");
    const task = this.task(taskId);
    if (task) this.addEvent(task.sessionId, "manual.listening", { taskId, keyPath: task.keyPath, stage: "manual", origin: "manual" });
  }

  /** Exports depend only on the immutable session snapshot. Evidence is
   * unique per session/key, so the hash and file come from one indexed join. */
  exportRows(sessionId: string, requested?: string[]) {
    if (!this.session(sessionId)) throw new Error(`会话不存在：${sessionId}`);
    const rows = this.db.prepare(`
      SELECT k.key_path,k.chinese,k.english,k.relative_file,k.json_path,t.status AS task_status,t.skip_reason,
             e.screenshot_path,e.screenshot_sha256
      FROM session_locale_keys k
      JOIN tasks t ON t.session_id=k.session_id AND t.key_path=k.key_path
      LEFT JOIN evidence e ON e.session_id=k.session_id AND e.task_id=t.id AND e.key_path=k.key_path
      WHERE k.session_id=? AND (? IS NULL OR k.key_path IN (SELECT value FROM json_each(?)))
      ORDER BY k.key_path
    `).all(sessionId, requested ? 1 : null, JSON.stringify(requested ?? [])) as Array<Record<string, unknown> & { key_path: string }>;
    validateSelection(requested, rows);
    return rows.map(row => ({
      keyPath: row.key_path,
      chinese: row.chinese as string,
      english: row.english as string | undefined,
      manualReason: row.task_status === "needs_manual" ? String(row.skip_reason ?? "no_visible_key_marker") : undefined,
      relativeFile: row.relative_file as string,
      jsonPath: parseJson<string[]>(row.json_path, row.key_path.split(".")),
      screenshotPath: row.screenshot_path as string | undefined,
      screenshotSha256: row.screenshot_sha256 as string | undefined,
    }));
  }

  localeCatalog(sessionId: string, englishRoot: string, requested?: string[]): Array<{ keyPath: string; chinese: string; english?: string; relativeFile: string; targetFile: string; jsonPath: string[]; screenshotPath?: string; screenshotSha256?: string; deprecated?: boolean; nonVisual?: boolean; deadKey?: boolean; manualReason?: string }> {
    const rows = this.exportRows(sessionId, requested);
    const resolvedEnglishRoot = resolve(englishRoot);
    let singleTargetFileName: string | undefined;
    const resolveSingleTargetName = (): string => {
      if (singleTargetFileName) return singleTargetFileName;
      for (const candidate of ["en-us.json", "en-US.json", "en_US.json", "en_us.json"]) {
        if (existsSync(join(resolvedEnglishRoot, candidate))) {
          singleTargetFileName = candidate;
          return candidate;
        }
      }
      singleTargetFileName = "en-us.json";
      return singleTargetFileName;
    };
    return rows.map(row => ({
      ...row,
      targetFile: join(resolvedEnglishRoot, /^zh[-_]cn\.json$/i.test(row.relativeFile) ? resolveSingleTargetName() : row.relativeFile),
    }));
  }

  taskByKey(sessionId: string, keyPath: string): StoredTask | undefined {
    const row = this.db.prepare("SELECT id FROM tasks WHERE session_id=? AND key_path=?").get(sessionId, keyPath) as { id: string } | undefined;
    return row ? this.task(row.id) : undefined;
  }

  listTasks(sessionId: string, statuses?: TaskStatus[], limit = 500): StoredTask[] {
    const bounded = Math.max(1, Math.min(limit, 2_000));
    const rows = statuses?.length
      ? this.db.prepare(`
          SELECT t.*,k.chinese,k.relative_file,s.project_id
          FROM tasks t JOIN sessions s ON s.id=t.session_id
          JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
          WHERE t.session_id=? AND t.status IN (${statuses.map(() => "?").join(",")})
          ORDER BY t.updated_at,t.key_path LIMIT ?
        `).all(sessionId, ...statuses, bounded)
      : this.db.prepare(`
          SELECT t.*,k.chinese,k.relative_file,s.project_id
          FROM tasks t JOIN sessions s ON s.id=t.session_id
          JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
          WHERE t.session_id=? ORDER BY t.updated_at,t.key_path LIMIT ?
        `).all(sessionId, bounded);
    return this.hydrateTasks(rows as Array<Record<string, unknown>>);
  }

  /**
   * Every task with the given statuses, fully hydrated, walked with the
   * key_path cursor so results are complete regardless of the interactive
   * LIMIT caps. The route-grouping pass needs route hints (derived from
   * occurrences), so it must use this instead of the truncated listTasks.
   */
  listAllTasks(sessionId: string, statuses?: TaskStatus[]): StoredTask[] {
    const tasks: StoredTask[] = [];
    let afterKey: string | undefined;
    for (;;) {
      const page = this.taskPage(sessionId, statuses, afterKey, 500);
      tasks.push(...page.items);
      if (!page.hasMore) break;
      afterKey = page.nextAfterKey ?? undefined;
    }
    return tasks;
  }

  /**
   * Every task with the given statuses as a lightweight row (no occurrence
   * hydration), walked with the same cursor. The sweep passes only join by
   * key path and mark by id, so loading occurrences for thousands of tasks
   * per scroll step would be pure overhead.
   */
  listTaskSummaries(sessionId: string, statuses: TaskStatus[]): Array<Pick<StoredTask, "id" | "keyPath" | "status" | "chinese">> {
    const summaries: Array<Pick<StoredTask, "id" | "keyPath" | "status" | "chinese">> = [];
    let afterKey: string | undefined;
    for (;;) {
      const statusClause = statuses.length ? ` AND t.status IN (${statuses.map(() => "?").join(",")})` : "";
      const cursorClause = afterKey ? " AND t.key_path>?" : "";
      const parameters: Array<string | number> = [sessionId, ...statuses];
      if (afterKey) parameters.push(afterKey);
      parameters.push(501);
      const rows = this.db.prepare(`
        SELECT t.id,t.key_path,t.status,k.chinese
        FROM tasks t
        JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
        WHERE t.session_id=?${statusClause}${cursorClause}
        ORDER BY t.key_path
        LIMIT ?
      `).all(...parameters) as Array<{ id: string; key_path: string; status: string; chinese: string }>;
      const hasMore = rows.length > 500;
      const pageRows = hasMore ? rows.slice(0, 500) : rows;
      for (const row of pageRows) {
        summaries.push({ id: row.id, keyPath: row.key_path, status: row.status as TaskStatus, chinese: row.chinese });
      }
      if (!hasMore) break;
      afterKey = pageRows.at(-1)?.key_path;
    }
    return summaries;
  }

  taskPage(sessionId: string, statuses?: TaskStatus[], afterKey?: string, limit = 500): TaskPage {
    const bounded = Math.max(1, Math.min(Math.trunc(limit), 500));
    const statusClause = statuses?.length ? ` AND t.status IN (${statuses.map(() => "?").join(",")})` : "";
    const cursorClause = afterKey ? " AND t.key_path>?" : "";
    const parameters: Array<string | number> = [sessionId, ...(statuses ?? [])];
    if (afterKey) parameters.push(afterKey);
    parameters.push(bounded + 1);
    const rows = this.db.prepare(`
      SELECT t.*,k.chinese,k.relative_file,s.project_id
      FROM tasks t JOIN sessions s ON s.id=t.session_id
      JOIN session_locale_keys k ON k.session_id=t.session_id AND k.key_path=t.key_path
      WHERE t.session_id=?${statusClause}${cursorClause}
      ORDER BY t.key_path
      LIMIT ?
    `).all(...parameters) as Array<Record<string, unknown>>;
    const hasMore = rows.length > bounded;
    const pageRows = hasMore ? rows.slice(0, bounded) : rows;
    const items = this.hydrateTasks(pageRows);
    return {
      items,
      nextAfterKey: hasMore ? String(pageRows.at(-1)?.key_path ?? "") || null : null,
      hasMore,
    };
  }

  listEvidence(sessionId: string, limit = 500): Array<Record<string, unknown>> {
    return (this.db.prepare("SELECT id,task_id,key_path,source,screenshot_path,screenshot_sha256,route,data_json,captured_at FROM evidence WHERE session_id=? ORDER BY captured_at DESC LIMIT ?").all(sessionId, Math.max(1, Math.min(limit, 2_000))) as Array<Record<string, unknown>>)
      .map((row) => ({ ...row, data: parseJson(row.data_json, {}) }));
  }

  evidence(evidenceId: string): Record<string, unknown> | undefined {
    return this.db.prepare("SELECT id,session_id,task_id,key_path,source,screenshot_path,screenshot_sha256,route,data_json,captured_at FROM evidence WHERE id=?").get(evidenceId) as Record<string, unknown> | undefined;
  }

  events(sessionId: string, after = 0): StoredEvent[] {
    return this.eventPage(sessionId, after, 200).items;
  }

  eventPage(sessionId: string, after = 0, limit = 200): EventPage {
    const bounded = Math.max(1, Math.min(Math.trunc(limit), 500));
    const rows = this.db.prepare("SELECT id,type,data_json,created_at FROM events WHERE session_id=? AND id>? ORDER BY id LIMIT ?")
      .all(sessionId, after, bounded + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > bounded;
    const pageRows = hasMore ? rows.slice(0, bounded) : rows;
    const items = pageRows.map(hydrateEvent);
    return {
      items,
      nextAfter: items.at(-1)?.id ?? after,
      hasMore,
    };
  }
}
