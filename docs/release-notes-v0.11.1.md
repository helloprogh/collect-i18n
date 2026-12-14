# Collect I18n v0.11.1

本版包含 [v0.11.0 的 worktree 自动接入和原尺寸截图](release-notes-v0.11.0.md)，并修复带图回稿的导入问题。

- 使用 openpyxl 等工具另存带图工作簿后，部分文件在导入时会报 `Cannot read properties of undefined (reading 'anchors')`。导入器现在从内存副本读取单元格，跳过与译文无关的图片和批注数据。无需删除截图或重新导出。
- 保留单工作表、表头、中文原文和 Key Path 校验。高截图后的词条仍按所在行正确匹配，原始 Excel 文件保持不变。
