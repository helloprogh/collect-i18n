# CLI 参考

## 调用约定

下文用 `collect-i18n` 简写命令入口。源码构建后可直接运行以下命令。

```text
node <collect-i18n-repo>/packages/cli/dist/bin.js \
  --project <absolute-project-root> \
  --json \
  --non-interactive \
  <command>
```

所有自动化与 Skill 调用都应使用绝对项目路径、`--json` 和 `--non-interactive`。命令成功时，stdout 输出 JSON，退出码为 0。

```json
{
  "ok": true,
  "command": "status",
  "timestamp": "2026-07-19T00:00:00.000Z",
  "data": {},
  "warnings": []
}
```

CLI 命令失败时，stderr 输出错误，退出码非 0。

```json
{
  "ok": false,
  "command": "status",
  "timestamp": "2026-07-19T00:00:00.000Z",
  "error": {
    "code": "command_failed",
    "message": "具体错误",
    "retryable": false
  },
  "warnings": []
}
```

示例中的 `$SESSION_ID` 取自 `run` 或 `start` 返回的 `sessionId`，`$TASK_ID` 取自 `agent next` 返回的 `task.id`。调用方应同时检查退出码和 `ok`。启动脚本在引擎加载前也可能向 stderr 输出纯文本错误。

### Skill 启动脚本与驱动

使用 Node.js 22.13 或更高版本，完整解压发布包，保留 `cli/driver` 目录。Skill 和 DSH 都已包含 Playwright 驱动，无需 npm、pnpm、联网下载或写入驱动缓存，Skill 目录可以只读。

```bash
node /opt/collect-i18n/cli/bootstrap.mjs --project /repo/app --json doctor
node /opt/collect-i18n/cli/bootstrap.mjs --project /repo/app --json run --key form.save
```

- 截图仍需项目自身的 Vue 和 Vite 依赖、本机 Chrome、Chromium 或 Edge。默认检查系统安装位置，再尝试 Playwright 已有的 Chromium。可用 `browser.channel` 指定通道，或设置 `COLLECT_I18N_BROWSER_EXECUTABLE` 指向可信浏览器的绝对路径。始终无头截图。
- `doctor` 的 `data.browserRuntime` 报告驱动来源及检测到的系统路径或指定通道。它不会启动浏览器。查看翻译回稿和导入时不需要启动浏览器。
- `--playwright-module` 或 `COLLECT_I18N_PLAYWRIGHT_MODULE` 可覆盖内置驱动，支持本地绝对文件路径、包目录和 `file:` URL。已有脚本中的 `--skip-driver-install` 可以保留。启动器不会调用包管理器。缺少内置驱动时应重新完整解压发布包。

## 项目与会话命令

### `doctor`

只读检查 `package.json`、`src`、Node 版本和声明或可解析的依赖。未提供 `vite.config` 时使用 Vite 默认配置。`vue-i18n` 与 `element-plus` 缺失会提示，但 Vue、Vite、Node 或项目结构不满足时 `ready` 为 false。

```text
collect-i18n doctor
collect-i18n doctor --json --locale-file "$LOCALE_FILE"
```

