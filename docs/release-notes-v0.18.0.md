# Collect I18n v0.18.0

本版扩大了无头自动截图的范围。对于需要展开多层弹窗、平移画布或构造业务数据才能显示的词条，可以先让采集器自动寻找入口。

## 自动进入复杂界面

- 采集器会在弹窗关闭前先截图，继续探查当前弹窗内的详情、页签和下一级弹窗。连续几步没有出现新词条时，仍可继续寻找入口。缺少路由线索的词条也会在项目已发现的其他页面中尝试采集。
- 对带有抓手光标的画布等背景，采集器会尝试水平和垂直平移。已知路径可在计划里指定拖拽、滚轮、坐标点击或悬停、双击和右键操作。
- 拖动后出现的 DOM 标签或浮层仍需有真实可见的目标 Key 标记。仅绘制在 Canvas 或 WebGL 像素中的文字无法直接归属到 Key。

## 用 Mock 数据打开目标界面

- 计划中提供非空 `mocks` 并省略 `steps`，工具会自动执行 `explore`。例如先返回一条订单，再自动点击「查看详情」，命中详情接口后采集对应词条。若只需等待当前页面渲染，请显式指定 `waitForKey`。
- 可按路径通配符、`query` 和 `requestBody` 区分同一接口的不同调用。所有必需规则命中后才能截图。可能因缓存跳过的辅助请求可设置 `optional: true`。
- 可用 `waitForMock` 和 `waitForLocator` 等待响应或控件就绪。失败时查看 `run` 的 `interactions[].details` 或 `agent execute` 的 `error.details`，根据失败步骤、请求路径和命中次数修正计划。

## 升级提示

默认每轮最多执行 16 次通用交互，可通过 `browser.sweep.maxInteractions` 调整。可编辑画布建议设置 `browser.sweep.canvasPan: false`，需要关闭通用交互时设置 `browser.sweep.interactionEnabled: false`。未被 Mock 匹配的请求仍会正常发出，请使用隔离测试环境和脱敏数据。

详见[复杂界面交互计划](https://github.com/helloprogh/collect-i18n/blob/v0.18.0/docs/cli-reference.md#复杂界面交互计划)和[按业务数据模拟接口](https://github.com/helloprogh/collect-i18n/blob/v0.18.0/docs/cli-reference.md#按业务数据模拟接口)。
