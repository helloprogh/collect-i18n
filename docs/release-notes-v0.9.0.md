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

已补齐迁移后的验证和发布链路：

- 全工作区类型检查、Skill 校验和版本一致性检查通过。
- 单元测试 20 个文件、170 项通过，包含真实 Vue 3 + vue-i18n 挂载与响应式更新。
- Chromium 端到端测试 7 项通过，覆盖 Marker 唯一身份、重复文本拒绝、过期矩形重解、Marker 消失时丢弃截图、手动/批量 API 和 loading 遮挡。
- 100 个真实 Marker 的截图批处理约 14.7 秒，低于 30 秒预算。
- 1000-Key benchmark 验证及示例生产构建通过；全工作区构建通过。
- 浏览器 runtime 改为独立 bundle，内联 Marker codec；DSH 发布物从源代码重建，移除旧 occurrence runtime 模块，并做逐字节一致性检查。

## 支持范围与升级边界

- 仅覆盖配置的 global Composer 的字符串 `t/$t`。local Composer、`i18n-t`、`v-t`、`rt()` 不在本版本承诺范围；非字符串结果保持原样。
- 旧 SQLite 证据按 `(session_id, key_path)` 合并：保留 `captured_at` 最早（同时间取最小 rowid）的记录，删除重复数据库记录，不删除历史截图文件。升级前建议备份状态目录。
- 旧 grade 列可留在旧表中，但不再读写或参与截图选择；新证据协议严格拒绝 occurrence/grade 等旧额外字段。
- 历史 session 的 skipped 状态不会自动重判。新 session 的所有 Key 从 pending 开始，最终未捕获的 Key 进入 needs_manual，不再推断 dead/non-visual。
