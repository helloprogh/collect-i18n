# Collect I18n v0.16.0

在无头截图里查看图标的 `title` 和无障碍文案，也可以用多个接口的模拟数据触发只在特定业务状态下显示的词条。

## 截图显示属性原文

- 采集器在高亮控件旁标出属性名和当前文案，支持 `title`、`aria-label`、`aria-description`、`aria-placeholder`、`aria-valuetext`、`alt` 等。原生 `title` 气泡由浏览器绘制，截图使用临时标注展示其原文。
- 同一控件上的不同词条分别截图。例如，复制图标的名称和使用说明会各有一张图。标注会尽量避开附近文字和控件，截图后自动移除，保留原有无障碍名称。
- 同一个 Key 已有可见正文或组件悬浮提示时，优先高亮实际显示的文字。截图期间属性发生变化时，丢弃该次截图。

## 用业务数据触发词条

- `agent next` 提供候选源码文件和行号。Skill 和 DSH 引导模型从显示条件追踪到接口响应，构造模拟数据，再执行点击、悬停等操作。单独使用 CLI 时可通过 `--plan-file` 提交计划。
- Studio 支持添加多条请求 Mock 规则。带 Mock 的计划会在导航前安装规则，同一 Hash 路由也能重新发出首屏请求。
- 成功后可在 `evidence.mockHits` 或 `run` 返回的 `interactions[].mockHits` 中查看各条规则的命中次数。目标 Key 必须实际出现在可见控件上，才会保存目标截图。

## 升级注意事项

- 旧截图不会自动增加标注。请停止旧版采集服务，使用新版创建新会话，可用 `run --key` 只重采受影响的词条。
- 检查已有 Mock 计划。每条规则的 ID 必须唯一，且每条规则都必须命中。尚未全部命中时会跳过中途的 `capture`，最终仍有缺失时会报告 `mock_not_matched`。若全部命中仍然报 `key_not_found`，请检查响应结构和页面显示条件。
- 未匹配的请求会正常发出，请使用隔离的测试环境和脱敏数据。

详见[按业务数据模拟接口](https://github.com/helloprogh/collect-i18n/blob/v0.16.0/docs/cli-reference.md#按业务数据模拟接口)、[页面、交互与截图](https://github.com/helloprogh/collect-i18n/blob/v0.16.0/docs/cli-reference.md#页面交互与截图)和[完整变更](https://github.com/helloprogh/collect-i18n/compare/v0.15.0...v0.16.0)。
