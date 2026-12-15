# Collect I18n

Collect I18n 是面向 Vue 3 + Vite + Vue I18n 项目的国际化页面采集工具。它以 i18n Key 为唯一身份，通过运行时 Marker 识别真实 DOM 中的国际化内容，并采集页面截图，最终生成可交付翻译人员的 Excel。

当前版本为 `v0.12.0`。可下载 [`collect-i18n-skill-v0.12.0.zip`](https://github.com/helloprogh/collect-i18n/releases/download/v0.12.0/collect-i18n-skill-v0.12.0.zip)。

## 核心原则

- Key 是唯一词条身份，翻译结果不参与身份识别。
- 不同 Key 即使翻译文本相同，也有不同的确定性隐形编码。
- 同一个 Key 出现在多个位置，只创建一个任务，成功后只保留一张截图。
- 不扫描或改写业务翻译函数，不修改目标项目磁盘源码和 Vite 配置。
- 默认启动独立采集服务，也可以显式复用已接入采集插件并通过验证的同项目 Vite 服务。
- 不能进入 DOM 的字符串不属于 DOM 采集职责。

## 自动接入 Vue I18n

新建配置默认在独立采集服务中接入应用调用的 `createI18n()`，无需导出实例或修改业务 Vite 配置。支持通过符号链接共享 `node_modules` 的 Git worktree。详见 [Vite 与 Worktree](docs/cli-reference.md#vite-与-worktree)。

## 技术链路

```text
Vue I18n global Composer
  -> postTranslation(translated, key)
  -> deterministic invisible marker
  -> DOM text / attributes / form values
  -> incremental DOM scanner
  -> Key Registry
  -> visible target
  -> screenshot
  -> Excel
```

## 指定词条提交翻译

```bash
collect-i18n run --key form.save form.cancel --output /tmp/form.xlsx
```

只采集并导出指定的完整 Key Path。已有会话可用 [export --key](docs/cli-reference.md#run) 直接导出子集。

## 弹窗与悬停提示采集

```bash
collect-i18n run --key form.title form.save --route /users --hover '#menu' --click '#create'
collect-i18n manual capture --session "$SESSION_ID" --key form.save
collect-i18n export --session "$SESSION_ID" --output /tmp/form.xlsx
```

将示例选择器替换成项目中的实际控件。首条命令按顺序悬停和点击，采集目标及同一弹窗内其他可见的会话词条。已有会话可以用第二条命令补拍，再用第三条导出。截图保留整个视口并高亮目标。详见 [CLI 参考](docs/cli-reference.md)。

## 文档

- [v0.9 架构设计](docs/architecture-v0.9.md)
- [v0.12.0 发布说明](docs/release-notes-v0.12.0.md)
- [v0.11.1 发布说明](docs/release-notes-v0.11.1.md)
- [v0.11.0 发布说明](docs/release-notes-v0.11.0.md)
- [v0.10.0 发布说明](docs/release-notes-v0.10.0.md)
- [v0.9.0 发布说明](docs/release-notes-v0.9.0.md)
- [安全与局限](docs/security-and-limitations.md)
