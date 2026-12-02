# Collect I18n v0.9.0 架构

## 1. 目标与身份模型

Collect I18n 以 i18n Key 为唯一词条身份。翻译结果、源码调用位置、组件实例和 DOM 位置均不构成词条身份。

- 不同 Key 必须有不同 Marker，即使翻译结果相同。
- 相同 Key 必须生成相同 Marker。
- 一个 Key 可以关联多个 DOM 候选位置，但一个会话只建立一个任务、只需要一张有效截图。
- 采集完成的判据是目标 Key 的 Marker 出现在真实 DOM 中，且对应位置可见、可定位、截图成功。
- 不进入 DOM 的字符串、Canvas/WebGL 绘制内容、服务端生成且不经过当前 Composer 的文案不属于基础采集范围。

## 2. 数据流

```mermaid
flowchart TD
  A[zh-cn / en-us JSON] --> B[Locale Catalog]
  B --> C[SQLite: project + key tasks]
  D[Collect I18n CLI] --> E[临时加载项目 Vite 配置]
  E --> F[注入 Bootstrap 虚拟模块]
  F --> G[导入现有 i18n 模块实例]
  G --> H[vue-i18n postTranslation]
  H --> I[确定性 Key Marker]
  I --> J[DOM Scanner]
  J --> K[Key Registry]
  C --> L[Deterministic Browser Capture]
  K --> L
  L -->|未捕获| M[Agent TriggerPlan]
  M -->|仍未捕获| N[Manual Assist]
  L --> O[Evidence]
  M --> O
  N --> O
  O --> P[Excel Export / Import]
```

## 3. Marker 协议

`packages/marker` 提供纯函数编码和解码，不维护进程内 token 表。

Marker 结构：

- 起始边界。
- 协议版本。
- UTF-8 Key 字节长度。
- UTF-8 Key 字节流。
- FNV-1a 完整性校验。
- 结束边界。

每个数据字节用四个四态不可见字符编码。解码器先读取固定长度头，再按长度定位结束边界，避免把 Payload 中出现的边界字符误认为 Marker 结束。

约束：

1. Key 非空，UTF-8 长度有上限。
2. 相同 Key 编码完全一致，不同 Key 编码唯一。
3. 解码后必须校验版本、长度、UTF-8 和 checksum。
4. 只删除完整、合法的 Marker；损坏或未知版本的内容原样保留。
5. 编码不依赖当前进程或浏览器会话，可跨页面、跨进程解码。
6. 字符集排版影响不能仅凭 Unicode 属性推断，必须通过浏览器与文本矩阵实测。

## 4. vue-i18n 接入

通过官方 Composer API：

- `getPostTranslationHandler()` 获取既有 Handler。
- `setPostTranslationHandler()` 注册包装 Handler。
- 包装 Handler 先执行既有 Handler，再对字符串结果追加 Key Marker。
- 非字符串消息结果原样返回。
- 销毁时仅在当前 Handler 仍为本工具安装的 Handler 时恢复之前的 Handler。

不包装 `t()` / `$t()`，不扫描或改写业务函数，不修改 vue-i18n 源码。

### Composer 覆盖范围

全局 Composer 可覆盖全局 `t()`、模板 `$t()` 和默认全局作用域的 `useI18n()`。局部 Composer 不会自动继承全局 Handler，不能使用 vue-i18n 私有 API 扩展它。局部 Composer、`i18n-t`、`v-t`、`rt()` 的行为需单独验证，未覆盖时明确报告边界。

## 5. 无源码入侵 Bootstrap

`packages/vite-vue` 只保留轻量 Vite 插件：

1. Collect I18n CLI 加载目标项目原有 Vite 配置。
2. 通过配置指定 i18n 模块路径和导出名。
3. 插件注入虚拟 Bootstrap 模块，不修改目标项目磁盘文件。
4. Bootstrap 导入现有 i18n 模块实例，依靠 ESM 模块缓存保证与业务入口使用同一个实例。
5. 应用入口执行前注册 Handler 并安装 DOM Runtime。
6. 插件仅应用于 dev server；正常生产构建不注入捕获逻辑。

项目配置：

```json
{
  "i18n": {
    "module": "src/i18n/index.ts",
    "exportName": "i18n",
    "composer": "global"
  }
}
```

## 6. DOM Runtime

### Key Registry

`KeyRegistry` 按 Key 建立唯一条目。条目拥有零到多个临时 DOM Binding：

- 文本节点 Binding 记录父元素和文本来源。
- 属性 Binding 记录元素和属性名。
- Binding 只用于本次页面会话定位，不持久化，不参与 Key 身份。

同 Key 在同一元素上的重复发现会去重。已完成 Key 不再返回待截图候选。

### Scanner

- 初次挂载时遍历页面文本节点和 Marker 属性。
- 属性首批范围：placeholder、title、aria-label、alt、aria-description、aria-valuetext。
- 排除 script、style、noscript、textarea 等非目标节点。
- MutationObserver 只扫描变化子树或受影响元素，不在每次变更时全量扫描 document。
- 移除、属性更新和文本更新会清理对应元素的旧 Binding 后重新扫描。
- 可见性判断检查连接状态、display、visibility、opacity、hidden、inert、aria-hidden 和有效矩形。
- 是否位于当前 viewport、遮挡检测和 loading 等待由 Runner 进一步判断。

## 7. 截图和任务语义

任务唯一键为 `session_id + key_path`。一个 Key 成功取得一张有效截图后即完成。多位置不产生多个任务；首个有效候选截图失败时允许尝试其他候选。

任务状态：

- pending
- running
- captured
- needs_agent
- needs_manual
- failed

不再通过源码无引用、动态调用或 aria/title occurrence 推断死键或跳过 Key。未在当前页面出现只代表尚未找到，不代表词条无效。

## 8. 保留的工作流能力

浏览器与交付能力继续保留：

- Vite base、Vue Router hash/history 导航。
- Playwright、登录态、Cookie、请求 Mock。
- TriggerPlan 安全 DSL。
- Loading / Skeleton 等待。
- 控件扫描、滚动、弹窗和抽屉交互。
- Agent 自动规划和执行。
- 人工辅助。
- SQLite 会话、任务和事件管理。
- 四列 Excel 导出、回稿校验和受限语言包写回。

Agent 任务以 Key、中文原文、配置的应用入口和已尝试状态为核心，不再依赖源码路由提示、occurrence、行号、组件名或 Anchor。

## 9. 明确删除的旧机制

- Occurrence 身份和源码位置关联。
- Vue SFC / Script 翻译调用 AST 插桩。
- Native Sink 注入。
- VNode 生命周期 Host roots 关联。
- Inline occurrence token 映射。
- A/B/C Evidence Grade。
- Canary 因果探针。
- 同 Key 多位置多任务/多截图。
- 基于源码 occurrence 的 dead-key / non-visual skip 分类。

## 10. 验证要求

代码落地与验证分开执行。本分支当前不把未执行的测试标记为通过。后续验证至少包括：

- Marker 唯一性、可逆性、损坏容错和多 Marker 字符串。
- Chrome / Edge、NFC/NFD、中文/英文/Emoji 混排。
- 全局 Composer、插值、复数、动态 Key。
- 普通文本、属性、SVG、Element Plus、Slot、多根组件、Teleport、Dialog、Drawer、Message、Notification。
- MutationObserver 增量扫描与 1000 Key 性能。
- CLI 临时注入、无业务源码/Vite 配置改动。
- 正常生产构建无 Marker。
- SQLite 任务唯一性、单 Key 单截图。
- Agent、Manual、Excel 完整工作流。
