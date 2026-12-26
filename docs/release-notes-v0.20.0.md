# Collect I18n v0.20.0

本版支持采集 Vue I18n 组件中的整句和插槽词条，也能自动截取复制、粘贴和从剪贴板导入后才出现的提示。

## 采集 `i18n-t` 组件

- `<i18n-t>` 和 `<I18nT>` 支持默认片段、指定 `tag`、命名插槽和列表插槽。外层 Key 高亮完整句子，插槽内带独立 Key 的链接或按钮可单独截图。
- 采集器跟踪动态 `keypath`、复数和插槽内容的变化，并接入 `useI18n()` 创建的局部 Composer。目标 Key 仍需存在于配置指定的语言包中。

## 在 TriggerPlan 中操作剪贴板

- `setClipboard` 可预置纯文本和 HTML。页面启动时就读取剪贴板的场景，省略顶层 `route`，按 `setClipboard → goto` 执行。
- `copy` 和 `paste` 通过浏览器原生快捷键触发操作。可指定输入框、富文本编辑器，也可以先选中画布节点再沿用当前焦点。
- `waitForClipboard` 可等待异步复制完成，或核对指定文本。比较时忽略采集器的有效 Marker，不回传剪贴板原文。

请在 HTTPS 或 localhost 的项目同源页面使用脱敏测试数据。含剪贴板步骤的计划会在开始和结束时清空浏览器剪贴板，请在同一计划内完成复制和粘贴。预置内容支持文本和 HTML，暂不支持图片或文件。

[组件截图示例](https://github.com/helloprogh/collect-i18n/blob/v0.20.0/docs/cli-reference.md#采集-i18n-t-插槽词条) · [剪贴板计划示例](https://github.com/helloprogh/collect-i18n/blob/v0.20.0/docs/cli-reference.md#采集复制和粘贴提示) · [完整变更记录](https://github.com/helloprogh/collect-i18n/compare/v0.19.1...v0.20.0)
