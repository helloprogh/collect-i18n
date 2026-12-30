<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElNotification } from "element-plus";
import { Camera, Checked, Connection, DataAnalysis, Download, Files, Monitor, Refresh, UploadFilled, User } from "@element-plus/icons-vue";
import { api, MAX_MANUAL_MOCKS, parseManualMocks, type Evidence, type ImportReport, type ManualAction, type SessionEvent, type SessionStatus, type Task } from "./api";

type Page = "overview" | "agent" | "manual" | "evidence" | "excel";
const page = ref<Page>("overview");
const sessionId = ref("");
const status = ref<SessionStatus>();
const tasks = ref<Task[]>([]);
const evidence = ref<Evidence[]>([]);
const events = ref<SessionEvent[]>([]);
const selectedTask = ref<Task>();
const selectedRoute = ref("");
const listeningKey = ref("");
const manualActions = ref<ManualAction[]>([]);
const submittingManual = ref(false);
const loading = ref(false);
const importFile = ref<File>();
const importReport = ref<ImportReport>();
const applying = ref(false);
const issuePage = ref(1);
const changePage = ref(1);
const reportPageSize = 20;
const canWrite = computed(() => {
  const report = importReport.value;
  return report?.canApply && !report.applied && report.translatedRows > 0 && Boolean(report.previewId && report.uploadId);
});
const reportTitle = computed(() => {
  const report = importReport.value;
  if (report?.applied) return "已写入英文语言包";
  if (!report?.canApply) return "请先修正以下问题";
  return report.translatedRows ? "请核对即将写入的译文" : "没有需要写入的译文";
});
const mockEnabled = ref(false);
const autoExplore = ref(true);
let nextMockId = 1;
function newMock() {
  return {
    id: `mock-${nextMockId++}`, url: "", method: "GET", status: 200, body: "",
    query: "", requestBody: "", optional: false,
  };
}
const mocks = ref([newMock()]);
const manualQuery = ref("");
const evidenceQuery = ref("");
const evidencePage = ref(1);
const EVIDENCE_PAGE_SIZE = 60;
let timer: number | undefined;
let refreshing = false;
let lastStatusSignature = "";
let lastEvidenceCount = -1;

const completion = computed(() => {
  const counts = status.value?.counts;
  return counts?.total ? Math.round((counts.captured / counts.total) * 100) : 0;
});
const remaining = computed(() => Math.max(0, (status.value?.counts.total ?? 0) - (status.value?.counts.captured ?? 0)));
const automatic = computed(() => status.value?.automatic ?? {
  phase: "running" as const,
  processed: 0,
  total: status.value?.counts.total ?? 0,
  percent: 0,
  captured: 0,
  deferred: 0,
  failed: 0,
  currentKey: undefined,
});
const manualQueue = computed(() => tasks.value.filter((task) => ["needs_manual", "failed"].includes(task.status)));
const filteredManualQueue = computed(() => {
  const needle = manualQuery.value.trim().toLowerCase();
  if (!needle) return manualQueue.value;
  return manualQueue.value.filter((task) =>
    task.keyPath.toLowerCase().includes(needle) ||
    task.chinese.toLowerCase().includes(needle) ||
    task.relativeFile.toLowerCase().includes(needle),
  );
});
const filteredEvidence = computed(() => {
  const needle = evidenceQuery.value.trim().toLowerCase();
  if (!needle) return evidence.value;
  return evidence.value.filter((item) =>
    item.key_path.toLowerCase().includes(needle) ||
    item.route.toLowerCase().includes(needle) ||
    item.source.toLowerCase().includes(needle),
  );
});
const pagedEvidence = computed(() => {
  const start = (evidencePage.value - 1) * EVIDENCE_PAGE_SIZE;
  return filteredEvidence.value.slice(start, start + EVIDENCE_PAGE_SIZE);
});
const agentTasks = computed(() => tasks.value.filter((task) => task.status === "needs_agent" || task.stage === "agent" || task.plan));
const currentAgentTask = computed(() => agentTasks.value.find((task) => task.status === "running"));
const nextAgentTask = computed(() => tasks.value.find((task) => task.status === "needs_agent"));
const plannedAgentTask = computed(() => {
  const preferred = [currentAgentTask.value, nextAgentTask.value];
  return preferred.find((task) => task?.plan) ?? [...agentTasks.value].reverse().find((task) => task.plan);
});
const triggerPlanJson = computed(() => plannedAgentTask.value?.plan ? JSON.stringify(plannedAgentTask.value.plan, null, 2) : "");
const evidenceSources = computed(() => {
  const result = new Map<string, string>();
  // Evidence is returned newest first. Preserve the latest source for each task.
  for (const item of evidence.value) if (!result.has(item.task_id)) result.set(item.task_id, item.source);
  return result;
});
const agentEvents = computed(() => events.value
  .filter((event) => {
    if (event.origin) return event.origin === "agent";
    if (event.type.startsWith("agent.")) return true;
    if (event.type !== "task.captured" || typeof event.data.taskId !== "string") return false;
    return evidenceSources.value.get(event.data.taskId) === "agent";
  })
  .sort((left, right) => right.id - left.id)
  .slice(0, 20));
const hasAgentConsumption = computed(() => events.value.some((event) => event.origin === "agent" || event.type.startsWith("agent.")));
const agentAttemptCount = computed(() => agentTasks.value.reduce((total, task) => total + task.attempts, 0));

