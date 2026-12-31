# 1,000 词条的多轮补采验证

本目录只用于 [Vue I18n Translation Lab](../../examples/vue-i18n-translation-lab)。示例中的提交、删除、导出等动作使用本地模拟数据。请勿将这些操作照搬到其他应用。通用方法见[补采指南](../../skill/collect-i18n/references/deep-recovery.md)。

## 分开记录首轮和补采

在链接共享 `node_modules` 的示例副本中，用无头 Chromium 和 1440 × 900 视口运行，保留全部 1,000 个 Key。先执行无计划的 `run`，再由模型阅读项目代码、生成批次、检查失败原因并修改计划。下表来自同一会话，按实际执行顺序记录。每个数字都按新增的不同 Key 统计，含同屏检查点。

| 操作 | 新增截图 | 累计 |
| --- | ---: | ---: |
| 默认首轮 | 553 | 553 |
| 业务表格、操作提示、表单校验 | 105 | 658 |
| 入驻向导、订单详情和操作 | 131 | 789 |
| 设置、权限管理 | 66 | 855 |
| 通知、对话框、请求状态和诊断 | 92 | 947 |
| 修正开关时序、折叠面板和数字输入 | 10 | 957 |
| 给函数式 Axios 适配器配置空列表及失败响应 | 6 | 963 |
| 尝试键盘操作、表头悬停、日期输入和 504 响应 | 0 | 963 |
| 根据日期控件的清空事件修正操作 | 1 | 964 |

所有 964 张 PNG 均为 1440 × 900，证据的 `binding` 均为 `marker`。`artifacts --verify` 验证 964 张，问题数为 0。独立核对 Excel 的 1,000 行和 HTML 的 964 张图片，逐行检查 Key 与图片哈希，错配为 0。图像内容只做了抽查。哈希一致只能证明文件和归属正确，仍需检查中文界面和高亮状态。

## 用新会话重跑

再开空白状态目录，使用 Node.js 24.19.0 和无头 Chromium 154。同一示例、同一范围，关闭上一轮所有采集服务。默认首轮这次采到 552 个，差异为只显示 500 毫秒的 `diagnostics.lazy.loading`。根据组件中已有的展示计时器，将它加到补采计划中，已成功的会话会自动跳过该目标。

- 69 份计划共 737 步，预检后作为一批执行。执行完前 63 份计划时累计 957 个 Key，随后六份适配器计划各增加一个，达到 963 个。批次的 `newCaptures` 为 411，含主目标和同屏新截图。
- `billing.messages.exported` 在连续提示消失时移位，第一次被 `target_changed` 拒绝。单独触发提示的第二批包含 25 个候选，实际只执行缺图的 1 个。最终从 552 补到 964，两个会话覆盖的 Key 集合完全相同。
- 第二次导出的 964 个 Key 也全部通过原图校验和 HTML 逐行归属检查。两次各有 963 个不同的图片哈希。`diagnostics.fragment.props.label` 和 `diagnostics.fragment.props.hint` 同时在一个段落中显示，各有真实标记，当前高亮区域为同一整行。

以上是示例项目的两次结果。业务项目需要模型根据源码重建操作和数据条件，单次 `run` 无法自动推导整套业务规则。

## 如何复现

[recovery-plans.mjs](recovery-plans.mjs) 把已验证的场景整理成有序计划，去掉了探索时的无效尝试。它只输出 JSON，无需访问浏览器。相同页面中兼容的状态共用一条路径。首轮可能提前采到某个目标，`capture` 会跳过这个计划。每次重跑都应以实际的 `remainingKeys` 为准。

在已安装工作区依赖并有可用 Chromium 的开发环境，从仓库根目录运行以下命令。示例使用独立状态目录，保留原来的历史记录。当前分支已包含打包的 CLI。

```bash
export COLLECT_I18N_STATE_DIR="$(mktemp -d)"
lab="$PWD/examples/vue-i18n-translation-lab"
benchmark="$PWD/benchmarks/vue-i18n-1000"
collect_lab() {
  node plugins/dsh-collect-i18n/cli/bootstrap.mjs --json --project "$lab" "$@"
}

collect_lab init
collect_lab run --foreground > "$COLLECT_I18N_STATE_DIR/first.json"
session="$(node -p 'require(process.env.COLLECT_I18N_STATE_DIR + "/first.json").data.sessionId')"
node "$benchmark/recovery-plans.mjs" > "$COLLECT_I18N_STATE_DIR/plans.json"
collect_lab capture --session "$session" --dry-run --plan-file "$COLLECT_I18N_STATE_DIR/plans.json"
collect_lab capture --session "$session" --foreground --summary --plan-file "$COLLECT_I18N_STATE_DIR/plans.json"
collect_lab artifacts --session "$session" --summary
```

