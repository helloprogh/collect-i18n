# Collect I18n v0.22.0

本版支持在同一次截图计划中走完多层页面、填写表单，并按操作阶段切换测试数据。如果最后一步失败，前面已验证的同屏截图可以保留。

## 分阶段补采

- 一份计划最多 160 步、16 个阶段。进入下一阶段时保留页面和已填的表单，同一个接口可以依次返回待处理、处理中和已完成的数据。可用 `locator.within` 限定弹窗或列表行，避免误点同名控件。
- 对通过 Vite 导入 Axios 并使用自定义函数适配器的应用，可以用 `"transport":"axios"` 和 `method` 匹配请求。普通 HTTP 接口继续使用默认规则。
- 分阶段计划和含 Axios 适配器规则的计划会拦截采集器可见且未命中模拟规则的写请求。请在隔离的测试环境中使用合成数据，详见[保护范围](https://github.com/helloprogh/collect-i18n/blob/v0.22.0/docs/security-and-limitations.md#请求-mock)。

## 在原会话继续采集

先预检整批计划，再执行并校验原图。预检无需启动浏览器，不消耗尝试次数。实际执行会跳过已采集的目标。

```bash
node collect-i18n/cli/bootstrap.mjs capture --project "$PROJECT" --session "$SESSION_ID" --dry-run --plan-file "$PLANS"
node collect-i18n/cli/bootstrap.mjs capture --project "$PROJECT" --session "$SESSION_ID" --plan-file "$PLANS"
node collect-i18n/cli/bootstrap.mjs artifacts --project "$PROJECT" --session "$SESSION_ID" --verify --summary
```

- 失败报告指出出错的阶段和步骤、未命中的接口规则、控件状态，以及目标是否已挂载、可见或位于视口内。按最早失败的条件修正计划后，在同一会话重试。
- `batch.newCaptures` 统计本批实际新增的截图，含同屏词条。Skill 和 DSH 插件新增多轮补采指南，指导模型从剩余词条倒推操作路径和数据条件，按场景分批执行、复核和重试。

## 示例验证

在仓库的 1,000 词条示例中，两次独立无头运行均采到 964 个词条。第二次默认首轮采到 552 个，模型根据源码编写并修正计划，分批补到 957、963 和 964 个。964 张原图均通过文件校验和 HTML 逐行归属核对，剩余 36 个保留为未采集。该结果包含多轮补采，仅代表此示例。

[分阶段补采](https://github.com/helloprogh/collect-i18n/blob/v0.22.0/docs/cli-reference.md#分阶段补采) · [模型操作指南](https://github.com/helloprogh/collect-i18n/blob/v0.22.0/skill/collect-i18n/references/deep-recovery.md) · [千词条实测](https://github.com/helloprogh/collect-i18n/blob/v0.22.0/benchmarks/vue-i18n-1000/README.md) · [完整变更记录](https://github.com/helloprogh/collect-i18n/compare/v0.21.0...v0.22.0)