function suggestedRoute(task?: Task) {
  return task?.routeHints.find((hint) => hint.path)?.path ?? "暂无可靠路由建议";
}

function eventTitle(type: string) {
  const labels: Record<string, string> = {
    "agent.plan_saved": "Agent Skill 已保存 TriggerPlan",
    "agent.plan_submitted": "TriggerPlan 已提交执行",
    "task.running": "任务开始执行",
    "task.captured": "截图证据已保存",
    "task.needs_agent": "任务退回 Agent 队列",
    "task.needs_manual": "任务转入人工兜底",
    "task.failed": "任务执行失败",
  };
  return labels[type] ?? type;
}

async function refresh(silent = false, forceDetails = false) {
  if (!sessionId.value || refreshing) return;
  refreshing = true;
  if (!silent) loading.value = true;
  try {
    const nextStatus = await api.status(sessionId.value);
    const nextSignature = JSON.stringify({
      status: nextStatus.status,
      counts: nextStatus.counts,
      evidenceCount: nextStatus.evidenceCount,
      phase: nextStatus.automatic?.phase,
      current: nextStatus.current?.key_path,
    });
    const statusChanged = nextSignature !== lastStatusSignature;
    const evidenceChanged = nextStatus.evidenceCount !== lastEvidenceCount;

    const needTasks = (page.value === "agent" || page.value === "manual") && (forceDetails || statusChanged || tasks.value.length === 0);
    const needEvidence = (page.value === "evidence" || page.value === "agent") && (forceDetails || evidenceChanged || evidence.value.length === 0);
    const needEvents = page.value === "agent" && (forceDetails || statusChanged || events.value.length === 0);

    const eventCursor = events.value.at(-1)?.id ?? 0;
    const [nextTasks, nextEvidence, nextEvents] = await Promise.all([
      needTasks ? api.tasks(sessionId.value) : Promise.resolve(undefined),
      needEvidence ? api.evidence(sessionId.value) : Promise.resolve(undefined),
      needEvents ? api.events(sessionId.value, eventCursor) : Promise.resolve(undefined),
    ]);

    if (nextTasks) {
      if (nextTasks.length !== nextStatus.counts.total) {
        // A page-size mismatch between the counts and the task listing is a
        // display gap, not a fault: degrading keeps the workbench usable while
        // the console warning shows exactly what the server did not send.
        console.warn(
          `[collect-i18n] 任务列表不完整：服务端报告 ${nextStatus.counts.total} 个，工作台只收到 ${nextTasks.length} 个`,
        );
      }
      tasks.value = nextTasks;
    }
    if (nextEvidence) {
      evidence.value = nextEvidence;
      lastEvidenceCount = nextStatus.evidenceCount;
    }
    if (nextEvents?.length) {
      const merged = new Map(events.value.map((event) => [event.id, event]));
      for (const event of nextEvents) merged.set(event.id, event);
      events.value = [...merged.values()].sort((left, right) => left.id - right.id);
    }

    const previousCaptured = status.value?.counts.captured ?? 0;
    status.value = nextStatus;
    lastStatusSignature = nextSignature;
    if (nextTasks && selectedTask.value) {
      selectedTask.value = nextTasks.find(task => task.id === selectedTask.value?.id && task.status !== "captured");
    }
    const listenerCaptured = listeningKey.value && nextTasks?.some(task => task.keyPath === listeningKey.value && task.status === "captured");
    if (listenerCaptured) listeningKey.value = "";
    if (listenerCaptured || (!submittingManual.value && previousCaptured > 0 && nextStatus.counts.captured > previousCaptured)) {
      ElNotification({ title: "已捕获目标词条", message: "系统已自动标记并保存截图。", type: "success" });
    }
    if (!selectedTask.value && manualQueue.value.length) chooseTask(manualQueue.value[0]!);
  } catch (error) {
    if (!silent) ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    loading.value = false;
    refreshing = false;
  }
}

function chooseTask(task: Task) {
  if (selectedTask.value?.id !== task.id) {
    manualActions.value = [];
    mockEnabled.value = false;
    autoExplore.value = true;
    nextMockId = 1;
    mocks.value = [newMock()];
  }
  selectedTask.value = task;
  selectedRoute.value = task.routeHints.find((hint) => hint.path)?.path ?? "";
}

async function captureManual() {
  if (!selectedTask.value || submittingManual.value) return;
  const keyPath = selectedTask.value.keyPath;
  submittingManual.value = true;
  try {
    const parsedMocks = mockEnabled.value ? parseManualMocks(mocks.value) : [];
    const result = await api.manualCapture({
      sessionId: sessionId.value, keyPath, route: selectedRoute.value || undefined, mocks: parsedMocks,
    }, manualActions.value, mockEnabled.value && autoExplore.value);
    listeningKey.value = result.listening ? keyPath : "";
    if (result.listening) ElMessage.success("已在后台监听，目标出现后会自动截图");
    else if (result.captured) ElMessage.success("已保存目标词条截图");
    await refresh(true, true);
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : String(error)); }
  finally { submittingManual.value = false; }
}