连续弹出多条提示时，较早的提示消失可能导致另一条在截图时移位。遇到 `target_changed` 可单独运行以下修正批次。每份计划只触发一条提示，每次执行前都会重新查询当前状态，自动跳过已采到的 Key。

```bash
node "$benchmark/recovery-plans.mjs" --isolated-messages |
  collect_lab capture --session "$session" --foreground --summary --plan-file -
```

核对 `batch.reportPath`、`batch.newCaptures` 和 `artifacts.manifest`。若仍有可达词条，先修正最早失败的步骤，在原会话再次执行 `capture`。比较时不要把 `batch.unresolved` 当成所有缺图数量。前者只统计本批计划的主目标。

```bash
collect_lab finalize --session "$session"
collect_lab artifacts --session "$session" --verify --summary
collect_lab export --session "$session"
node "$benchmark/evaluate-run.mjs" \
  "$COLLECT_I18N_STATE_DIR"/projects/*/sessions/"$session"/exports/collect-i18n-translations.xlsx \
  "$COLLECT_I18N_STATE_DIR"/projects/*/state.sqlite
```

## 仍需确认的 36 个 Key

| 数量 | 词条范围 | 本次观察 |
| ---: | --- | --- |
| 28 | `billing`、`inventory`、`releases`、`support` 的 `errors.*` | 四个消息模块各有七项映射。视图只调用 `operationMessage`，没有找到调用 `operationError` 的路径。改变响应无法触发未调用的函数。 |
| 1 | `inventory.messages.replenishmentCreated` | 有映射，未发现传入该动作的事件。 |
| 2 | `notifications.messages.duration.label`、`notifications.notifications.position.label` | 组件有对应控件，未发现调用这两个翻译的标签。 |
| 1 | `orders.aria.rowActions` | 源码把属性传给 `el-table-column`。列表已加载且已悬停操作表头，DOM 中未找到匹配的属性节点，`targetState.mounted` 为 0。 |
| 2 | `releases.validation.applicationRequired`、`environmentRequired` | 下拉框没有选项和模型绑定，校验依赖值改变。键盘选择和点击提交均未触发该校验。 |
| 2 | `requestLab.scenarioPlaceholder`、`requestLab.states.timeout` | 场景默认已选且不可清空。504 已命中，客户端捕获异常后返回普通错误，外层超时提示没有出现。 |

保留所有未采集行。这里只描述当前示例版本的实测路径，业务实现或测试入口变化时应重新判断。

## 为什么需要按阶段校验

另用只有两个目标的列表和详情页做了对照。解压打包后的技能，清空 `PATH`、`NODE_PATH`，显式指定 Node 和 Chromium，前端依赖仍来自示例的共享 `node_modules`。两次的点击、接口内容和命中次数相同。

| 计划 | 列表请求 | 详情请求 | 有图词条 |
| --- | ---: | ---: | ---: |
| 两个必需响应都放在顶层 | 1 | 1 | 1/2 |
| 列表和详情各自使用本段规则 | 1 | 1 | 2/2 |

切入详情后，列表中的“逾期超过 30 天”提示会消失。把两条规则都放在顶层时，列表检查点还没收到详情响应，无法通过校验。按阶段处理时，第一段只等待列表响应，保留逾期提示，再进入详情采集“待人工复核”。

## 单独验证长链路

运行 `pnpm test:e2e packages/cli/src/deep-scenario.e2e.test.ts`。一个隔离的 64 步向导分为选单、逐项核对和模拟提交三段。每次校验成功才创建下一个输入框，订单 ID、修订号和 12 个答案需要相互匹配。演练先提交错误版本，确认未匹配的写请求被拦截且此前的两张截图保留。修正版本后，提交前后的同一路径返回不同数据，最终采到全部四个 Key，主图取自“待复核”状态。另一个用例在同一地址区分 HTTP 与 Axios 函数适配器，并验证取消请求和 hash 变化。
