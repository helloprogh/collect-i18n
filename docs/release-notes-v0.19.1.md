# Collect I18n v0.19.1

修复 `ElMessageBox` 使用 `dangerouslyUseHTMLString` 和 Vue 使用 `v-html` 渲染整条 HTML 译文时，能找到 Key 却因正文读取不全而报 `locale_mismatch` 的问题。

- 采集器按成对的 Key 标记定位可见正文，支持多段文字、嵌套标签和参数中的翻译。截图保留完整界面，高亮范围限定在正文，标题和按钮可分别采集。
- 中文校验兼容带属性的标签、`&nbsp;`、`&amp;` 和数字字符引用。英文回退仍会被拦截。
- 同一容器中的多条 HTML 译文可独立定位。正文被替换或重写后，旧标记失效，避免把相同文案误归给原 Key。

已通过翻译调用渲染 HTML 的项目无需修改业务代码或 Vite 配置。若业务代码过滤了标记，或未闭合的外层标签使起止标记落在不同层级，采集器无法可靠定位正文。请勿为采集启用 HTML 渲染或拼入不可信内容。

[完整变更记录](https://github.com/helloprogh/collect-i18n/compare/v0.19.0...v0.19.1)