`data.localePreflight` 提供项目语言设置的线索。`doctor`、`run` 和 `start` 都支持 [`--locale-file`](#中文界面检查)。

### `init`

创建或覆盖 `.collect-i18n/config.json`，扫描语言包与源码，并同步本地索引。返回项目 ID、Key 数量、路由线索与诊断。采集任务以 Key 为唯一身份，不以源码调用位置区分任务。

```text
collect-i18n init
```

已有自定义配置时使用 `scan`，不要再次 `init`。

### `scan`

读取现有配置，重新扫描并刷新索引。

```text
collect-i18n scan
```

有活动会话时不能刷新项目索引。要纳入新增词条，先停止旧服务，再创建新会话。

`init` 和 `scan` 返回 `routeHints` 数量、识别到的 `routerMode`（`hash` 或 `history`）和 `discoveredRoutes` 列表。分析器会跟踪分文件路由、嵌套子路由、静态链接和页面组件中的完整 Key。即使语言包只配置了 `src/locales`，也会查找应用路由。组件依赖提供导航线索，实际截图仍需验证页面中的 Key。

`--route` 建议传入应用路径，如 `/orders/42`。采集器会拼接 Vite 的 `base`。例如 `base=/admin/` 且使用 Hash 路由时，`/orders` 和 `/#/orders` 都会打开 `/admin/#/orders`。动态路由需要填入可访问的参数值。

### `run`

```bash
collect-i18n run --deadline-minutes 120
collect-i18n run --session "$SESSION_ID" --foreground
collect-i18n run --key form.save form.cancel --output /tmp/form.xlsx
collect-i18n run --key users.edit.title --route /users \
  --hover '[data-testid="actions"]' --click '[data-testid="edit"]'
collect-i18n run --key users.edit.title users.filter.tip --plan-file /tmp/plans.json
```

`run` 检查项目、按需初始化或刷新索引、启动或复用服务、执行自动采集并导出 Excel 和离线 HTML。默认在会话的 `artifacts.exportsDir` 下生成 `collect-i18n-translations.xlsx` 和 `collect-i18n-translations.html`。JSON 结果中的 `data.workbook.outputPath` 和 `data.workbook.htmlPath` 分别指向这两个文件。非 JSON 模式下，进度写到 stderr。

**词条范围**由 `--key` 决定。`run` 和 `start` 可一次传多个完整 Key Path，也可重复传参。路径按精确值去重，空值或任一未知路径都会使请求失败。省略时创建全量会话。复用活动会话要求词条集合一致。只需从现有会话取部分词条时，可直接使用 `export --key`。

**指定交互**有两种方式。

- `--route`、`--hover`、`--click` 作用于首个 `--key`。可先打开路由，然后按命令行顺序执行任意组合的悬停和点击。选择器使用 CSS，最后自动等待目标 Key。
- `--plan-file` 接受单个 [TriggerPlan v1](../skill/collect-i18n/references/trigger-plan.md) 或非空计划数组。每个 `targetKey` 必须在本次会话范围内。仅指定计划文件时仍采集全量词条。计划文件不能与 `--route`、`--hover` 或 `--click` 混用。

自动采集完成后，`run` 按顺序执行明确指定且仍为 `needs_agent` 的计划。已采集的词条会跳过。未指定计划时，不会为每个剩余词条重复打开路由并等待。查看 `interactions` 的逐项状态和错误，确认动作是否执行成功。自动采集等待超时或服务中断时，本轮不执行交互计划。

**结果**包含 `sessionId`、`appUrl`、`foreground`、`reused`、`deadlineAt`、`status`、`interactions`、`workbook` 和 `nextAction`。有后台服务时可使用 `studioUrl`，其中包含会话凭据，请勿分享。

| `nextAction` | 后续操作 |
| --- | --- |
| `deterministic_continue` | 等待同一会话的 `pending` 与 `running` 归零，再补充交互并重新导出 |
| `agent` | 使用 `agent next` 和 `agent execute` |
| `manual` | 使用 `manual open` 或 `manual capture` |
| `restart` | 检查服务中断原因，再用 `start --session` 恢复 |
| `failed` | 查看 `status.lastFailure` 和本地服务日志 |
| `complete` | 检查两份导出文件，按需停止服务 |

`--deadline-minutes` 默认 120 分钟。`--deterministic-timeout-minutes` 控制本次自动采集的等待上限，默认取 `max(15, ceil(total/60))`，并受总时限约束。前台 `run` 返回时会关闭本次启动的服务，后续如需继续采集，先用 `start --session "$SESSION_ID"` 恢复。

### `start`

```text
collect-i18n start --background
collect-i18n start --key form.save --key form.cancel
collect-i18n start --foreground
collect-i18n start --session <session-id> --background
```

`start` 读取已有配置，默认启动后台服务。命令返回 `sessionId`、`serviceUrl`、`studioUrl` 和实际 `appUrl`。同一项目只允许一个活动服务，复用时返回 `reused: true`。`start --session` 保留原任务、交互计划、截图和词条范围，不能同时指定 `--key`。省略 `--session` 且无活动服务时会新建会话。

`--foreground` 只控制采集服务进程的运行方式。Playwright 始终以无头模式截图，不弹出采集窗口。

后台启动默认等待 60 秒，可用 `COLLECT_I18N_START_TIMEOUT_MS` 设置正整数毫秒数。超时、进程提前退出或健康检查失败时，按错误提示查看项目状态目录里的 `service.log`。只有确认本次后台启动可安全重试时，`run` 才会自动切到前台。也可显式选择 `run --foreground`。需要在另一个终端继续执行交互命令时，使用持续运行的 `start --foreground`。

### `status`

```text
collect-i18n status --session <session-id>
```

省略 `--session` 时读取最新会话。`run` 返回的 `status` 使用相同结构。

| 字段 | 含义 |
| --- | --- |
| `scope.mode` | `all` 为全量，`selected` 为指定词条，`snapshot` 为旧会话快照 |
| `scope.keyCount`、`scope.keys` | 会话词条数，`selected` 模式还返回完整 Key 列表 |
| `counts.total`、`counts.captured` | 总任务数、已截图任务数 |
| `counts.pending`、`counts.running` | 等待自动采集、正在执行的任务数 |
| `counts.needs_agent`、`counts.needs_manual` | 等待交互计划、等待人工处理的任务数 |
| `counts.failed`、`counts.skipped` | 失败、跳过的任务数 |
| `lastFailure` | 最近一项仍未解决的错误，含 `keyPath`、`stage`、`message` |
| `automatic` | 当前阶段、进度、处理数量和 `currentKey` |
| `evidenceCount`、`capturedKeyCount` | 已保存的截图证据数、已截图的唯一 Key 数 |
| `coveragePercent`、`manualPercent` | 截图覆盖率、人工队列占比 |
| `exportReady` | `pending` 与 `running` 均归零，可以导出进度表 |

核对 `scope` 后再比较覆盖率。指定词条会话的覆盖率只以本次选中的词条为分母。

### `stop`

```text
collect-i18n stop --session <session-id>
```

仅停止匹配指定 ID 的采集服务并删除服务描述。SQLite、截图与浏览器配置保留。若复用了外部 Vite，该服务仍由外部进程管理。

## 会话产物与批量补采

```bash
collect-i18n artifacts --list
collect-i18n artifacts --session "$SESSION_ID"
collect-i18n capture --session "$SESSION_ID" --dry-run --plan-file "$PLANS"
collect-i18n capture --session "$SESSION_ID" --plan-file "$PLANS"
collect-i18n artifacts --session "$SESSION_ID" --verify --summary
collect-i18n export --session "$SESSION_ID"
```

`run`、`start`、`status`、`agent next`、`capture` 和 `export` 返回 `artifacts`。`artifacts --list` 列出本项目会话和独立导入报告。`artifacts` 省略 ID 时默认刷新最新会话的清单，其他会话用 `--session` 指定。

默认会话目录位于 `~/.collect-i18n/projects/<项目哈希>/sessions/<会话ID>/`。`COLLECT_I18N_STATE_DIR` 可替换 `~/.collect-i18n`。工作树之间独立。项目级索引、浏览器配置和服务凭据留在会话目录外。旧截图沿用历史路径。

| 位置 | 内容 |
| --- | --- |
| `manifest.json` | 词条状态、剩余 Key、证据路径和哈希、交付文件、计划与报告索引 |
| `verification.json` | 最近一次 `--verify` 的时间、已检查和通过的数量、问题 Key 和原因 |
| `evidence/` | 带高亮的原始视口截图 |
| `plans/` | 提交过的交互计划。请自行脱敏 Mock 和测试输入 |
| `batches/` | 每批的执行顺序、计划路径、失败详情、最终状态和仍需补采的目标 |
| `exports/` | 默认 Excel 与 HTML，子集文件名带选区标识 |
| `imports/` | 关联会话的回稿上传、各次报告和按项目相对路径排列的备份 |
| `service.log` | 后台服务输出，前台运行时直接写到终端 |

交付前运行 `artifacts --session "$SESSION_ID" --verify`。该命令会读取会话内所有标记为 `captured` 的原图，检查路径归属、PNG 文件头、非零尺寸和采集时记录的 SHA-256。请同时检查 `verification.ok`、`checked`、`verified`、`problems` 和 `remaining`。退出成功表示检查执行完毕。没有采到的词条不参与原图校验。文件校验不判断界面语言和高亮内容，也不会覆盖图片或修改任务状态。加 `--summary` 时只输出计数、最新路径和各类最多 20 个样例，完整明细仍保存在 `manifest.json` 和 `verification.json`。

若曾经导出过包含原图的 HTML，可运行 `artifacts --session "$SESSION_ID" --restore-from "$HTML" --summary`。它逐行读取用户指定的本地 HTML，按采集时记录的 SHA-256 仅补齐本会话 `evidence/` 下缺失的原图，然后重新校验。检查 `verification.restored` 和 `problems`。工具不会执行 HTML 脚本、使用其中的文件路径、替换已有文件或改变任务状态。若仍有损坏文件或缺图，可用 `run --key` 在新会话重采相关词条。已登记的原图丢失时，重新导出会保护已有的 HTML。需要先交付部分结果时，请改用新的 `--output` 路径。

`capture --dry-run` 校验整个批次的结构、会话范围和请求大小，无须启动浏览器，也不会归档计划或消耗尝试次数。`plans[]` 列出目标、当前状态、是否会跳过、步骤数、超时、写请求保护、截图位置、共享必需规则及每个阶段的起始位置和必需规则。预检无法确认控件存在或请求命中。去掉 `--dry-run` 再次提供同一份 JSON 才会执行。

`capture` 接受单个 TriggerPlan 或有序数组。它先核对整批目标，再逐条执行，在每次操作前跳过已采到的目标。失败不影响后续计划。`needs_manual` 的目标也可以自动补采。查看 `interactions` 的 `additionalKeys`、`mockHits` 和失败详情。`deferred` 表示本轮尚未执行，可在自动队列结束后用返回的 `planFile` 补采。只执行本次明确提供的计划。批次结束后统一导出，避免对每次补采重复生成大文件。

`run` 附带计划时和 `capture` 都会返回 `batch.reportPath`。报告区分已执行次数 `executed` 和去重后的目标数 `targets`。前面失败、后来随同屏词条采到的目标列入 `recoveredKeys`。`batch.newCaptures` 统计本批实际新增截图数，含主目标失败前采到的同屏词条。`batch.captured` 仅统计本批目标最后已完成的数量，含复用。根据 `batch.unresolvedKeys` 修复本批目标，再按 `manifest.json` 的完整 `remainingKeys` 安排下一轮。`remaining` 统计整个会话待补采数。大批量处理可给 `capture` 加 `--summary`，只返回计数和前 20 个待补采的目标，完整记录保存在报告中。

没有活动服务时，`capture --foreground` 会临时启动无头采集并在结束后释放端口。`run --session <id>` 可以恢复原会话并重新导出，保留已采集证据和词条范围。`--plan-file -` 或 `--locale-file -` 可通过标准输入传入 JSON，两者不能同时读取同一个输入流。下文的 `$PLANS_DIR` 指已有会话返回的 `artifacts.plansDir`。新会话尚无目录时，可直接用标准输入。避免在业务项目中创建临时脚本、计划和数据文件。

## Agent 命令

### `agent next`

```text
collect-i18n agent next --session <session-id>
```

等自动采集结束后调用。返回下一项 `needs_agent` 任务、同路由的 `routeBatch`、剩余时间和状态。路由反复访问没有新增截图时会列入 `saturatedRoutes`，该路由上的未完成词条仍可领取。`requiresInteraction: true` 表示需要新的操作，请按 `guidance` 打开菜单、弹窗或切换页签。`done: true` 时检查 `reason`，区分队列已空（`queue_empty`）和时间已到（`deadline_reached`）。

`done: true` 时，`remainingKeys` 列出当前仍为 `pending`、`running`、`needs_agent`、`needs_manual` 或 `failed` 的 Key。请遵守用户指定的截止时间和停止要求。若只是工具默认时限已到，待自动任务结束后，仍应在原会话[逐条补采与核对](#逐条补采与核对)。

`routeBatch.sourceFiles` 列出可供定位的项目相对路径。`routeBatch.tasks[].locations` 每个样本最多给出三处文件和行号，`match` 为 `literal`（字面量）或 `dynamic`（动态前缀）。扫描每批最多 12 个 Key，限 512 个候选文件和 4 MB。线索可能不完整或包含无关字符串，仍需阅读实际调用处。

### 复杂界面交互计划

先沿词条的渲染条件往回找，确定入口、父级弹窗、页签和数据来源。能确认的操作按顺序写入计划。进入目标区域后，若后续层级仍不清楚，可用 `{"type":"explore","maxSteps":12}` 从当前位置继续探查。探查会尝试打开详情、展开控件、悬停、切换页签和平移画布。目标可见且必需 Mock 均命中时结束探查。`maxSteps` 可设为 1 到 60，整个计划最多 160 个步骤，含阶段声明。

下面的示例先打开流程详情，等待读取画布数据的请求和画布元素就绪，再向左平移，露出右侧的标签。请按项目实际的只读接口、响应结构和画布尺寸调整。

```json
{
  "version": 1,
  "targetKey": "diagram.nodeHint",
  "route": "/flows",
  "mocks": [
    {
      "id": "board",
      "method": "POST",
      "url": "/api/query",
      "query": { "view": "detail" },
      "requestBody": { "operationName": "ReadBoard", "variables": { "id": 42 } },
      "body": { "data": { "nodes": [{ "id": 7, "x": 720, "y": 120, "state": "LATE" }] } }
    }
  ],
  "steps": [
    { "type": "click", "locator": { "kind": "testId", "value": "flow-details-42" } },
    { "type": "waitForMock", "id": "board" },
    { "type": "waitForLocator", "locator": { "kind": "css", "value": "dialog canvas" } },
    { "type": "drag", "locator": { "kind": "css", "value": "dialog canvas" },
      "from": { "x": 420, "y": 150 }, "to": { "x": 160, "y": 150 } },
    { "type": "waitForKey", "key": "diagram.nodeHint" }
  ]
}
```

将计划保存到 `<计划目录>/board.json` 后，执行 `collect-i18n run --key diagram.nodeHint --plan-file "$PLANS_DIR"/board.json`。已有会话可用 `agent execute --session "$SESSION_ID" --task "$TASK_ID" --plan-file "$PLANS_DIR"/board.json`。只绘制在画布像素中的文字无法通过 DOM 标记识别，需确认平移后实际出现带目标 Key 的 DOM 标签或浮层。

| 步骤 | 参数与用途 |
| --- | --- |
| `stage` | [开始一段操作](#分阶段补采)，指定 `id` 和可选的本段 `mocks` |
| `waitForMock` | 等待指定 `id` 返回模拟响应。`count` 默认 1，可设为 1 到 100。规则设为 `once` 时只能等 1 次 |
| `waitForMockPending` | 等待指定 `id` 的必需请求已匹配且响应仍在延迟中。规则须设正数 `delayMs`，等待步骤可设 `timeoutMs` |
| `extendTimer` | 仅在隔离测试环境里，对下一次与 `fromMs` 完全匹配的页面 `setTimeout` 使用更长的 `toMs`。适用于源码已确认由本地计时器控制的短暂状态 |
| `waitForLocator` | 等待 `locator` 匹配指定 `state`。默认 `visible`，也可等待启用、禁用、挂载、隐藏或卸载 |
| `focus`、`blur` | 让 `locator` 定位的控件获得或失去焦点，可设 `timeoutMs` |
| `keyDown`、`keyUp` | 按住并释放同一个 `key`，可选 `Shift`、`Control`、`Alt`、`Meta`、`Space`。`keyDown` 可用 `locator` 先聚焦，可设 `timeoutMs` |
| `drag` | 从 `from` 拖至 `to` 并松手，默认从元素中心开始。若指定另一个定位器 `target`，`to` 相对该目标计算，省略时落在其中心。`steps` 默认 16，可设为 1 到 100 |
| `mouseDown` | 在 `locator` 内的 `position` 按住鼠标左键，省略位置时取元素中心 |
| `mouseMove` | 按住左键移到 `locator` 内的 `position`（默认中心），或从上次指针位置移动 `deltaX`、`deltaY`（至少一项非零）。两种写法不能混用。`steps` 默认 16，可设为 1 到 100 |
| `mouseUp` | 在当前位置松开左键，无参数 |
| `hoverAt`、`clickAt` | 悬停或单击元素内指定的 `position` |
| `doubleClick`、`rightClick` | 双击或右键。`position` 省略时取元素中心 |
| `wheel` | 在 `position` 或元素中心滚动。必填 `deltaY`，可选 `deltaX`，两者范围均为 −5000 到 5000，至少一项非零 |

除相对位移的 `mouseMove` 和 `mouseUp` 外，鼠标手势都要指定 `locator`。坐标用 `{"x":100,"y":80}` 表示相对元素外边框左上角的 CSS 像素，依据页面渲染尺寸计算。拖拽前要确保两端同时在视口内且未被遮挡。

#### 采集复制和粘贴提示

先查目标词条由哪个事件触发。页面监听 `paste` 时，用 `paste` 触发浏览器粘贴快捷键，`fill` 无法触发该事件。页面按钮调用 `navigator.clipboard.readText()` 时，用 `setClipboard` 准备测试数据，再点击该按钮。

| 步骤 | 参数与用途 |
| --- | --- |
| `setClipboard` | 必填 `text`，传空字符串可清空剪贴板。可同时提供非空 `html` 供富文本编辑器使用 |
| `copy` | 指定 `locator` 时默认选中目标文字再复制。设 `selectAll: false` 可只聚焦再复制。省略 `locator` 时对当前选区或已聚焦的画布发送复制快捷键，此时不能传 `selectAll` |
| `waitForClipboard` | 等到剪贴板文本与 `text` 完全一致。比较时忽略采集器的有效 Marker，不改写剪贴板。省略 `text` 时等待非空文本。不会返回剪贴板原文 |
| `paste` | 可用 `locator` 先聚焦目标，省略时沿用当前焦点。默认粘贴本计划内已有内容。传入 `text` 可先写入再粘贴，非空 `html` 须与 `text` 一起提供 |

四种步骤均可设 `timeoutMs`（100 到 30000 毫秒）。`text` 和 `html` 各最多 10000 个字符。涉及剪贴板的计划会在开始和结束时清空剪贴板，请在同一计划中完成复制和粘贴。仅使用脱敏测试数据，详见[剪贴板安全说明](security-and-limitations.md#剪贴板)。

如果页面一加载就读取剪贴板，省略顶层 `route`，用 `setClipboard → goto` 指定顺序。若画布自行处理复制和粘贴快捷键，先点击选中节点，再用不传 `locator` 的 `copy` 和 `paste`。只在应用确实写入可读取的文本时使用 `waitForClipboard`。应用内部保存的节点数据可通过粘贴后的界面变化验证。

下面的示例点击应用的复制按钮，等异步写入完成后粘贴到输入框，随即截取提示。请按实际项目调整路由、定位器、预期文本和 Key。若目标是复制成功提示，请在复制后直接等待该 Key 并截图，以免粘贴时提示消失。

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

#### 在提示消失前截图

悬停提示、临时弹窗、Toast 和分页内容出现后，先用 `waitForKey` 等待主 Key，再执行 `{"type":"capture"}`，然后才移开鼠标、关闭弹窗或翻页。计划保留首次成功截到主 Key 的图片，同时可批量采集其他可见词条。如果同一 Key 在更早的状态也可见，请把首次 `capture` 留到目标状态。未提前截到主图时，仍需在计划结束时显示目标。

聚焦才出现的提示用 `focus → waitForKey → capture → blur`。失焦才触发的校验用 `focus → fill → blur → waitForKey → capture`。需要按住按键时，按下和释放必须在同一计划内成对出现，一次只能按住一个键。按住期间可悬停、等待、截图或分步拖拽。最后的 `keyUp` 会在释放前检查目标。

#### 在松手前截图

有些组件在 `node:moving` 时显示落点提示，在 `node:moved` 时立即隐藏。如果最后一个交互是 `drag` 且目标在拖动前不可见，采集器会在松手前尝试截取目标。最后一个交互是 `mouseUp` 或 `explore` 中的画布平移时也会尝试。后面可以跟 `capture` 或等待同一目标的 `waitForKey`。若按住期间未取得主图，仍会在操作结束后采集目标。

需要中途停留、分段移动或等待异步提示时，把按下、移动、等待、截图和松手写进同一个计划。下面的示例从测试节点中心向右移动 120、向下移动 40 个 CSS 像素，等目标出现后立即截图。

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

根据项目替换路由、两处 Key、节点定位器和位移，保存为 `<计划目录>/drop-hint.json`。若已知目标区域，也可将移动步骤换成 `{"type":"mouseMove","locator":{"kind":"testId","value":"drop-zone"}}`。松手可能提交落点，请只在隔离环境中使用可还原的测试数据。

```bash
collect-i18n run --key diagram.layerDropHint --plan-file "$PLANS_DIR"/drop-hint.json
```

`mouseDown` 与 `mouseUp` 必须在同一计划内成对出现，不能重复按下或跨命令保持按下。两者之间只允许 `mouseMove`、等待步骤和 `capture`。`mouseDown` 和 `mouseMove` 可设置 `timeoutMs`（100 到 30000 毫秒）。需要按住 Shift 拖动时，在上述 `mouseDown` 之前插入 `{"type":"keyDown","key":"Shift"}`，在 `mouseUp` 之后加上 `{"type":"keyUp","key":"Shift"}`。先松鼠标再松键盘，主图已保存时无需再次等待提示。

### 分阶段补采

先从目标词条倒推显示条件。例如审核状态需要订单逾期、材料齐全、版本号一致、提交后重新查询。把每个状态需要的接口放在触发操作之前，显式等待响应和界面变化。模型可按[完整示例及多轮补采流程](../skill/collect-i18n/references/deep-recovery.md)构造计划。

```json
{
  "version": 1,
  "route": "/orders",
  "targetKey": "orders.review",
  "steps": [
    { "type": "stage", "id": "list", "mocks": [
      { "id": "orders", "method": "GET", "url": "/api/orders", "body": { "items": [{ "id": 42, "days": 45 }] } }
    ] },
    { "type": "waitForMock", "id": "orders" },
    { "type": "waitForKey", "key": "orders.overdue" },
    { "type": "capture" },
    { "type": "stage", "id": "detail", "mocks": [
      { "id": "order42", "method": "GET", "url": "/api/orders/42", "body": { "id": 42, "status": "REVIEW" } }
    ] },
    { "type": "click", "locator": { "kind": "role", "value": "button", "name": "查看详情",
      "within": { "kind": "testId", "value": "row-42" } } },
    { "type": "waitForMock", "id": "order42" },
    { "type": "waitForKey", "key": "orders.review" },
    { "type": "capture" }
  ]
}
```

- 首步为 `stage`，每段至少有一个动作，最多 16 段。阶段名全计划唯一，限 1 到 64 个字母、数字、点、下划线或短横线。整条计划最多 160 步。普通计划默认 90 秒，分阶段或超过 40 步时默认 180 秒，顶层 `timeoutMs` 可设 1000 到 240000 毫秒。标准化后的单次服务请求最多 2,000,000 字节。
- 第一段规则在首屏导航前安装。指定入口路由的分阶段计划会重新加载该页面，避免沿用前次探查的界面状态。换段保留当前表单和页面，先校验上一段的必需规则，采集仍可见的其他词条，再切换规则。上一动作已经 `capture` 时跳过重复采集。需要抓取更早的短暂状态时主动 `waitForKey → capture`。同一个目标在不同页面出现时，只在末段保存主图。
- 顶层规则跨段共享命中次数，必需的共享规则须在首个检查点前命中。本段规则优先，换段失效。后面才会发出的请求放到对应阶段。`waitForMock` 只能引用当前有效的规则。处理重叠轮询时，先用 `waitForMock.count` 确认次数。换段只等待此刻已发出的本段请求，后续轮询不会持续推迟切换。按键、鼠标按住和计时器必须在同一段中完成，`waitForMockPending` 仅用于末段主图。
- 重复的按钮用 `locator.within` 指定一层父容器。`waitForLocator.state` 默认 `visible`，也支持 `attached`、`hidden`、`detached` 和可见控件的 `enabled`、`disabled`。等待消失前先确认对应操作已触发。避免只靠固定延时。
- 分阶段计划和包含 Axios 适配器规则的计划自动开启写请求保护。普通计划可设置 `"blockUnmockedWrites": true`。受保护的页面在结束后卸载，防止延迟提交。下次执行须带上已验证的前置步骤。详见[保护边界](security-and-limitations.md#请求-mock)。
- 失败报告的 `failedStep.index` 从 1 开始，含阶段声明，0 表示打开页面。`stageId` 和 `stageStep` 定位当前段和段内动作。换段校验失败时指向下一条声明并报告尚未完成的段。结合 `completedStages`、`missingMockIds`、`requests` 和 `mockHits` 查找第一个不成立的条件。页面可用时还返回 `visibleKeys` 和 `locatorState`。`targetState` 统计失败的 `waitForKey` 或主目标的标记数量。`mounted` 为 0 时查分支条件或虚拟列表，已挂载但 `visible` 为 0 时查隐藏容器，已显示但 `inViewport` 为 0 时在操作前滚动。诊断快照只供排查。根据 `additionalKeys` 保留先前成果，修正计划，在原会话用 `capture` 继续。

### 按业务数据模拟接口

先定位目标词条及其父级显示条件，沿组件、计算属性、状态管理和请求封装找到原始响应。用项目类型、枚举、测试或已有样例确认字段、值类型、分页总数和关联 ID。表单输入和弹窗用交互步骤触发。互斥的空列表、非空列表、错误状态分别建计划。

先确认数据来自哪一层，按真实调用方式设置规则。

| 来源 | 构造与验证 |
| --- | --- |
| 浏览器 XHR 或 fetch，包括使用默认适配器的 Axios | 用默认 `"transport":"http"`，核对真实请求的方法、URL 和参数 |
| 通过 `axios.create({adapter: ...})` 等方式提供的函数适配器 | 对相应规则指定 `"transport":"axios"` 和 `method`，按合并 `baseURL` 后的地址、转换后的参数和请求体匹配 |
| 表单、本地状态、缓存或定时器 | 追踪组件真正监听的事件。必填校验可尝试输入有效值后清空，再按回车或失焦。切换筛选、刷新或重新进入页面后确认数据确实有变化 |

例如，项目使用函数适配器模拟导出时，规则可写成 `{"id":"unavailable","transport":"axios","method":"POST","url":"/api/orders/export","status":503,"body":{"code":"SERVICE_UNAVAILABLE"}}`。配合触发按钮、`waitForMock`、`waitForKey` 和 `capture`，确认页面显示的是预期错误。根据项目的 `validateStatus`、响应拦截器和错误处理选择状态码与业务字段。

Axios 适配器规则需要完整 TriggerPlan，建议指定 `route`。采集器在应用初始化前挂接，重新加载页面。预检可通过 `usesAxios` 确认。适用于采集器 Vite 页面主文档中通过 `import ... from "axios"` 引入的函数适配器。单独的 Studio 请求规则、内联打包的副本和其他客户端不适用。

例如，当订单状态为 `OVERDUE` 且逾期天数超过 30 天时，页面才显示 `form.overdue`。如果页面挂载时读取 `GET /api/orders.json` 的 `items`，可以将下面的计划保存为 `<计划目录>/overdue.json`。实际接口、响应和路由请按项目调整。

```json
{
  "version": 1,
  "targetKey": "form.overdue",
  "route": "/orders",
  "mocks": [
    {
      "id": "late",
      "method": "GET",
      "url": "/api/orders.json",
      "body": { "items": [{ "id": "1001", "status": "OVERDUE", "days": 45 }] }
    }
  ],
  "steps": [{ "type": "waitForKey", "key": "form.overdue", "timeoutMs": 5000 }]
}
```

```bash
collect-i18n run --key form.overdue --plan-file "$PLANS_DIR"/overdue.json
```

- 只知道数据条件时，保留非空 `mocks`，省略整个 `steps` 字段，工具会自动执行 `explore`。例如列表返回记录后，自动点击「查看详情」并等待后续接口。若只想等待当前页面，请显式填写 `waitForKey`。Studio 在启用 Mock 且未指定操作时，默认勾选自动探查。
- 首屏请求请指定 `route` 或首步 `goto`。浏览器先安装规则再加载页面，同一 Hash 路由也会重新请求。按需加载的详情还要点击对应行，参见[列表和详情联动示例](../skill/collect-i18n/references/trigger-plan.md#example-scenario)。
- 同时生效的规则最多 30 条，含共享规则。分阶段计划总计最多 120 条，ID 在整个计划中必须唯一。按声明顺序使用第一条匹配规则，具体条件放在宽泛规则之前。`once: true` 只返回一次模拟响应。
- 以 `/` 开头的路径中，`*` 匹配单个路径段内的字符，`**` 可跨段。未指定查询条件时忽略查询参数。`/api/orders?page=2` 或 `"query":{"page":"2"}` 都要求包含该参数，允许额外参数，顺序不限。其他 URL 模式匹配含查询串的完整 URL，`*` 不跨过 `?`，`**` 可跨过。
- `requestBody` 匹配发出的请求，`body` 指定返回的响应。JSON 对象只核对指定字段，包括嵌套字段。数字和字符串须区分，数组长度和顺序必须一致。对于 `application/x-www-form-urlencoded` 表单，指定字符串字段和值。
- 规则默认必需。只对可能因缓存而跳过且与目标条件无关的辅助请求使用 `optional: true`。除下述加载提示外，请在必需响应全部返回后再执行 `capture`。成功后检查 `run` 的 `interactions[].mockHits`，或 `agent execute` 和 `manual capture` 的 `evidence.mockHits`。已采集或跳过的任务不会验证新场景。
- 失败时查看 `run` 的 `interactions[].details` 或 `agent execute` 的 `error.details`。先看 `failedStep` 确定中断位置，再看 `mockHits` 和 `requests` 的请求方法、脱敏路径和匹配提示。若目标请求没发出，查前置数据、缓存和入口操作。请求发出但规则没命中时，查路径、方法、参数、请求体和规则顺序。全部命中仍找不到 Key 时，核对响应结构、字段类型和父级显示条件，再修正计划。
- 单独执行 CLI 时需提供计划。Skill 和 DSH 可指导模型根据项目源码编写计划。Studio 的「请求 Mock」也支持添加多条规则并配合点击、悬停使用。未受保护的请求可能正常发出，请遵守[测试环境要求](security-and-limitations.md#请求-mock)。

#### 在请求返回前截图

若只在读取数据时显示“加载中”，给对应必需规则设置 `delayMs`（1 到 10000 毫秒）。触发请求后用 `waitForMockPending` 等待请求进入延迟期，趁提示可见时截图，最后用 `waitForMock` 确认响应已经返回。一次只针对一个未返回的请求，其他必需响应应在截图前返回。只有该请求实际返回后才接受截图。只截实际可见的提示，不采集遮罩下的内容。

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

#### 延长本地页面的短暂状态

弹窗和消息条进入页面时，如果标记发生位移，采集器会等待同一个节点的位置稳定，最多重截两次，不会再次点击。仍然需要通过文案、路由、可见性、中文和遮挡校验。

若源码通过 `setTimeout` 结束本地加载状态，优先使用页面已有的延时设置。没有可用控件且确知延时时长时，可在交互前加入 `extendTimer`。以下示例假设本地演示的查询提示在 260 毫秒后消失。

```json
{
  "version": 1,
  "targetKey": "orders.states.loading",
  "route": "/orders",
  "steps": [
    { "type": "extendTimer", "fromMs": 260, "toMs": 2500 },
    { "type": "click", "locator": { "kind": "testId", "value": "orders-search-btn" } },
    { "type": "waitForKey", "key": "orders.states.loading" },
    { "type": "capture" }
  ]
}
```

`fromMs` 为 50 到 5000 的整数，`toMs` 更大且不超过 10000。普通计划最多一次，分阶段计划每段最多一次，均须在对应的第一次 `capture` 前执行。中间需要同页交互，不允许 `goto`、`reload` 或 `explore`。命中后立即恢复原函数，执行到 `capture` 仍未命中会报 `timer_not_matched`。相同时长的其他定时器可能抢先命中，因此只用于已核实的本地展示逻辑。实际接口延迟请使用请求 Mock。

### `agent submit`

```text
collect-i18n agent submit \
  --session <session-id> \
  --task "$TASK_ID" \
  --plan-file <absolute-plan-json>
```

校验单个 TriggerPlan v1、任务归属和 `targetKey` 一致性，仅保存计划。完整格式见 [TriggerPlan 规范](../skill/collect-i18n/references/trigger-plan.md)。

### `agent execute`

```bash
collect-i18n agent execute --session "$SESSION_ID" --task "$TASK_ID"
collect-i18n agent execute --session "$SESSION_ID" --key users.edit.title --route /users \
  --hover '[data-testid="actions"]' --click '[data-testid="edit"]'
collect-i18n agent execute --session "$SESSION_ID" --task "$TASK_ID" --plan-file /tmp/edit.json
```

`--task` 和 `--key` 必须二选一。可以使用已保存的计划、指定一个计划文件，或按顺序重复传入 `--hover` 和 `--click`。计划未指定 `route` 且没有以 `goto` 或 `setClipboard → goto` 开头时，优先使用任务路由提示，其次使用 `/`。计划文件与交互参数互斥。

首次执行失败后任务留在 Agent 队列，允许修正一次，再次失败转入人工队列。只在采集浏览器内出现可见目标并成功保存截图后，任务才标为 `captured`。

### `finalize`

```text
collect-i18n finalize --session <session-id>
```

在 `pending` 和 `running` 均归零且不再执行 Agent 计划后调用。剩余的 `needs_agent` 转为 `needs_manual`，已有截图保留。返回 `settled`、`keys` 和更新后的 `status`。未观察到目标不能证明词条已废弃，勿据此删除语言包内容。

### 逐条补采与核对

**必须全力完成选定范围内的截图采集。** 不能因为数据构造量大、路径深、交互复杂、首轮失败或已有较高覆盖率而停下。`queue_empty` 只说明 Agent 队列已空，`needs_manual` 仍可通过 CLI 自动补采。

1. 对照会话范围、`remainingKeys`、`status` 和最新 HTML 的 Key Path 列找出所有缺图项，包括此前已进入人工队列的词条。`finalize` 的 `keys.needsManual` 只列出本次转入人工队列的词条。
2. 按界面和渲染条件分组，复用入口和共同数据。沿调用链构造关联记录和接口响应，分开执行互斥的状态。逐层打开弹窗、切换页签、翻页，在关键状态用 `capture` 批量采集，短暂提示要在消失前截图。
3. 失败时检查 `failedStep`、`requests`、`mockHits` 和语言诊断，修正首个不满足的条件再试。Agent 机会用完后，在同一会话用 `manual capture --session <id> --key <key> --plan-file <json>` 执行修正后的计划。每轮补采后重新 `export`，核对各 Key 的可见标记、中文界面、目标高亮和实际截图。
4. 一个词条受阻时继续处理其他词条。尊重用户设定的时限和授权范围，禁止伪造标记、修改业务代码、绕过权限或写入真实业务数据。仅在确无安全可行的采集路径时保留缺图项，逐条报告 Key、渲染条件、已尝试操作、失败依据和仍缺的条件。

## 人工采集

在 Studio 的「人工兜底」中，选择词条和目标路由。可直接后台监听，或在「截图前操作」逐步添加悬停、点击和对应的 CSS 选择器，再点「执行操作并截图」。操作会在采集器页面上实际执行。

```bash
collect-i18n manual open --session "$SESSION_ID" --key users.edit.title --route /users
collect-i18n manual capture --session "$SESSION_ID" --key users.edit.title
collect-i18n manual capture --session "$SESSION_ID" --key users.edit.title \
  --hover '[data-testid="actions"]' --click '[data-testid="edit"]'
collect-i18n manual capture --session "$SESSION_ID" --key users.edit.title --plan-file /tmp/edit.json
```

- `manual open` 只监听采集器自己的无头页面，目标出现后自动高亮并截图。省略 `--key` 时从人工、Agent 或失败任务中取一项。在其他浏览器打开 `appUrl` 并操作不会改变采集器的页面。
- `manual capture` 指定一个 Key，直接验证并截图，无需 Studio。默认使用当前页面，保留已打开的菜单或弹窗。若浏览器为空白页，会打开任务提示路由或 `/`。需要导航时传入 `--route`。交互可按顺序传入 `--hover`、`--click` 和对应的 CSS 选择器，或单独用 `--plan-file` 指定一个交互计划。已完成的词条返回 `reused: true`。

`agent execute`、`manual open` 和 `manual capture` 会尝试恢复已停止的同一会话，其他会话占用服务时会报错。恢复后页面状态可能已改变。补采完成后再执行 `export` 更新 Excel 和 HTML。

## 导出与回稿

### `export`

```text
collect-i18n export --session <session-id> [--output <absolute-xlsx-path>]
```

省略 `--output` 时使用会话的 `exports/` 目录。显式指定 Excel 路径时，在该目录生成同名 HTML，清单只记录实际交付路径。Studio 可单独下载任一格式。两份文件包含相同的词条，每个词条一行，顺序一致。英文初始值与中文相同。

| 文件 | 列顺序 | 用途 |
| --- | --- | --- |
| Excel | 中文、英文、Key Path | 填写英文和导入回稿，不含截图 |
| 离线 HTML | 中文、英文、截图、Key Path | 查看界面上下文、复制表格和截图原图 |

`export` 在 `data` 中返回导出信息，`run` 在 `data.workbook` 中返回。用 `outputPath` 和 `htmlPath` 定位文件，用 `rowCount` 核对词条数。Excel 的 `imageCount` 始终为 0。查看 `htmlImageCount` 获取 HTML 中的截图数，`stats.captured` 记录已采集的词条数。

省略 `--key` 时 `scope` 为 `session`，包含本会话全部词条。指定 `--key` 时 `scope` 为 `subset`，只导出会话内的所选词条，原会话保持不变。

```bash
collect-i18n export --session "$SESSION_ID" --key form.save form.cancel --output /tmp/form.xlsx
```

默认目录下再次导出前会比对上次生成的 Excel 哈希。原文件已经修改或哈希未知时，原文件和配套 HTML 留在原处，新文件名加 `-2` 等序号。生成期间检测到 Excel 发生变化会中止本次替换。请使用命令返回的最新路径。

上例显式指定了 `--output`，生成 `/tmp/form.xlsx` 和 `/tmp/form.html`。重新导出会更新这两个文件。如果同名 HTML 属于其他应用，导出会停止，换一个 Excel 文件名即可。请先另存已填写的回稿，避免重新导出时覆盖译文。分享 HTML 或粘贴图片前请检查截图中的敏感信息。

#### 用 HTML 查看和复制

用浏览器即可离线打开 HTML 文件，原图已嵌入文件。缺少截图文件时对应单元格留空，等待人工处理的词条可显示「人工」。

- 单击选中单元格，双击截图放大查看原图。
- 先选一个角，再按住 Shift 单击对角，选中矩形区域。单击表头可选整列。
- 按 Ctrl+A 全选，Ctrl+C 复制，macOS 使用 ⌘A 和 ⌘C。只需要图片时点「复制截图列」。

接收应用需支持粘贴 HTML 和内嵌图片。纯文本粘贴会丢失图片。

#### 用 Excel 填写译文

在唯一的工作表中，仅编辑 B 列「英文」，保留 A 列「中文」、C 列「Key Path」和表头。翻译时可在同名 HTML 中按 Key Path 查找对应截图。完成后将回稿另存为 `.xlsx`。

导入也支持旧版 `中文`、`英文`、`截图`、`Key Path` 四列回稿。可保留原有截图和图片占用的空白行。

### `import`

```bash
collect-i18n import --project "$PROJECT" --file "$XLSX" --dry-run --summary
collect-i18n import --project "$PROJECT" --file "$XLSX" --apply --preview-id "$PREVIEW_ID" --summary
```

默认只预检。只需 Node、已解压的 Skill、回稿和项目语言包。省略 `--session` 时直接读取当前项目的中文 JSON，不加载最近的会话，也不启动浏览器或 Vite。无需 `init` 或 `scan`。

| 选项 | 用途 |
| --- | --- |
| `--session <id>` | 额外比对原会话词条范围、中文及 JSON 路径。未交回的其他会话词条只提示 |
| `--locale-root <dir...>` | 指定项目内的语言包目录，优先于配置中的 `locales.roots`。都未指定时自动发现 |
| `--key <key...>` | 只导入指定的完整 Key。回稿缺少任一指定 Key 时阻止应用，其余行计入 `ignoredRows` |
| `--summary` | 返回计数、前 20 个问题和前 5 条差异。`reportPath` 保留完整报告 |
| `--apply --preview-id <id>` | 根据预检指纹再次核对文件与范围。两次命令应使用相同工作树、回稿和过滤选项 |

对照 `canApply`、`addedRows`、`updatedRows`、`alreadyCurrentRows`、`changes[].previousEnglish`、`targetFiles` 与 `issues`。空白、同中文或与现有英文一致的行计入 `unchangedRows`。校验公式、合并单元格、中文、重复和未知 Key、Vue I18n 参数和关联词条、JSON 层级、文件边界和同级英文目录。列名和顺序须符合上述三列或旧四列格式。存在阻断问题时 `--apply` 返回非零退出码和 `import_blocked`，详见 `error.details`。

只有 `--apply` 写入英文文件。未指定指纹时仍会重新预检。预检和写入各生成一份 `report.json`，独立导入保存在项目状态根下的 `imports/<批次ID>/`。指定会话时归入该会话。已有文件只更新目标字符串或补全缺失节点，保留原有 BOM、换行和无关数值、转义文本的写法。中英文 JSON 出现重复属性时会阻止应用。已有英文文件在同批次的 `backups/` 下按项目相对路径备份。应用后检查 `applied`、`writtenFiles` 和 `backupFiles`。重复预检应为零待写入。Studio 只需上传一次，预检后会展示差异，写入时会校验同一份上传及预检指纹。

## 配置

`init` 在 `.collect-i18n/config.json` 创建版本 1 配置。以下示例包含可选的语言 Cookie 和加载提示配置。

```json
{
  "version": 1,
  "projectRoot": "<absolute-project-root>",
  "stateDirectory": ".collect-i18n",
  "i18n": { "module": "auto", "exportName": "i18n" },
  "locales": {
    "source": "zh-cn",
    "target": "en-us",
    "roots": ["src"]
  },
  "app": {
    "baseUrl": "http://127.0.0.1:5173",
    "workingDirectory": "<absolute-project-root>",
    "healthPath": "/"
  },
  "browser": {
    "headless": true,
    "viewport": { "width": 1440, "height": 900 },
    "locale": "zh-CN",
    "cookies": [],
    "timeoutMs": 15000,
    "loadingSelectors": [".custom-spinner"],
    "loadingClearWaitMs": 5000
  },
  "instrumentation": {
    "enabled": true,
    "devOnly": true
  }
}
```

旧配置中的 `browser.headless: false` 会被忽略。加载配置时不会改写原文件。

### Vite 与 Worktree

采集器通过目标项目的 Vite API 启动独立开发服务，加载项目配置并添加采集插件。`instrumentation.enabled` 必须为 `true`。新配置不再生成 `app.devCommand`，旧值可读取，启动时不会执行。需要项目特定模式时使用 `app.viteMode` 或 `COLLECT_I18N_VITE_MODE`，配置文件优先。开发脚本里的其他环境变量需在启动采集器前设置。

`app.baseUrl` 只允许不含凭据的本机 HTTP(S) 回环地址。默认独立启动时，如果首选端口已占用，Vite 会尝试其他端口。以命令返回的 `appUrl` 为准。

如需复用自行启动的 Vite 服务，须同时满足以下条件。

1. 外部服务已为同一工作树启用 `collectI18nKeyPlugin`，`app.baseUrl` 指向其实际回环地址和端口。
2. 服务端与采集器通过环境变量 `COLLECT_I18N_SERVER_TOKEN` 使用同一随机令牌，至少 32 个字符。请勿写入项目配置、日志或前端变量。
3. 采集器另设 `COLLECT_I18N_REUSE_SERVER=1`。验证失败会停止启动。取消该变量即可恢复独立启动。

使用 Git Worktree 时，`--project` 指向当前工作树。复制配置后，旧工程根目录及其内部的绝对 i18n 模块路径会在内存中映射到当前工作树。整个 `node_modules` 是软链接或 Windows junction 时，Vite 预构建缓存按工作树隔离。若只读依赖阻止写入 `.vite-temp`，支持 `runner` 的 Vite 会切换配置加载器再试一次。首次初始化仍需能够写入项目的 `.collect-i18n/config.json`。

SQLite、截图、独立浏览器配置、日志和隔离缓存位于 `~/.collect-i18n/projects/<项目哈希>/`。`COLLECT_I18N_STATE_DIR` 可覆盖 `~/.collect-i18n`。导出到其他目录时可使用 `--output`。

### i18n 接入与故障定位

默认 `i18n.module: "auto"` 会在应用调用 `createI18n()` 时接入返回的实例。支持全局 Composer 和 legacy `postTranslation`，无需导出实例、修改业务 Vite 配置或安装采集依赖。旧配置若使用 `src/i18n/index.ts` 和 `i18n` 且文件不存在，会自动切换到 `auto`。

如果应用通过预打包 SDK 或 CDN 创建实例，可用 `i18n.module` 指向实际导出实例的模块，`i18n.exportName` 填具名导出或 `default`。默认导出名 `i18n` 找不到有效实例时也会尝试 `default`。

遇到 `collector_not_ready` 时，先看 `status.lastFailure` 和本地日志。诊断会附上可用的初始化阶段和浏览器报错摘要。

| 阶段 | 排查方向 |
| --- | --- |
| 未加载 | 检查 Vite 页面入口、模块解析、应用启动错误 |
| `factory-loaded` | 已加载 Vue I18n，未观察到工厂调用，检查实例创建入口 |
| `factory-failed` | `createI18n()` 抛错，检查应用初始化参数 |
| `missing-export` | 对照实际导出名，修正模块路径和 `exportName` |
| `attach-failed` | 实例已创建，检查是否提供可用的全局翻译后处理接口 |

### 采集 i18n-t 插槽词条

Vue I18n 的 `<i18n-t>` 和 `<I18nT>` 使用实际渲染的 `keypath`。例如下面的组件使用译文 `我已阅读{policy}并同意。`，其中链接也有自己的 Key。

```vue
<i18n-t keypath="notice.agreement">
  <template #policy><a href="/privacy">{{ t('notice.policy') }}</a></template>
</i18n-t>
```

```bash
collect-i18n run --key notice.agreement notice.policy
```

`notice.agreement` 高亮完整句子，`notice.policy` 单独高亮链接。采集器支持默认片段、指定 `tag`、命名插槽和列表插槽。动态 `:keypath` 或 `:plural` 依赖数据时，先构造对应状态，再等待目标 Key。仅插槽内的 Key 可见时，仍需核对外层句子是否成功采集。

采集服务也会接入通过项目 `useI18n()` 创建的局部 Composer。目标 Key 仍需存在于采集配置指定的语言包中。组件内的 `<i18n>` 语言块不作为页面渲染证据。

### 中文界面检查

**让模型先确认项目如何切换语言。** 启动浏览器前运行 `collect-i18n doctor --json`。查看 `data.localePreflight` 中的语言 Cookie 名、`localeCookieSources.read` 和 `.write` 项目相对路径以及 `localeStorage` 的存储区与键名。预检不执行应用代码，不回显偏好值。浏览器首选语言无法证明应用已经切换到中文。

1. 从 `createI18n` 的初始语言往回找，检查路由守卫、登录后的用户设置、Cookie、浏览器存储和默认值的优先级。静态扫描只覆盖 `src` 和 `app` 中部分 JS、TS、Vue 文件。没有命中时，继续查找语言菜单、读写函数和导入的常量。
2. 顺着“简体中文”菜单的点击处理函数，找到实际写入的键和字符串。再从启动读取处反向验证该字符串确实会选中简体中文语言包。保留大小写、分隔符和项目自定义编码，避免直接套用语言包目录名或 Vue I18n 语言码。
3. 已有配置或自动探查结果与项目一致时，正常运行即可。需要补充或纠正时，由模型在项目外创建临时 JSON，仅包含有依据的语言偏好。若涉及账号级修改、签名值或复合偏好对象，不要覆盖它们。可通过安全的界面操作切换语言时，用真实控件构造交互计划并核对截图。

**按项目生成会话设置。** 文件顶层至少包含下表一项。它会整体替换本次会话的语言偏好，项目依赖两种存储时要同时提供。不要添加 `browser` 外层、登录凭据、整组 Cookie 或脚本。

| 字段 | 如何构造 |
| --- | --- |
| `localeCookie` | 对象的 `name` 取自项目读取的 Cookie 名，`value` 取自切换到简体中文时写入的值，不含路径等属性。 |
| `localeStorage` | 每个数组元素包含实际的 `area`（`localStorage` 或 `sessionStorage`）、`name` 和字符串 `value`。同一存储区的键名不能重复。 |

文件上限为 16 KiB，最多一个 Cookie 和 20 个存储项。键名允许 1–128 个 ASCII 字母、数字、下划线、点、冒号或连字符，值允许 1–32 个字母、数字、下划线或连字符。文件仅用于语言设置，工具会拒绝常见凭据键名。

将 `$LOCALE_FILE` 设为临时文件的绝对路径。先检查退出码、`ok`、`data.ready` 和预检返回的键名与存储区，再将同一文件交给 `run` 或 `start`。

```bash
collect-i18n doctor --json --locale-file "$LOCALE_FILE"
collect-i18n run --json --locale-file "$LOCALE_FILE" --key "$KEY"
```

显式设置使用独立的会话浏览器配置，可能需要重新登录。语言设置保存在项目外的本地会话数据库中，不写入项目配置。恢复会话时直接用 `start --session "$SESSION_ID"`。运行中不能替换设置。要修正已停止会话，先校验新文件，再执行 `start --session "$SESSION_ID" --locale-file "$LOCALE_FILE"`。因语言不符而进入 Agent 或手动队列的任务会重新尝试，已保存截图不会自动重拍。

**核对实际截图。** Playwright 在应用脚本运行前设置语言偏好。采集器尝试选择已加载的简体中文语言包。导航后仍检测到非中文时，会带上中文 `locale` 和 `lang` 参数重试一次，兼容 Hash 路由。自动、Agent 和手动采集都会在截图前和写入文件前核对当前语言、目标文本及视口内最多 12 个标记词条。发现不符或无法确认时，丢弃该张截图并记录 `[locale_mismatch]`。

检查 `status.localeMismatchCount`，其他错误可能覆盖 `status.lastFailure` 中的语言提示。结合 `interactions` 定位失败步骤，并打开实际截图核对目标和周围控件。检查无法覆盖全部硬编码文字、图片文字及第三方控件。若只能通过界面切换至简体中文，可用 `manual capture --plan-file` 在同一计划中切换语言并补拍。

### 页面、交互与截图

- **语言与登录** 采集器预设 `browser.locale`（默认 `zh-CN`），并在导航前重设 `browser.localeCookie`。`browser.cookies` 可加入非敏感 Cookie。需要登录时配置 `browser.login` 的路径和选择器，凭据建议用 `COLLECT_I18N_LOGIN_USERNAME`、`COLLECT_I18N_LOGIN_PASSWORD` 提供。登录失败时待处理任务转入 Agent 队列并记录原因。
- **识别与清理** 采集器按完整 Key 标记识别节点。解码后清理文本和展示属性里的标记，包括 `aria-label`、`aria-description`、`aria-placeholder`、`aria-valuetext`、`title` 和 `placeholder`。Key 与节点的对应关系保留在内存中。可编辑表单的实时值只读，避免改变输入内容或光标。
- **自动交互** 自动采集会滚动页面、展开树和下拉面板，并逐层尝试打开详情和弹窗、悬停菜单或提示、切换页签。默认最多尝试 16 次通用交互，路径较深时可将 `browser.sweep.maxInteractions` 调至 1 到 60 之间。`browser.sweep.enabled: false` 关闭控件和交互扫描，`interactionEnabled: false` 仅关闭通用交互扫描。`unsafeButtonPattern` 可补充要跳过的按钮文字正则。
- **画布平移** 默认尝试平移采用 `cursor: grab` 的画布和常见流程图、地图背景，松手前也会检查可见词条。自定义背景可设置 `browser.sweep.panSelector`，例如 `".diagram .pan-background"`。请使用隔离测试环境，仅匹配已确认可安全平移的背景。触发提示需要拖动特定节点时，请使用[分步拖拽计划](#在松手前截图)。设置 `browser.sweep.canvasPan: false` 可关闭自动平移。
- **控件适配** `browser.sweep` 下可覆盖 `treeExpandSelector`、`paginationNextSelector`、`deepWidgetSelector`、`closePopperSelector`。`browser.controls` 下可用 `dropdownOptionSelector`、`dialogSelector`、`toastHostSelector` 追加控件选择器。
- **无障碍文案和原生提示** 命中可见控件的 `aria-label`、`aria-description`、`aria-placeholder`、`aria-valuetext`、`aria-roledescription`、`aria-braillelabel`、`aria-brailleroledescription`、`alt` 或 `title` 时，截图会在高亮框旁标出属性名和当前原文。浏览器原生气泡不在网页截图范围内。每张图只标注目标 Key 对应的属性，标注对辅助技术隐藏，截图后自动移除。若属性或文案在截图期间改变，采集器会丢弃本次截图。`aria-labelledby` 和 `aria-describedby` 引用的元素 ID 不作为文案。
- **同一 Key 的多个来源** 若同一 Key 已有视口内可见的页面文本（如组件的 Tooltip），优先高亮页面文本。仅悬停后才渲染的组件提示可用 `--hover` 触发。
- **截图范围** 截图保留完整浏览器视口和目标高亮，小图标和弹窗也保留周边界面。其他区域存在加载提示时不会裁剪截图。`browser.loadingCropMarginPx` 仅兼容旧配置。可在 `browser.loadingSelectors` 追加遮罩选择器。若目标在 `browser.loadingClearWaitMs`（默认 5000 毫秒）后仍被遮挡，本次截图失败，等待重试或人工处理。
