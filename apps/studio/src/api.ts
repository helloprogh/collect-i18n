export interface SessionStatus {
  id: string;
  artifacts?: { root: string; manifest: string; exportsDir: string };
  project_root: string;
  status: string;
  base_url: string;
  service_url: string;
  counts: Record<string, number> & { total: number; captured: number; needs_agent: number; needs_manual: number; failed: number; pending: number };
  screenshotCount: number;
  uniqueScreenshotCount: number;
  duplicateEvidenceCount: number;
  evidenceCount: number;
  capturedKeyCount: number;
  historicalEvidenceCount: number;
  duplicateHashCount: number;
  coveragePercent: number;
  manualPercent: number;
  exportReady: boolean;
  current?: { key_path: string; stage: string; status: string; last_error?: string };
  automatic: {
    phase: "running" | "complete";
    processed: number;
    total: number;
    percent: number;
    captured: number;
    deferred: number;
    failed: number;
    currentKey?: string;
  };
}

export interface Task {
  id: string;
  sessionId: string;
  keyPath: string;
  status: string;
  stage: string;
  chinese: string;
  relativeFile: string;
  routeHints: Array<{ path?: string; confidence?: number; source?: string }>;
  actionHints: Array<{ kind?: string; label?: string; selector?: string; confidence?: number }>;
  attempts: number;
  lastError?: string;
  plan?: Record<string, unknown>;
}

export interface SessionEvent {
  id: number;
  type: string;
  created_at: string;
  origin?: "system" | "deterministic" | "agent" | "manual" | "unknown";
  data: {
    taskId?: string;
    keyPath?: string;
    error?: string;
    stage?: "deterministic" | "agent" | "manual";
    source?: string;
    [key: string]: unknown;
  };
}

export interface Evidence {
  id: string;
  task_id: string;
  key_path: string;
  source: string;
  route: string;
  captured_at: string;
}

