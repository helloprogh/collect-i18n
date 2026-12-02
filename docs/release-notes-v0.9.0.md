# v0.9.0 — Key-centric Marker Capture

## 架构方向

v0.9.0 将 Collect I18n 的核心身份从源码 occurrence 调整为 i18n Key：

- 同一个 Key 无论出现多少次，都只有一个采集任务。
- 不同 Key 即使翻译结果相同，也通过不同的确定性 Marker 区分。
- 不再将翻译文本作为 Key 身份或匹配依据。
- 不再要求编译期扫描、改写业务翻译函数。
- 捕获仅在 Vite 开发服务器中注入，不修改项目磁盘源码和 Vite 配置。

## 新增基础设施

- 新增 `@collect-i18n/marker`：版本化、可逆、确定性的 Key Marker 编码/解码。
- 新增 KeyRegistry：Key 到临时 DOM 候选节点集合的映射。
- 新增 DOM Key Scanner：扫描文本节点、属性和表单 value，并通过 MutationObserver 增量更新。
- 新增 vue-i18n Composer `postTranslation` 捕获适配器。
- 新增 Vite Key Bootstrap 插件：只在 serve 模式注入初始化模块，不改写 SFC 或 Script 翻译表达式。

## 验证状态

本次提交按要求先完成代码改造，不执行构建、类型检查、单元测试或浏览器验收。所有验证将在后续统一进行。
