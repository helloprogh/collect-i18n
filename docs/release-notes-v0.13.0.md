# Collect I18n v0.13.0

一次导出即可得到两份文件。用 Excel 填写和导入译文，用离线 HTML 查看截图、复制整表或选区。HTML 每个词条占一行，预览大小不影响复制时的图片尺寸。

## 导出

```bash
collect-i18n run --key form.save form.cancel --output /tmp/form.xlsx
```

这条命令生成 `/tmp/form.xlsx` 和 `/tmp/form.html`。已有会话可使用 `collect-i18n export --session "$SESSION_ID" --output /tmp/form.xlsx` 重新导出。Studio 的「翻译交付」提供两个下载入口。

## 在浏览器中查看和复制

- 单击选中单元格，双击截图放大。可切换到原始尺寸查看细节。
- 拖动选择矩形区域，或单击左上角单元格，按住 Shift 再单击右下角单元格。
- 按 Ctrl+C 复制选区，先按 Ctrl+A 可选中整表。macOS 使用 ⌘C 和 ⌘A。
- 只需要截图时，点「复制截图列」。没有截图的行保留对应的空位或状态文字，方便和词条对齐。

接收应用需支持粘贴 HTML 表格和内嵌图片。纯文本粘贴会丢失图片，接收应用也可能自行压缩图片。两份文件都包含完整截图，分享前请检查敏感信息。

## 升级说明

现有命令和 Excel 回稿流程保持不变。导出目录会多一个同名 HTML 文件，再次导出会更新两份文件。如果同名 HTML 来自其他应用，导出会停止，请改用其他输出文件名。

使用 JSON 接口时，可从 `run` 的 `data.workbook.htmlPath` 或 `export` 的 `data.htmlPath` 读取 HTML 路径。Skill 安装包和 DSH 插件均附带 Studio 页面。

详见 [CLI 参考](cli-reference.md#export) 和 [v0.12.0 以来的变更](https://github.com/helloprogh/collect-i18n/compare/v0.12.0...v0.13.0)。
