# Collect I18n v0.10.0

本版支持按完整 Key Path 提交一个或多个词条翻译。

```bash
collect-i18n run --key form.save form.cancel --output /tmp/form.xlsx
collect-i18n export --session <session-id> --key form.save --output /tmp/save.xlsx
```

- `run` 和 `start` 只为选中的词条创建任务，省略 `--key` 时仍创建全量任务。
- `export` 可以从已有会话导出子集，原会话和截图保持不变。
- 重复的 Key Path 自动去重。空值、未知路径或活动会话范围不匹配时，命令会报错，避免意外扩大范围。
- 同步更新 Skill 使用说明和 DSH 插件内置 CLI。
