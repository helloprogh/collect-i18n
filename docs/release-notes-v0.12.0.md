# Collect I18n v0.12.0

本版支持在命令行打开弹窗、采集词条和补拍截图。Excel 中的每张截图保留整个浏览器视口，用红框标出目标，并按原始像素尺寸嵌入。

## 采集弹窗中的词条

```bash
collect-i18n run --key form.title form.save --route /users \
  --hover '#menu' --click '#create'
```

将路由、词条和 CSS 选择器替换为项目中的实际值。自动采集后，如果第一个词条仍需交互，采集器会依次执行悬停和点击，同时采集弹窗中其他可见的已选词条。多个弹窗可以用 `--plan-file` 分别指定步骤。

- `agent next` 在普通路由尝试用尽后仍可返回需要交互的任务。`agent execute` 可用 `--key` 指定目标，并按顺序执行 `--hover` 和 `--click`。
- `manual open` 持续监听目标出现并自动截图。弹窗已打开时，可用 `manual capture --session "$SESSION_ID" --key form.save` 在当前页面直接补拍，无需打开 Studio。
- `export --session "$SESSION_ID"` 沿用会话的词条范围。另传 `--key` 时会校验每个词条是否属于该会话。

## 路由、截图和无障碍定位

- 扫描器识别 Vue Router 的 Hash 模式、嵌套路由和懒加载组件，为词条提供页面提示。运行时动态生成的地址仍可通过 `--route` 指定。
- 截图使用完整视口，避免元素裁剪带来的超时。图标、提示和弹窗按钮也保留周围的界面内容。
- 渲染后清理文本及 `aria-label` 中的零宽标记，保留节点与 Key 的关联，支持按无障碍名称精确定位。

## 启动和升级

- 常规 JS 和 TS 项目可使用 `i18n.module: "auto"`。指定模块时，默认的 `i18n` 具名导出可回退到默认导出。`collector_not_ready` 会附上捕获到的浏览器错误。
- Skill 启动脚本优先复用兼容的 Playwright 驱动，支持 npm 和 pnpm。已有本地驱动时可用 `--skip-driver-install` 禁止自动安装，或用 `--playwright-module` 指定路径。
- Vite 端口占用时自动选择可用端口。复用已有服务需显式开启，并通过同项目采集插件的身份验证。新配置移除了未执行的 `app.devCommand`。
- `run --foreground` 完成后关闭本次启动的服务，`start --foreground` 保持运行。后台启动失败时，`run` 会在确认没有服务冲突后尝试前台运行。

详见 [CLI 参考](cli-reference.md) 和 [v0.11.1 以来的变更](https://github.com/helloprogh/collect-i18n/compare/v0.11.1...v0.12.0)。
