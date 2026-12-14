# Collect I18n v0.11.0

## Git worktree 自动接入 Vue I18n

- 新建配置默认使用 `i18n.module: "auto"`。独立采集服务通过 Vite 在应用调用 `createI18n()` 时接入实例，无需修改项目的 `vite.config.js`、导出实例或安装采集插件。
- 共享 `node_modules` 的工作树分别使用独立的 Vite 缓存。将 `--project` 指向当前工作树即可。共享依赖只读时，支持 runner 的 Vite 可自动切换配置加载方式。
- 旧配置沿用默认模块和导出名、且找不到 `src/i18n/index.ts` 时自动切换到 `auto`。自定义模块配置继续生效。如果项目经 CDN 或预打包 SDK 创建实例，请参阅[自动接入与 worktree](cli-reference.md#自动接入与-worktree)。
- `collector_not_ready` 会提供更具体的加载阶段信息，方便定位接入问题。

## 在 Excel 中查看和复制原图

- 截图直接按原始像素尺寸嵌入 C 列，保留原始图片字节，并关闭工作簿的自动图片压缩。工作表默认以 75% 显示，可以调整视图缩放或直接选中图片复制。粘贴后的清晰度还取决于接收应用的处理方式。
- 高截图通过空白行预留空间。请在有 Key 的行填写译文，保留行序和空白行。回稿导入会跳过这些空白行。

本版同步更新 Skill 和 DSH 插件，仍支持按完整 Key Path 指定采集范围。

```bash
collect-i18n --project /path/to/worktree run --key form.save form.cancel --output /tmp/form.xlsx
```
