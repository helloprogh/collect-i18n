# Collect I18n v0.14.0

采集中文词条时，Skill 和 DSH 会指导模型在启动浏览器前查明项目如何切换到简体中文。截图前后，采集器会检查实际渲染的文字。发现英文回退时，会跳过该张截图并记录原因。

## 按项目设置界面语言

```bash
collect-i18n doctor --json
```

- `data.localePreflight` 会列出识别到的语言 Cookie 名、读写位置和浏览器存储键，不回显偏好值。
- 模型会对照项目的初始化逻辑和语言菜单，查明简体中文实际对应的存储值与读取顺序。项目可能将语言偏好编码成与 Vue I18n 语言码不同的字符串。
- 自动识别结果符合项目逻辑时，沿用原有采集命令。需要补充设置时，模型在项目外构造临时 JSON，按需提供 `localeCookie`、`localeStorage` 或两者。

将 `$LOCALE_FILE` 设为该文件的绝对路径。校验通过后，采集器会在应用脚本执行前应用设置。

```bash
collect-i18n doctor --json --locale-file "$LOCALE_FILE"
collect-i18n run --locale-file "$LOCALE_FILE" --key form.save
```

## 检查截图与补拍

自动采集、Agent 交互和手动补拍都会核对 Vue I18n 当前语言、目标文本及周围最多 12 个可见标记词条。语言不符或无法确认时，任务记录 `[locale_mismatch]`。可通过 `status` 返回的 `data.localeMismatchCount` 查看受影响的词条数。硬编码文案、图片文字和第三方控件仍需打开截图核对。

使用 `--locale-file` 的会话有独立的浏览器配置，可能需要重新登录。语言设置保存在项目外，恢复原会话时无需再次提供文件。要修正已停止会话的语言设置，校验新文件后执行以下命令。

```bash
collect-i18n start --session "$SESSION_ID" --locale-file "$LOCALE_FILE"
```

因语言问题进入 Agent 或手动队列的任务会重新尝试。已保存的截图不会自动重拍。

详见 [CLI 语言设置](https://github.com/helloprogh/collect-i18n/blob/v0.14.0/docs/cli-reference.md#中文界面检查) 和 [v0.13.0 以来的变更](https://github.com/helloprogh/collect-i18n/compare/v0.13.0...v0.14.0)。