export interface ImportIssue { code: string; keyPath?: string; row?: number; message: string; fatal: boolean }
export interface ImportReport {
  previewId: string;
  uploadId: string;
  reportPath: string;
  backupFiles: string[];
  targetFiles: string[];
  changes: { row: number; keyPath: string; chinese: string; previousEnglish?: string; english: string; targetFile: string }[];
  totalRows: number;
  translatedRows: number;
  addedRows: number;
  updatedRows: number;
  alreadyCurrentRows: number;
  unchangedRows: number;
  canApply: boolean;
  applied: boolean;
  issues: ImportIssue[];
  writtenFiles: string[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object") throw new Error("本地服务返回了无法识别的数据");
  const envelope = payload as { ok?: boolean; data?: T; error?: { message?: string } };
  if (!response.ok || envelope.ok !== true) throw new Error(envelope.error?.message ?? `请求失败：${response.status}`);
  if (!("data" in envelope)) throw new Error("本地服务响应缺少 data 字段");
  return envelope.data as T;
}

const EVENT_PAGE_SIZE = 200;

interface TaskPage {
  items: Task[];
  nextAfterKey: string | null;
  hasMore: boolean;
}

interface EventPage {
  items: SessionEvent[];
  nextAfter: number;
  hasMore: boolean;
}

async function tasks(session: string): Promise<Task[]> {
  const collected: Task[] = [];
  let afterKey = "";
  for (;;) {
    const query = `/api/tasks?session=${encodeURIComponent(session)}&limit=250${afterKey ? `&afterKey=${encodeURIComponent(afterKey)}` : ""}`;
    const page = await request<unknown>(query);
    if (Array.isArray(page)) {
      // Compatibility with services released before cursor pagination.
      return request<Task[]>(`/api/tasks?session=${encodeURIComponent(session)}&limit=2000`);
    }
    if (!page || typeof page !== "object" || !Array.isArray((page as TaskPage).items)) throw new Error("本地服务返回了无效任务列表");
    const typed = page as TaskPage;
    collected.push(...typed.items);
    if (!typed.hasMore) return collected;
    if (!typed.nextAfterKey || typed.nextAfterKey <= afterKey) throw new Error("本地服务任务游标无效");
    afterKey = typed.nextAfterKey;
  }
}

async function events(session: string, after = 0): Promise<SessionEvent[]> {
  const collected: SessionEvent[] = [];
  let cursor = after;
  for (;;) {
    const page = await request<unknown>(`/api/events?session=${encodeURIComponent(session)}&after=${cursor}&limit=500`);
    const legacy = Array.isArray(page);
    const batch = legacy ? page as SessionEvent[] : (page as EventPage | undefined)?.items;
    if (!Array.isArray(batch)) throw new Error("本地服务返回了无效事件列表");
    if (!batch.length) return collected;
    collected.push(...batch);
    const nextCursor = legacy ? batch.at(-1)?.id : (page as EventPage).nextAfter;
    if (typeof nextCursor !== "number" || nextCursor <= cursor) throw new Error("本地服务事件游标无效");
    cursor = nextCursor;
    const hasMore = legacy ? batch.length >= EVENT_PAGE_SIZE : (page as EventPage).hasMore;
    if (!hasMore) return collected;
  }
}

export interface ManualAction {
  type: "hover" | "click";
  selector: string;
}

export const MAX_MANUAL_MOCKS = 30;

interface MockDraft {
  id: string;
  url: string;
  method: string;
  status: number;
  body: string;
  query?: string;
  requestBody?: string;
  optional?: boolean;
}

function mockJson(id: string, label: string, value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${id} 的${label}不是有效的 JSON，请检查引号和逗号`);
  }
}

function mockCondition(id: string, label: string, value?: string) {
  if (!value?.trim()) return;
  const fields = mockJson(id, label, value);
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    throw new Error(`${id} 的${label}必须是 JSON 对象`);
  }
  return fields as Record<string, unknown>;
}

export function parseManualMocks(rules: MockDraft[]) {
  if (rules.length > MAX_MANUAL_MOCKS) throw new Error(`最多添加 ${MAX_MANUAL_MOCKS} 条 Mock 规则`);
  return rules.map(rule => {
    const url = rule.url.trim();
    if (!url) throw new Error(`请填写 ${rule.id} 的接口路径`);
    if (!Number.isInteger(rule.status) || rule.status < 100 || rule.status > 599) {
      throw new Error(`请为 ${rule.id} 填写 100 到 599 之间的 HTTP 状态码`);
    }
    const query = mockCondition(rule.id, "查询参数", rule.query);
    if (query && Object.values(query).some(value => typeof value !== "string")) {
      throw new Error(`${rule.id} 的查询参数值必须都是字符串，数字也要加双引号`);
    }
    const requestBody = mockCondition(rule.id, "请求体条件", rule.requestBody);
    return {
      id: rule.id, url, method: rule.method, status: rule.status,
      body: rule.body.trim() ? mockJson(rule.id, "响应体", rule.body) : {},
      ...(query && { query }),
      ...(requestBody && { requestBody }),
      ...(rule.optional && { optional: true }),
    };
  });
}

async function manualCapture(
  target: { sessionId: string; keyPath: string; route?: string; mocks?: unknown[] },
  actions: ManualAction[],
  explore = false,
) {
  const { sessionId, keyPath, route, mocks } = target;
  const steps = actions.map(({ type, selector }) => ({ type, locator: { kind: "css", value: selector.trim() } }));
  if (steps.some(step => !step.locator.value)) throw new Error("请填写每个操作的 CSS 选择器");
  // Even a first-load mock needs the bounded plan's hit checks and diagnostics.
  const usePlan = steps.length > 0 || Boolean(mocks?.length);
  const plan = {
    version: 1, targetKey: keyPath, route, mocks,
    steps: steps.length ? steps : explore ? [{ type: "explore" }] : [{ type: "waitForKey", key: keyPath, timeoutMs: 10_000 }],
  };
  return request<{ captured?: boolean; listening?: boolean }>(usePlan ? "/api/manual/capture" : "/api/manual/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(usePlan ? { sessionId, keyPath, plan } : target),
  });
}

export const api = {
  health: async () => {
    const data = await request<unknown>("/api/health");
    if (!data || typeof data !== "object" || typeof (data as { sessionId?: unknown }).sessionId !== "string" || !(data as { sessionId: string }).sessionId) {
      throw new Error("本地服务没有返回有效的 sessionId");
    }
    return data as { sessionId: string };
  },
  status: (session: string) => request<SessionStatus>(`/api/status?session=${encodeURIComponent(session)}`),
  tasks,
  evidence: (session: string) => request<Evidence[]>(`/api/evidence?session=${encodeURIComponent(session)}&limit=2000`),
  events,
  manualCapture,
  importWorkbook: (session: string, file: File, preview?: ImportReport) => {
    const query = new URLSearchParams({ session, apply: String(Boolean(preview)) });
    if (preview) {
      query.set("previewId", preview.previewId);
      query.set("uploadId", preview.uploadId);
    }
    return request<ImportReport>(`/api/import-upload?${query}`, { method: "POST", body: preview ? undefined : file });
  },
};
