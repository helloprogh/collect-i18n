# Collect I18n v0.15.0

Playwright 统一以无头模式截图。自动采集、Agent 交互、手动补拍和浏览器重启都不会弹出采集窗口。截图仍保留整个视口并高亮目标词条。

## 升级说明

- 新项目初始化时默认启用无头模式。旧项目中的 `browser.headless: false` 会被忽略，加载时保留原配置文件。
- `--foreground` 只控制采集服务进程。若升级时旧服务仍在运行，请先停止旧服务，再用新版 `start --session "$SESSION_ID"` 恢复会话。
- `manual open` 在采集器自己的页面中监听词条。另开浏览器访问项目不会改变采集器的页面状态。

## 补拍需要交互的词条

在 Studio 的「人工兜底」中选择词条和路由，在「截图前操作」中按顺序添加悬停、点击和对应的 CSS 选择器，然后选择「执行操作并截图」。无需交互的词条可直接选择「在后台监听该 Key」。

命令行也可以按顺序执行操作。将下例中的路由、选择器和词条替换为项目实际使用的值。

```bash
collect-i18n manual capture --session "$SESSION_ID" --key users.edit.title \
  --route /users --hover '[data-testid="actions"]' --click '[data-testid="edit"]'
collect-i18n export --session "$SESSION_ID" --output /tmp/users.xlsx
```

更复杂的交互可通过 `manual capture --plan-file` 提交。补拍后重新导出即可更新 Excel 和离线 HTML。

详见 [CLI 人工采集说明](https://github.com/helloprogh/collect-i18n/blob/v0.15.0/docs/cli-reference.md#人工采集) 和 [v0.14.0 以来的变更](https://github.com/helloprogh/collect-i18n/compare/v0.14.0...v0.15.0)。
