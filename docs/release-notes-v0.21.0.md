# Collect I18n v0.21.0

本版把截图、交互计划和回稿报告按会话集中整理。Skill 自带 Playwright 驱动，英文回稿可以直接导入另一份工作树，无需先做截图采集。

## 离线运行

- 完整解压 Skill ZIP 后，用 Node.js 22.13 或更高版本运行 `node collect-i18n/cli/bootstrap.mjs`。首次运行无需 npm、pnpm 或下载驱动。完整源码检出也可通过 `node skill/collect-i18n/cli/bootstrap.mjs` 复用仓库内的同版本引擎。
- 无头截图需要业务项目自己的运行依赖和已安装的 Chrome、Chromium 或 Edge。`doctor` 会显示浏览器探测结果，也可用 `COLLECT_I18N_BROWSER_EXECUTABLE` 指定浏览器的绝对路径。

## 导入英文回稿

只需回稿 Excel 和目标工作树里的 JSON 语言包，无需浏览器、项目依赖或历史采集会话。先预检，核对 `reportPath` 中的差异，再把返回的 `previewId` 传给写入命令。

```bash
node collect-i18n/cli/bootstrap.mjs import --project "$PROJECT" --file "$RETURN_XLSX" --dry-run --summary
node collect-i18n/cli/bootstrap.mjs import --project "$PROJECT" --file "$RETURN_XLSX" --apply --preview-id "$PREVIEW_ID" --summary
```

- `--locale-root` 可限定语言包目录，`--key` 可只应用指定词条。指定 `--session` 后会额外核对采集范围和中文快照。
- Studio 支持拖入 Excel、逐页核对新旧英文和查看行级问题。预检会检查中文、占位符、重复 Key、公式和合并单元格。使用旧预检写入时，回稿或关联语言包如有变化会被拦截。
- 仅写入有变化的英文，保留无关 JSON 内容，集中备份原文件。重复导入相同译文不会重写文件。

## 批量补采和原图校验

- 使用 `artifacts --list` 查找会话。`manifest.json` 汇总词条状态、原图、交互计划、批次报告、导出和导入记录。
- `capture --session <id> --plan-file <file>` 可按顺序执行多份计划，自动跳过已采集的目标。`--plan-file -` 支持从标准输入读取。移动弹窗截图会跟踪原节点并重试取帧。已知本地提示的显示时长时，可在隔离测试环境中用 `extendTimer` 延长一次匹配的定时器。
- `artifacts --session <id> --verify --summary` 检查已采集 PNG 的路径、尺寸和哈希。原图丢失时，使用 `--restore-from <html>` 从旧版导出文件中恢复哈希匹配的缺图，保留现有文件。
- HTML 逐行写入原图，减少大批量导出时的内存占用。默认导出发现 Excel 已被编辑时会改用新文件名，保留已有回稿。

[会话管理](https://github.com/helloprogh/collect-i18n/blob/v0.21.0/docs/cli-reference.md#会话产物与批量补采) · [导出与回稿](https://github.com/helloprogh/collect-i18n/blob/v0.21.0/docs/cli-reference.md#导出与回稿) · [完整变更记录](https://github.com/helloprogh/collect-i18n/compare/v0.20.0...v0.21.0)