function chooseImport(files?: FileList | null) {
  if (applying.value || !files?.length) return;
  importFile.value = undefined;
  importReport.value = undefined;
  const file = files[0];
  if (files.length !== 1 || !file || !/\.xlsx$/i.test(file.name)) {
    ElMessage.warning("请选择一份 .xlsx 格式的回稿");
    return;
  }
  if (!file.size || file.size > 100 * 1024 * 1024) {
    ElMessage.warning(file.size ? "回稿大小不能超过 100 MiB" : "回稿文件为空");
    return;
  }
  importFile.value = file;
}

function pickFile(event: Event) {
  const input = event.target as HTMLInputElement;
  chooseImport(input.files);
  input.value = "";
}

function relativeTarget(file: string) {
  const root = status.value?.project_root.replaceAll("\\", "/").replace(/\/$/, "");
  const path = file.replaceAll("\\", "/");
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : file;
}

async function runImport(apply: boolean) {
  const file = importFile.value;
  const session = sessionId.value;
  if (!file) return ElMessage.warning("请先选择回稿 Excel");
  if (applying.value || (apply && !canWrite.value)) return;
  const preview = apply ? importReport.value : undefined;
  importReport.value = undefined;
  applying.value = true;
  try {
    const report = await api.importWorkbook(session, file, preview);
    if (file !== importFile.value || session !== sessionId.value) return;
    importReport.value = report;
    issuePage.value = 1;
    changePage.value = 1;
    if (apply && importReport.value.applied) ElMessage.success(`已写入 ${importReport.value.writtenFiles.length} 个语言包文件`);
    else if (importReport.value.canApply) ElMessage.success(reportTitle.value);
    else ElMessage.error("校验未通过，请先处理下方问题");
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : String(error)); }
  finally { applying.value = false; }
}

const exportUrl = computed(() => `/api/export-file?session=${encodeURIComponent(sessionId.value)}`);

