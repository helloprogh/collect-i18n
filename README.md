# Collect I18n

Collect I18n 面向 Vue 3 + Vite + Vue I18n 项目。它通过运行时标记在真实页面中定位 i18n Key，高亮词条并截图，同时生成翻译用的 Excel 和便于查看、复制的离线 HTML。

当前版本为 `v0.22.0`。可下载 [`collect-i18n-skill-v0.22.0.zip`](https://github.com/helloprogh/collect-i18n/releases/download/v0.22.0/collect-i18n-skill-v0.22.0.zip)。

## 离线使用与回稿导入

完整解压 Skill 发布包，使用 Node.js 22.13 或以上版本运行 `node <Skill目录>/cli/bootstrap.mjs`。下文用 `collect-i18n` 简写这个命令。发布包自带 Playwright 驱动，运行时无需 npm、pnpm、全局 CLI 或联网下载。截图仍需业务项目自己的依赖和本机 Chrome、Chromium 或 Edge。

从完整的本仓库检出运行时，也可以直接使用 `node skill/collect-i18n/cli/bootstrap.mjs`。该入口复用仓库内已打包的同版本引擎，无需在工具仓库执行安装或构建。单独拷贝 `skill/collect-i18n` 源码目录不含引擎，独立安装请用完整 ZIP。

**只导入英文回稿时**，有 Node、回稿 Excel 和当前工作树里的 JSON 语言包即可。无需启动浏览器、安装项目依赖或先采集一次。

```bash
collect-i18n import --project "$PROJECT" --file "$RETURN_XLSX" --dry-run --summary
collect-i18n import --project "$PROJECT" --file "$RETURN_XLSX" --apply --preview-id "$PREVIEW_ID" --summary
```

先查看 `canApply`、新增和修改数量、原英文与回稿差异，检查 `reportPath` 中的完整结果。确认后将预检返回的 `previewId` 用于第二条命令。要只应用部分词条，在两条命令中传入相同的 `--key form.save form.cancel`。默认按当前中文源文件校验，指定 `--session` 可额外核对原会话快照。已一致的翻译不再写入或备份。默认导出会保留原地修改过的 Excel，给新文件加序号。显式指定 `--output` 时请另存回稿。

## 会话文件与批量补采

```bash
collect-i18n artifacts --list
collect-i18n artifacts --session "$SESSION_ID"
collect-i18n capture --session "$SESSION_ID" --dry-run --plan-file "$BATCH_FILE"
collect-i18n capture --session "$SESSION_ID" --plan-file "$BATCH_FILE"
collect-i18n artifacts --session "$SESSION_ID" --verify --summary
collect-i18n export --session "$SESSION_ID"
```

每个会话的 `artifacts.root` 集中保存截图、交互计划、后台日志、导出文件和关联导入报告。`manifest.json` 列出词条状态、待补采 Key、证据路径与哈希。交付前用 `artifacts --verify` 逐张检查原图路径、PNG 文件头和哈希，结合 `remaining` 与 `verification.problems` 区分待补采词条和损坏的原图。`capture` 在同一个无头会话中顺序执行计划数组，自动跳过已采到的词条。每批的 `batch.reportPath` 会区分执行期间的报错和最终仍缺图的目标。需要恢复并重新导出时，可直接用 `run --session "$SESSION_ID"`。详见[会话产物与批量补采](docs/cli-reference.md#会话产物与批量补采)。

若原图丢失，使用 `artifacts --session "$SESSION_ID" --restore-from "$HTML" --summary` 从以往导出的 HTML 中按哈希恢复。只补缺失文件，保留已有文件。

## 核心原则

- Key 是唯一词条身份，翻译结果不参与身份识别。
- 不同 Key 即使翻译文本相同，也有不同的确定性隐形编码。
- 同一个 Key 出现在多个位置，只创建一个任务，成功后只保留一张截图。
- 采集只读分析业务源码，不修改翻译函数或 Vite 配置。显式应用回稿才写入英文 JSON。
- 默认启动独立采集服务，也可以显式复用已接入采集插件并通过验证的同项目 Vite 服务。
- Playwright 一律在无头模式下截图，不弹出采集窗口。`--foreground` 只控制服务进程的运行方式。
- 不能进入 DOM 的字符串不属于 DOM 采集职责。

## 自动接入 Vue I18n

新建配置默认在独立采集服务中接入应用调用的 `createI18n()`，无需导出实例或修改业务 Vite 配置。支持通过符号链接共享 `node_modules` 的 Git worktree。详见 [Vite 与 Worktree](docs/cli-reference.md#vite-与-worktree)。

## 采集中文界面

启动浏览器前，Skill 会指导模型用 `collect-i18n doctor --json` 查找语言偏好，再对照项目的初始化代码和语言菜单，确认简体中文对应的实际存储值。若自动识别不足，模型会在项目外构造临时 JSON，先用 `doctor --locale-file` 校验，再交给 `run` 或 `start`。无需修改业务代码。

Playwright 会在页面脚本执行前应用语言设置。采集器在每次截图前后核对 Vue I18n 语言、目标和周围可见词条。无法确认中文时跳过该张截图，记录 `locale_mismatch`。详见[语言检查和会话设置](docs/cli-reference.md#中文界面检查)。

**必须全力完成本次范围内每个词条的截图采集。** 数据构造量大、操作复杂、首轮失败、队列为空或转入人工队列，都不能作为停止理由。Skill 和 DSH 会指导模型追踪渲染条件，分批构造测试数据，复用交互路径，抓取短暂状态，并用 `manual capture --plan-file` [继续补采](docs/cli-reference.md#逐条补采与核对)。逐条核对真实中文截图，只对确实受阻的词条说明已尝试的方法、依据和所缺条件。

## 技术链路

```text
Vue I18n Composer
  -> postTranslation(translated, key)
  -> deterministic invisible marker
  -> DOM text / attributes / form values
  -> incremental DOM scanner
  -> Key Registry
  -> visible target
  -> screenshot
  -> Excel + HTML
```

## 指定词条提交翻译

```bash
collect-i18n run --key form.save form.cancel --output /tmp/form.xlsx
```

只采集并导出指定的完整 Key Path。已有会话可用 [export --key](docs/cli-reference.md#export) 直接导出子集。

## 查看截图与交付译文

`run` 和 `export` 同时生成两个文件，词条顺序一致。Studio 也可单独下载任一格式。

- **Excel 回稿**　`form.xlsx` 只含 `中文`、`英文`、`Key Path` 三列，每个词条一行，不含截图。英文初始值与中文相同。只修改英文列，保留表头、中文和 Key Path，交回 `.xlsx` 即可校验和写入英文语言包。旧版含截图列的四列回稿仍可导入。
- **HTML 看图**　`form.html` 内嵌原图。用浏览器离线打开，双击截图可放大，点「复制截图列」可批量复制到支持 HTML 和内嵌图片的应用。分享或粘贴前请检查截图中的敏感内容。

详见[导出与回稿](docs/cli-reference.md#导出与回稿)。

## 深层弹窗、画布和悬停提示

默认采集会逐层尝试打开详情、切换页签、进入嵌套弹窗，并在支持抓手平移的画布上拖动查看其他区域。对于自定义画布，可通过 `browser.sweep.panSelector` 指定可安全平移的背景。自动平移时，采集器会在松手前检查可见词条。仅绘制在画布像素中的文字没有可定位的 Key 标记。

**Vue I18n 组件**支持 `<i18n-t>` 和 `<I18nT>`。采集器按实际渲染的 `keypath` 高亮整句，包含命名插槽、列表插槽里的文字。插槽里的链接若也有独立 Key，可同时采集两条。切换动态 Key 或复数时，在需要的状态出现后截图。详见[插槽词条采集](docs/cli-reference.md#采集-i18n-t-插槽词条)。

**HTML 正文**也可以采集。如果项目已通过 `v-html` 或开启了 `dangerouslyUseHTMLString` 的 `ElMessageBox` 渲染整条 HTML 译文，采集器会根据有效的 Key 标记定位可见正文，包括嵌套标签中的文字。仅凭相同文案无法认定命中。

**落点提示一松手就消失时**，末尾的 `drag` 会尝试在松手前截取拖动中新出现的目标。需要分段移动或等待异步提示时，用[分步拖拽计划](docs/cli-reference.md#在松手前截图)指定要拖动的节点。在同一计划里执行 `mouseDown → mouseMove → waitForKey → capture → mouseUp`，先保存提示截图再松手。拖动节点可能保存修改，请使用隔离、可还原的测试数据。

**其他短暂状态**也可以在主 Key 可见时用 `waitForKey → capture` 保留第一张目标截图，再移开鼠标、失焦、关闭弹窗或翻页。支持用 `focus`、`blur` 触发表单提示，用 `keyDown`、`keyUp` 按住按键并配合拖动。详见[在提示消失前截图](docs/cli-reference.md#在提示消失前截图)。

```bash
collect-i18n run --key form.title form.save --route /users --hover '#menu' --click '#create'
collect-i18n manual capture --session "$SESSION_ID" --key form.save --route /users --hover '#menu' --click '#create'
collect-i18n export --session "$SESSION_ID" --output /tmp/form.xlsx
```

将示例选择器替换成项目中的实际控件。首条命令按顺序悬停和点击，采集目标及同一弹窗内其他可见的会话词条。已有会话可以用第二条命令补拍。路径更深时，用 `--plan-file` 指定已知操作，再用 `explore` 从当前位置继续探查。需要精确手势时，可指定拖拽、滚轮、悬停、双击或右键。详见[复杂界面交互计划](docs/cli-reference.md#复杂界面交互计划)。

遇到[复制、粘贴或从剪贴板导入后出现的提示](docs/cli-reference.md#采集复制和粘贴提示)，可用 `paste` 直接粘贴测试内容，或在同一计划内用 `copy → waitForClipboard → paste` 重现完整操作。页面通过按钮读取剪贴板时，用 `setClipboard` 预置数据再点击。

## 需要特定业务数据的词条

空列表、订单逾期或审批驳回等词条，往往只有接口返回特定数据时才会显示。Skill 和 DSH 会引导模型从词条引用追到显示条件和接口结构，构造最小模拟响应，再用无头浏览器执行真实操作。也可以在 Studio 的「请求 Mock」中添加多条规则，或通过 [交互计划](docs/cli-reference.md#按业务数据模拟接口)重现同一场景。

需要数十步才能到达的界面，可以用[分阶段交互计划](docs/cli-reference.md#分阶段补采)按顺序完成选行、填写、校验、模拟提交和刷新。每段可指定独立的接口响应，同一接口能在提交前后返回不同状态。切换阶段时保留表单并采集同屏词条，主目标在最后一段取图。后续阶段失败时，已验证的截图仍然有效。

模型按[多轮补采流程](skill/collect-i18n/references/deep-recovery.md)从完整缺图清单倒推数据和入口。`capture --dry-run` 可预检阶段、规则和步数。执行后对照 `batch.newCaptures`、失败阶段和整个会话的 `remaining` 继续修正，直到补齐或逐条查明阻塞原因。

同一接口可按查询参数或请求体返回不同数据。对于自行返回数据、无浏览器网络请求的 Axios 函数适配器，可以[显式使用 `transport: "axios"`](docs/cli-reference.md#按业务数据模拟接口)。对[仅在请求期间出现的提示](docs/cli-reference.md#在请求返回前截图)，可用 `waitForMockPending` 等待请求发出，在响应返回前截图。只有必需响应都已实际返回，且截图时页面确实显示目标 Key，才算采集成功。分阶段计划会拦截采集页面上未匹配的 HTTP 写请求。[拦截范围有限](docs/security-and-limitations.md#请求-mock)，请使用隔离的测试环境和虚构数据。

## 文档

- [1,000 词条补采实测与复现步骤](benchmarks/vue-i18n-1000/README.md)
- [v0.9 架构设计](docs/architecture-v0.9.md)
- [v0.22.0 发布说明](docs/release-notes-v0.22.0.md)
- [v0.21.0 发布说明](docs/release-notes-v0.21.0.md)
- [v0.20.0 发布说明](docs/release-notes-v0.20.0.md)
- [v0.19.1 发布说明](docs/release-notes-v0.19.1.md)
- [v0.19.0 发布说明](docs/release-notes-v0.19.0.md)
- [v0.18.0 发布说明](docs/release-notes-v0.18.0.md)
- [v0.17.0 发布说明](docs/release-notes-v0.17.0.md)
- [v0.16.0 发布说明](docs/release-notes-v0.16.0.md)
- [v0.15.0 发布说明](docs/release-notes-v0.15.0.md)
- [v0.14.0 发布说明](docs/release-notes-v0.14.0.md)
- [v0.13.0 发布说明](docs/release-notes-v0.13.0.md)
- [v0.12.0 发布说明](docs/release-notes-v0.12.0.md)
- [v0.11.1 发布说明](docs/release-notes-v0.11.1.md)
- [v0.11.0 发布说明](docs/release-notes-v0.11.0.md)
- [v0.10.0 发布说明](docs/release-notes-v0.10.0.md)
- [v0.9.0 发布说明](docs/release-notes-v0.9.0.md)
- [安全与局限](docs/security-and-limitations.md)
