# Collect I18n

Collect I18n 是面向 Vue 3 + Vite + Vue I18n 项目的 Key 驱动国际化页面采集工具。它从中文语言包建立唯一 Key 任务，通过 vue-i18n 官方后处理 API 将 Key 编码为确定性、可逆的不可见 Marker，再从真实 DOM 中发现 Marker、定位可见元素并采集截图。

**Key 是唯一词条身份；翻译文本不参与身份判断。** 不同 Key 即使翻译结果相同也会被分别识别；同一个 Key 在多个组件或页面出现，只需取得一张有效截图。

当前开发版本为 `v0.9.0`。本次重构不考虑 v0.8.0 数据库或运行时兼容。

## 核心原则

- 只从中文语言包建立 Key Catalog，不扫描业务源码中的 `t()` / `$t()` 调用。
- 通过 vue-i18n `setPostTranslationHandler()` / `getPostTranslationHandler()` 捕获翻译结果和 Key，不包装翻译函数、不修改业务组件。
- 每个 Key 使用确定性、可逆、带版本和校验的零宽 Marker；不依赖进程内随机 token 或映射表。
- DOM 扫描只处理真实 DOM 文本节点和约定属性；不进入 DOM 的字符串不属于采集器职责。
- 同 Key 多位置只建立一个任务；首个满足可见性和截图条件的位置成功后即完成。
- 浏览器自动化、TriggerPlan、Agent、人工辅助、SQLite 任务管理和 Excel 交付继续保留。
- 捕获插件仅由 Collect I18n 启动器临时注入开发服务器；不修改目标项目磁盘源码或 Vite 配置，生产构建不携带 Marker。

## 工作流

```text
zh-cn / en-us JSON
        ↓
Locale Catalog（Key 唯一）
        ↓
Collect I18n CLI 临时注入 Vite Bootstrap
        ↓
vue-i18n PostTranslation Handler
        ↓
确定性 Key Marker
        ↓
DOM Scanner + Key Registry
        ↓
真实页面导航 / 交互 / 截图
        ↓
Deterministic → Agent → Manual
        ↓
四列 Excel → 回稿校验 → en-us 写回
```

## 捕获配置

工具默认约定项目导出一个 `createI18n()` 实例：

```ts
// src/i18n/index.ts
export const i18n = createI18n({ legacy: false, /* ... */ })
```

`.collect-i18n/config.json` 中可指定实例模块和导出名：

```json
{
  "i18n": {
    "module": "src/i18n/index.ts",
    "exportName": "i18n",
    "composer": "global"
  },
  "app": {
    "routerMode": "history"
  }
}
```

CLI 通过 Vite 虚拟模块在应用入口执行前导入该模块，并在同一个 ESM 模块实例上安装捕获 Handler。不会创建第二个 i18n 实例。

当前基础适配范围是全局 Composer：`i18n.global.t()`、模板 `$t()`、默认全局作用域 `useI18n()`。独立局部 Composer 不会自动继承全局 Handler；`i18n-t`、`v-t`、`rt()` 等路径需要专项适配和覆盖验证，工具不得将未覆盖路径报告为已捕获。

## Marker 协议

Marker 使用 UTF-8 Key 的确定性编码，包含协议版本、长度和完整性校验。满足：

```text
encode(keyA) === encode(keyA)
keyA !== keyB  => encode(keyA) !== encode(keyB)
decode(encode(key)) === key
```

解码器只移除完整且校验通过的 Marker。原始翻译文案不参与 Key 匹配；多个 Marker 可以存在于同一个 DOM 字符串中。

零宽字符的排版兼容性仍需通过 Chrome / Edge、Unicode NFC/NFD、中文、英文和 Emoji 混排测试后才能认定。

## 目录

- `packages/marker`：Marker 协议、编码、解码和单元测试。
- `packages/runtime`：Key Registry、DOM 文本/属性扫描和 MutationObserver。
- `packages/vite-vue`：轻量 Vite Bootstrap 插件，不再改写业务翻译表达式。
- `packages/analyzer`：语言包目录发现和 Key Catalog；路由模式由项目配置指定，不扫描业务翻译调用。
- `packages/runner`：Playwright 浏览器采集与受限 TriggerPlan。
- `packages/cli`：本地服务、SQLite、任务队列和会话生命周期。
- `packages/excel`：四列 Excel 导出和安全回稿写回。
- `apps/studio`：人工辅助工作台。
- `skill/collect-i18n`：Agent 工作流入口。

## 开发

环境要求 Node.js 22.13.0 或更高版本。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

本次分支按重构要求先完成代码调整，浏览器矩阵、完整类型检查、端到端验证和性能基准将在后续统一执行。未通过验证的能力不会标记为已验收。

更多细节见 [架构设计](docs/architecture.md)、[安全与局限](docs/security-and-limitations.md) 和 [CLI 参考](docs/cli-reference.md)。