watch(evidenceQuery, () => { evidencePage.value = 1; });
watch(sessionId, () => { importReport.value = undefined; importFile.value = undefined; });
watch(page, () => void refresh(true, true));
onMounted(async () => {
  try { sessionId.value = (await api.health()).sessionId; await refresh(false, true); timer = window.setInterval(() => void refresh(true), 1000); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : String(error)); }
});
onBeforeUnmount(() => timer && clearInterval(timer));
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand"><span class="brand-mark"><Connection /></span><div><strong>Collect I18n</strong><small>翻译截图工作台</small></div></div>
      <nav>
        <button :class="{ active: page === 'overview' }" @click="page = 'overview'"><DataAnalysis />任务总览</button>
        <button :class="{ active: page === 'agent' }" @click="page = 'agent'"><Connection />Agent 处理<span v-if="status?.counts.needs_agent" class="badge agent-badge">{{ status.counts.needs_agent }}</span></button>
        <button :class="{ active: page === 'manual' }" @click="page = 'manual'"><User />人工兜底<span v-if="(status?.counts.needs_manual ?? 0) + (status?.counts.failed ?? 0)" class="badge">{{ (status?.counts.needs_manual ?? 0) + (status?.counts.failed ?? 0) }}</span></button>
        <button :class="{ active: page === 'evidence' }" @click="page = 'evidence'"><Camera />截图证据</button>
        <button :class="{ active: page === 'excel' }" @click="page = 'excel'"><Files />翻译交付</button>
      </nav>
      <div class="sidebar-foot"><span class="live-dot" />本地服务运行中<small>{{ sessionId.slice(0, 22) }}</small></div>
    </aside>

    <main class="content" v-loading="loading">
      <header class="topbar"><div><p class="eyebrow">{{ status?.project_root || '正在连接项目' }}</p><h1>{{ page === 'overview' ? '任务总览' : page === 'agent' ? 'Agent 处理' : page === 'manual' ? '人工兜底' : page === 'evidence' ? '截图证据' : '翻译交付' }}</h1></div><el-button :icon="Refresh" @click="refresh(false, true)">刷新</el-button></header>

      <template v-if="page === 'overview'">
        <section class="hero-card">
          <div><span class="section-kicker">采集进度</span><h2>已完成 {{ status?.counts.captured ?? 0 }} / {{ status?.counts.total ?? 0 }} 个词条</h2><p>静态分析先覆盖直接可达词条，Agent 处理复杂动作，最后只把无法自动完成的任务交给你。</p></div>
          <div class="progress-ring" :style="{ '--progress': `${completion * 3.6}deg` }"><strong>{{ completion }}%</strong><span>已留证</span></div>
        </section>
        <section class="panel automatic-progress-card">
          <div class="panel-title">
            <div>
              <span class="section-kicker">自动处理状态</span>
              <h3>{{ automatic.phase === "running" ? "正在建立可信截图证据" : "自动处理已完成" }}</h3>
            </div>
            <el-tag :type="automatic.phase === 'running' ? 'primary' : 'success'" effect="light">
              {{ automatic.processed }} / {{ automatic.total }}
            </el-tag>
          </div>
          <el-progress :percentage="Math.round(automatic.percent)" :stroke-width="10" />
          <div class="automatic-progress-meta">
            <span><small>可信截图</small><strong>{{ automatic.captured }}</strong></span>
            <span><small>转 Agent / 人工</small><strong>{{ automatic.deferred }}</strong></span>
            <span><small>失败</small><strong>{{ automatic.failed }}</strong></span>
            <span class="automatic-current">
              <small>当前词条</small>
              <code>{{ automatic.currentKey || (automatic.phase === "complete" ? "已处理完毕" : "正在准备页面") }}</code>
            </span>
          </div>
        </section>
        <section class="metric-grid">
          <article><span class="metric-icon blue"><Files /></span><div><small>词条总数</small><strong>{{ status?.counts.total ?? 0 }}</strong></div></article>
          <article><span class="metric-icon green"><Checked /></span><div><small>已生成截图</small><strong>{{ status?.counts.captured ?? 0 }}</strong></div></article>
          <article><span class="metric-icon amber"><Connection /></span><div><small>等待 Agent</small><strong>{{ status?.counts.needs_agent ?? 0 }}</strong></div></article>
          <article><span class="metric-icon violet"><User /></span><div><small>需要人工</small><strong>{{ status?.counts.needs_manual ?? 0 }}</strong></div></article>
        </section>
        <section class="panel pipeline"><div class="panel-title"><div><span class="section-kicker">三级处理流水线</span><h3>剩余 {{ remaining }} 个词条</h3></div></div>
          <div class="pipeline-row"><span class="stage done"><Monitor /></span><div><strong>确定性采集</strong><small>源码、路由与运行时身份直接验证</small></div><em>{{ status?.counts.pending ?? 0 }} 处理中</em></div>
          <div class="pipeline-row"><span class="stage agent"><Connection /></span><div><strong>Agent 触发计划</strong><small>只生成受限动作，不以模型判断代替证据</small></div><em>{{ status?.counts.needs_agent ?? 0 }} 待处理</em></div>
          <div class="pipeline-row"><span class="stage human"><User /></span><div><strong>人工兜底</strong><small>工具提示路径并监听 key，出现后自动截图</small></div><em>{{ status?.counts.needs_manual ?? 0 }} 待处理</em></div>
        </section>
      </template>

      <template v-else-if="page === 'agent'">
        <section class="agent-hero">
          <div>
            <span class="section-kicker">真实采集进度</span>
            <h2>{{ status?.counts.captured ?? 0 }} / {{ status?.counts.total ?? 0 }} 个词条已有截图证据</h2>
            <p>Studio 只展示任务、TriggerPlan 和服务事件；Agent Skill 在外部通过命令行领取并执行任务。</p>
          </div>
          <div class="agent-progress">
            <div class="agent-progress-track"><i :style="{ width: `${completion}%` }" /></div>
            <strong>{{ completion }}%</strong>
          </div>
          <div class="agent-stats">
            <span><small>等待 Agent</small><strong>{{ status?.counts.needs_agent ?? 0 }}</strong></span>
            <span><small>累计尝试</small><strong>{{ agentAttemptCount }}</strong></span>
            <span><small>转人工兜底</small><strong>{{ status?.counts.needs_manual ?? 0 }}</strong></span>
          </div>
        </section>

        <el-alert
          v-if="!hasAgentConsumption"
          class="agent-notice"
          title="尚未发现 Agent Skill 消费记录"
          description="当前外部 Skill 还没有保存或提交 TriggerPlan。工作台不会假装 Agent 正在自动运行；请由 Agent 使用软件命令行领取下一任务。"
          type="info"
          :closable="false"
          show-icon
        />

        <section class="agent-task-grid">
          <article class="panel agent-task-card">
            <div class="panel-title">
              <div><span class="section-kicker">当前 Agent 任务</span><h3>正在执行</h3></div>
              <el-tag v-if="currentAgentTask" type="primary" effect="light">运行中</el-tag>
            </div>
            <template v-if="currentAgentTask">
              <div class="agent-target"><strong>{{ currentAgentTask.chinese }}</strong><code>{{ currentAgentTask.keyPath }}</code></div>
              <dl class="agent-task-meta">
                <div><dt>源码</dt><dd>{{ currentAgentTask.relativeFile }}</dd></div>
                <div><dt>建议路由</dt><dd>{{ suggestedRoute(currentAgentTask) }}</dd></div>
                <div><dt>尝试次数</dt><dd>{{ currentAgentTask.attempts }}</dd></div>
              </dl>
              <el-alert v-if="currentAgentTask.lastError" :title="currentAgentTask.lastError" type="warning" :closable="false" show-icon />
            </template>
            <div v-else class="agent-empty-state"><Connection /><strong>当前没有 Agent 任务在执行</strong><p>这表示服务中不存在状态为 running 的 Agent 任务，不代表外部 Skill 正在后台工作。</p></div>
          </article>

          <article class="panel agent-task-card">
            <div class="panel-title">
              <div><span class="section-kicker">下一 Agent 任务</span><h3>等待 Skill 消费</h3></div>
              <el-tag v-if="nextAgentTask" type="warning" effect="light">待领取</el-tag>
            </div>
            <template v-if="nextAgentTask">
              <div class="agent-target"><strong>{{ nextAgentTask.chinese }}</strong><code>{{ nextAgentTask.keyPath }}</code></div>
              <dl class="agent-task-meta">
                <div><dt>源码</dt><dd>{{ nextAgentTask.relativeFile }}</dd></div>
                <div><dt>建议路由</dt><dd>{{ suggestedRoute(nextAgentTask) }}</dd></div>
                <div><dt>尝试次数</dt><dd>{{ nextAgentTask.attempts }}</dd></div>
              </dl>
              <el-alert v-if="nextAgentTask.lastError" :title="nextAgentTask.lastError" type="warning" :closable="false" show-icon />
            </template>
            <div v-else class="agent-empty-state"><Checked /><strong>没有等待 Agent 的任务</strong><p>任务可能已经生成证据，或已进入人工兜底队列。</p></div>
          </article>
        </section>

        <section class="agent-lower-grid">
          <article class="panel plan-panel">
            <div class="panel-title">
              <div><span class="section-kicker">受限执行协议</span><h3>已保存 TriggerPlan JSON</h3></div>
              <code v-if="plannedAgentTask">{{ plannedAgentTask.keyPath }}</code>
            </div>
            <pre v-if="triggerPlanJson"><code>{{ triggerPlanJson }}</code></pre>
            <div v-else class="agent-empty-state compact"><Files /><strong>尚未保存 TriggerPlan</strong><p>外部 Agent Skill 生成并通过 CLI 提交后，原始 JSON 会显示在这里。</p></div>
          </article>

          <article class="panel timeline-panel">
            <div class="panel-title">
              <div><span class="section-kicker">服务端真实记录</span><h3>最近 Agent 事件</h3></div>
              <span class="event-count">{{ agentEvents.length }} 条</span>
            </div>
            <ol v-if="agentEvents.length" class="event-timeline">
              <li v-for="event in agentEvents" :key="event.id">
                <i :class="{ success: event.type === 'task.captured', warning: event.type === 'task.needs_manual' || event.type === 'task.failed' }" />
                <div><strong>{{ eventTitle(event.type) }}</strong><code v-if="event.data.keyPath">{{ event.data.keyPath }}</code><p v-if="event.data.error">{{ event.data.error }}</p></div>
                <time>{{ new Date(event.created_at).toLocaleString() }}</time>
              </li>
            </ol>
            <div v-else class="agent-empty-state compact"><Connection /><strong>还没有 Agent 相关事件</strong><p>等待外部 Skill 首次保存 TriggerPlan 后，此处会按服务端时间显示处理轨迹。</p></div>
          </article>
        </section>
      </template>

      <template v-else-if="page === 'manual'">
        <div class="split-layout">
          <section class="panel queue"><div class="panel-title"><div><span class="section-kicker">待处理队列</span><h3>{{ filteredManualQueue.length }} / {{ manualQueue.length }} 个词条</h3></div></div>
            <div class="queue-filter"><el-input v-model="manualQuery" clearable placeholder="搜索 Key / 文案 / 文件" size="small" /></div>
            <button v-for="task in filteredManualQueue" :key="task.id" class="queue-item" :class="{ selected: selectedTask?.id === task.id }" @click="chooseTask(task)"><strong>{{ task.chinese }}</strong><code>{{ task.keyPath }}</code><span>{{ task.status === 'needs_manual' ? '人工' : task.status === 'failed' ? '失败' : 'Agent' }}</span></button>
            <el-empty v-if="!filteredManualQueue.length" description="没有匹配的待处理词条" />
          </section>
          <section v-if="selectedTask" class="panel task-detail">
            <div class="target-head"><div><span class="section-kicker">目标词条</span><h2>{{ selectedTask.chinese }}</h2><code>{{ selectedTask.keyPath }}</code></div><span class="listen-chip" :class="{ on: listeningKey === selectedTask.keyPath }"><i />{{ listeningKey === selectedTask.keyPath ? '正在监听' : '尚未监听' }}</span></div>
            <div class="info-grid"><label>源码文件<strong>{{ selectedTask.relativeFile }}</strong></label><label>已尝试次数<strong>{{ selectedTask.attempts }}</strong></label></div>
            <div class="field"><label>建议路由</label><el-input v-model="selectedRoute" placeholder="例如 /users/create" /></div>
            <div class="hints"><h4>操作提示</h4><p v-if="!selectedTask.actionHints.length">未找到可靠的操作提示。如需交互，请按页面实际操作顺序添加步骤。</p><ol v-else><li v-for="(hint, index) in selectedTask.actionHints" :key="index"><strong>{{ hint.kind }}</strong> {{ hint.label || hint.selector || '按界面提示操作' }}</li></ol></div>
            <div class="mock-box">
              <div class="mock-title">
                <div><h4>截图前操作</h4><p>在无头浏览器中按顺序执行。无需交互时可直接监听。</p></div>
                <el-button :disabled="manualActions.length >= 40" @click="manualActions.push({ type: 'click', selector: '' })">添加操作</el-button>
              </div>
              <div v-for="(action, index) in manualActions" :key="index" class="manual-step">
                <el-select v-model="action.type" :aria-label="`第 ${index + 1} 步操作`">
                  <el-option label="点击" value="click" /><el-option label="悬停" value="hover" />
                </el-select>
                <el-input v-model="action.selector" maxlength="500" :aria-label="`第 ${index + 1} 步选择器`" placeholder="CSS 选择器，如 #create" />
                <el-button text @click="manualActions.splice(index, 1)">移除</el-button>
              </div>
            </div>
            <div class="mock-box">
              <div class="mock-title">
                <div><h4>请求 Mock</h4><p>默认每条规则都必须命中。所有必需规则命中且目标词条可见后才会截图。</p></div>
                <el-switch v-model="mockEnabled" aria-label="启用请求 Mock" />
              </div>
              <template v-if="mockEnabled">
                <p class="mock-help">路径中 <code>*</code> 匹配单段，<code>**</code> 可跨多段。<code>/api/*?a=1</code> 允许其他查询参数。优先使用第一条匹配的规则。</p>
                <div v-for="(rule, index) in mocks" :key="rule.id" class="mock-rule">
                  <div class="mock-title">
                    <code>{{ rule.id }}</code>
                    <el-button text size="small" :disabled="mocks.length === 1" :aria-label="`移除 ${rule.id}`" @click="mocks.splice(index, 1)">移除</el-button>
                  </div>
                  <el-input v-model="rule.url" maxlength="1000" :aria-label="`${rule.id} 接口路径`" placeholder="接口路径，如 /api/orders" />
                  <el-select v-model="rule.method" :aria-label="`${rule.id} 请求方法`">
                    <el-option v-for="method in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']" :key="method" :label="method" :value="method" />
                  </el-select>
                  <el-input-number v-model="rule.status" :precision="0" :min="100" :max="599" :aria-label="`${rule.id} HTTP 状态码`" />
                  <el-input v-model="rule.body" type="textarea" :rows="3" :aria-label="`${rule.id} 响应体`" placeholder="JSON 响应体，留空返回 {}" />
                  <details class="mock-advanced">
                    <summary>
                      高级选项
                      <span v-if="rule.query.trim()">查询参数</span>
                      <span v-if="rule.requestBody.trim()">请求体条件</span>
                      <span v-if="rule.optional">辅助规则</span>
                    </summary>
                    <div class="mock-conditions">
                      <label>查询参数 · 值均为字符串
                        <el-input v-model="rule.query" type="textarea" :autosize="{ minRows: 1, maxRows: 5 }"
                          :aria-label="`${rule.id} 查询参数`" placeholder='{"page":"2","state":"active"}' />
                      </label>
                      <label>请求体条件 · 只填写需要匹配的 JSON 字段
                        <el-input v-model="rule.requestBody" type="textarea" :autosize="{ minRows: 2, maxRows: 8 }"
                          :aria-label="`${rule.id} 请求体条件`" placeholder='{"operationName":"OrderDetail","variables":{"id":42}}' />
                      </label>
                      <div class="mock-optional">
                        <el-switch v-model="rule.optional" size="small" :aria-label="`${rule.id} 辅助规则`" />
                        <span>设为辅助规则，未命中时也允许截图</span>
                      </div>
                    </div>
                  </details>
                </div>
                <div class="button-row">
                  <el-button :disabled="mocks.length >= MAX_MANUAL_MOCKS" @click="mocks.push(newMock())">添加规则（{{ mocks.length }}/{{ MAX_MANUAL_MOCKS }}）</el-button>
                </div>
                <el-checkbox v-if="!manualActions.length" v-model="autoExplore">应用 Mock 后自动探查弹窗、页签和画布</el-checkbox>
              </template>
            </div>
            <el-alert v-if="selectedTask.lastError" :title="selectedTask.lastError" type="warning" :closable="false" show-icon />
            <div class="action-bar">
              <el-button type="primary" size="large" :icon="manualActions.length || mockEnabled ? Camera : Monitor" :loading="submittingManual" @click="captureManual">
                {{ manualActions.length ? "执行操作并截图" : mockEnabled ? "应用 Mock 并截图" : "在后台监听该 Key" }}
              </el-button>
              <p>目标出现后会自动高亮并截图，无需打开项目窗口。</p>
            </div>
          </section>
          <section v-else class="panel empty-detail"><el-empty description="请选择一个待处理词条" /></section>
        </div>
      </template>

      <template v-else-if="page === 'evidence'">
        <div class="evidence-toolbar">
          <el-input v-model="evidenceQuery" clearable placeholder="筛选 Key Path / 路由 / 来源" style="max-width:340px" />
          <span class="event-count">共 {{ filteredEvidence.length }} 条证据</span>
        </div>
        <section class="evidence-grid"><article v-for="item in pagedEvidence" :key="item.id" class="evidence-card"><img loading="lazy" :src="`/api/artifact?id=${encodeURIComponent(item.id)}`" :alt="item.key_path" /><div><strong>{{ item.key_path }}</strong><p>{{ item.route }}</p><span>{{ item.source }} · {{ new Date(item.captured_at).toLocaleString() }}</span></div></article></section>
        <div v-if="filteredEvidence.length > EVIDENCE_PAGE_SIZE" class="evidence-pagination">
          <el-pagination v-model:current-page="evidencePage" :page-size="EVIDENCE_PAGE_SIZE" :total="filteredEvidence.length" layout="prev, pager, next" background />
        </div>
        <el-empty v-if="!filteredEvidence.length" description="尚未生成截图证据" />
      </template>

      <template v-else>
        <section class="excel-grid">
          <article class="panel delivery-card export-card">
            <span class="big-icon"><Download /></span>
            <h2>导出翻译任务</h2>
            <p>Excel 用于填写英文和回稿，不含截图。用 HTML 离线查看原图，可双击放大、框选或整列复制。</p>
            <ul>
              <li>共 {{ status?.counts.total ?? 0 }} 个词条，其中 {{ status?.capturedKeyCount ?? status?.counts.captured ?? 0 }} 个有截图</li>
              <li>Excel 每个词条一行，只有中文、英文和 Key Path 三列。英文初始值与中文相同</li>
              <li v-if="status?.historicalEvidenceCount">已保留 {{ status.historicalEvidenceCount }} 份不同界面状态的历史证据，HTML 中每个词条只使用最新截图</li>
              <li v-if="status?.duplicateHashCount">检测到 {{ status.duplicateHashCount }} 份重复哈希证据，请运行数据库维护</li>
            </ul>
            <div class="downloads">
              <el-button tag="a" download :href="exportUrl" type="primary" size="large" :icon="Download">下载回稿 Excel</el-button>
              <el-button tag="a" download :href="`${exportUrl}&format=html`" size="large" :icon="Download">下载截图 HTML</el-button>
            </div>
            <p v-if="status?.artifacts" class="artifact-path">本机会话目录 <code>{{ status.artifacts.root }}</code></p>
          </article>
          <article class="panel delivery-card">
            <span class="big-icon green"><UploadFilled /></span>
            <h2>导入翻译回稿</h2>
            <p>支持三列 Excel 和旧版四列回稿。先核对中文、占位符和现有英文，再备份并写入有变化的译文。</p>
            <label class="file-drop" @dragover.prevent @drop.prevent="chooseImport($event.dataTransfer?.files)">
              <UploadFilled /><strong :title="importFile?.name">{{ importFile?.name || '点击选择或拖入 .xlsx 回稿' }}</strong>
              <span>单份文件最多 100 MiB，仅在本机处理</span>
              <input type="file" accept=".xlsx" :disabled="applying" @change="pickFile" />
            </label>
            <div class="button-row">
              <el-button :loading="applying" :disabled="!importFile" @click="runImport(false)">预检回稿</el-button>
              <el-button type="primary" :disabled="!canWrite" :loading="applying" @click="runImport(true)">写入英文语言包</el-button>
            </div>
          </article>
        </section>
        <section v-if="importReport" class="panel import-report">
          <div class="panel-title">
            <div><span class="section-kicker">回稿检查结果</span><h3>{{ reportTitle }}</h3></div>
            <el-tag :type="importReport.canApply ? 'success' : 'danger'">
              {{ importReport.applied ? '已写入' : '涉及' }} {{ importReport.targetFiles.length }} 个英文文件
            </el-tag>
          </div>
          <div class="report-metrics">
            <span>总行数<strong>{{ importReport.totalRows }}</strong></span>
            <span>新增<strong>{{ importReport.addedRows }}</strong></span>
            <span>修改<strong>{{ importReport.updatedRows }}</strong></span>
            <span>已一致<strong>{{ importReport.alreadyCurrentRows }}</strong></span>
            <span>空白或同中文<strong>{{ importReport.unchangedRows - importReport.alreadyCurrentRows }}</strong></span>
            <span>问题<strong>{{ importReport.issues.length }}</strong></span>
          </div>
          <template v-if="importReport.issues.length">
            <el-table :data="importReport.issues.slice((issuePage - 1) * reportPageSize, issuePage * reportPageSize)">
              <el-table-column prop="row" label="行" width="80" />
              <el-table-column prop="keyPath" label="Key Path" min-width="230" />
              <el-table-column prop="message" label="问题" min-width="340" />
              <el-table-column label="影响" width="110">
                <template #default="{ row }"><el-tag :type="row.fatal ? 'danger' : 'warning'">{{ row.fatal ? '阻止导入' : '提醒' }}</el-tag></template>
              </el-table-column>
            </el-table>
            <el-pagination v-model:current-page="issuePage" hide-on-single-page :page-size="reportPageSize" :total="importReport.issues.length" layout="prev, pager, next" />
          </template>
          <template v-if="importReport.changes.length">
            <h4>译文差异</h4>
            <el-table :data="importReport.changes.slice((changePage - 1) * reportPageSize, changePage * reportPageSize)">
              <el-table-column prop="row" label="行" width="70" />
              <el-table-column prop="keyPath" label="Key Path" min-width="180" />
              <el-table-column prop="chinese" label="中文" min-width="160" />
              <el-table-column label="原英文" min-width="170">
                <template #default="{ row }"><el-tag v-if="row.previousEnglish === undefined" type="success">新增</el-tag><span v-else>{{ row.previousEnglish }}</span></template>
              </el-table-column>
              <el-table-column prop="english" label="回稿英文" min-width="180" />
              <el-table-column label="目标文件" min-width="200">
                <template #default="{ row }"><span :title="row.targetFile">{{ relativeTarget(row.targetFile) }}</span></template>
              </el-table-column>
            </el-table>
            <el-pagination v-model:current-page="changePage" hide-on-single-page :page-size="reportPageSize" :total="importReport.changes.length" layout="prev, pager, next" />
          </template>
          <p class="artifact-path">完整报告 <code>{{ importReport.reportPath }}</code></p>
          <details v-if="importReport.backupFiles.length" class="artifact-path">
            <summary>原文件备份（{{ importReport.backupFiles.length }}）</summary>
            <code v-for="file in importReport.backupFiles" :key="file">{{ file }}</code>
          </details>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.queue-filter{padding:0 10px 10px}.evidence-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}.evidence-pagination{display:flex;justify-content:center;margin-top:24px}.automatic-progress-card{margin:18px 0}.automatic-progress-meta{display:grid;grid-template-columns:120px 150px 90px minmax(220px,1fr);gap:12px;margin-top:16px}.automatic-progress-meta span{display:flex;flex-direction:column;gap:4px;padding:10px 12px;background:#f8fafc;border-radius:9px}.automatic-progress-meta small{color:#667085;font-size:11px}.automatic-progress-meta strong{font-size:18px;color:#344054}.automatic-progress-meta code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#2563eb;font-size:12px}.badge.agent-badge{background:#2563eb}.agent-hero{display:grid;grid-template-columns:minmax(0,1fr) 200px auto;align-items:center;gap:28px;background:linear-gradient(118deg,#14213d,#1d3557 58%,#274c77);border-radius:18px;padding:28px 32px;color:#fff;box-shadow:0 16px 40px #1d35572b}.agent-hero .section-kicker{color:#a9c9ef}.agent-hero h2{margin:7px 0;font-size:25px}.agent-hero p{margin:0;color:#cbdcf1;line-height:1.65;font-size:13px}.agent-progress{display:grid;grid-template-columns:1fr 46px;align-items:center;gap:10px}.agent-progress-track{height:9px;background:#ffffff25;border-radius:20px;overflow:hidden}.agent-progress-track i{display:block;height:100%;background:linear-gradient(90deg,#60a5fa,#5eead4);border-radius:inherit;transition:width .3s}.agent-progress strong{font-size:14px}.agent-stats{display:flex;gap:9px}.agent-stats span{min-width:84px;padding:10px 12px;background:#ffffff12;border:1px solid #ffffff18;border-radius:10px;display:flex;flex-direction:column}.agent-stats small{color:#bcd0e8;font-size:11px}.agent-stats strong{font-size:20px;margin-top:3px}.agent-notice{margin:18px 0}.agent-task-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:18px 0}.agent-task-card{min-height:306px}.agent-target{display:flex;flex-direction:column;gap:7px;padding:15px 16px;background:#f4f7fb;border-radius:11px;border-left:4px solid #3b82f6}.agent-target strong{font-size:20px;color:#172033}.agent-target code{color:#475467;font-size:12px;overflow-wrap:anywhere}.agent-task-meta{margin:17px 0;display:grid;grid-template-columns:1.5fr 1fr 90px;gap:9px}.agent-task-meta div{background:#f8fafc;border-radius:9px;padding:11px 12px;min-width:0}.agent-task-meta dt{color:#667085;font-size:11px;margin-bottom:5px}.agent-task-meta dd{margin:0;color:#344054;font-weight:600;font-size:12px;overflow-wrap:anywhere}.agent-empty-state{height:205px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#667085}.agent-empty-state svg{width:32px;color:#98a2b3;margin-bottom:9px}.agent-empty-state strong{color:#475467}.agent-empty-state p{font-size:12px;line-height:1.6;max-width:390px;margin:7px 0 0}.agent-empty-state.compact{height:230px}.agent-lower-grid{display:grid;grid-template-columns:minmax(0,1.06fr) minmax(0,.94fr);gap:18px}.plan-panel .panel-title code{max-width:290px;overflow:hidden;text-overflow:ellipsis;color:#667085;font-size:11px}.plan-panel pre{height:340px;overflow:auto;margin:0;background:#101828;color:#d1e9ff;border-radius:11px;padding:18px;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}.event-count{font-size:12px;color:#667085;background:#f2f4f7;border-radius:15px;padding:5px 10px}.event-timeline{list-style:none;padding:0;margin:0;max-height:340px;overflow:auto}.event-timeline li{position:relative;display:grid;grid-template-columns:14px minmax(0,1fr) auto;gap:11px;padding:2px 0 18px}.event-timeline li:not(:last-child):before{content:"";position:absolute;left:5px;top:13px;bottom:0;width:1px;background:#dbe3ed}.event-timeline li>i{width:11px;height:11px;margin-top:4px;border-radius:50%;background:#3b82f6;box-shadow:0 0 0 4px #3b82f61a;z-index:1}.event-timeline li>i.success{background:#12b76a;box-shadow:0 0 0 4px #12b76a1c}.event-timeline li>i.warning{background:#f79009;box-shadow:0 0 0 4px #f790091c}.event-timeline li div{display:flex;flex-direction:column;gap:4px;min-width:0}.event-timeline strong{font-size:13px;color:#344054}.event-timeline code{font-size:11px;color:#667085;overflow:hidden;text-overflow:ellipsis}.event-timeline p{margin:0;color:#b42318;font-size:11px;line-height:1.5}.event-timeline time{font-size:10px;color:#98a2b3;white-space:nowrap;margin-top:3px}@media(max-width:1280px){.automatic-progress-meta{grid-template-columns:repeat(3,1fr)}.automatic-current{grid-column:1/-1}.agent-hero{grid-template-columns:minmax(0,1fr) 180px}.agent-stats{grid-column:1/-1}.agent-task-meta{grid-template-columns:1fr 1fr}.agent-task-meta div:last-child{grid-column:1/-1}}
</style>

<style scoped>
.export-card { display: flex; flex-direction: column; }
.export-card > p { margin: 8px 0 0; }
.downloads { margin-top: auto; }
.downloads a { text-decoration: none; }
</style>
