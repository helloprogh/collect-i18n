# Collect I18n v0.19.0

本版支持在松手、失焦、关闭弹窗或请求结束前截取中文界面。使用 Playwright 无头浏览器采集，沿用原尺寸整屏截图和目标高亮。

## 捕捉短暂出现的词条

- 拖动时才显示的落点提示，可在同一份计划里使用 `mouseDown → mouseMove → waitForKey → capture → mouseUp`。支持分段移动、相对位移或指定目标元素。自动探索平移画布时也会在松手前检查一次。
- 用 `keyDown`、`keyUp` 按住并释放空格或修饰键，可与悬停和拖动组合。用 `focus`、`blur` 触发表单提示。
- `capture` 可以提前保留主词条截图。对于悬停菜单、弹窗、短暂通知和分页内容，在目标出现时执行 `waitForKey → capture`，再继续后续操作。计划会保留首次通过校验的主图，请把首次拍到该 Key 的步骤安排在所需状态。

## 截取加载提示

给对应的必需 Mock 设置 `delayMs`，触发请求后执行 `waitForMockPending → waitForKey → capture → waitForMock`。采集器会核对加载提示是否真的位于遮罩内，并在确认请求已返回后保存截图。被遮住的背景词条和已取消的请求不能作为采集成功的依据。

## 继续补采缺图词条

`agent next` 在队列为空或调度时间耗尽时返回 `remainingKeys`。Skill 和 DSH 插件会指导模型继续排查未完成词条的渲染条件，分批构造数据，拆解复杂操作，在原会话用 `manual capture --plan-file` 补采并重新导出。只有确认遇到阻碍时才逐条说明原因，用户指定的截止时间和停止要求仍然有效。

## 使用提示

松开鼠标可能提交拖放操作，未匹配的请求仍会发往原服务。请在隔离的测试环境中使用可重置的数据。采集仍需真实可见的 DOM Key 标记，仅绘制在 Canvas 或 WebGL 像素中的文字无法直接归属到 Key。

详见[在提示消失前截图](https://github.com/helloprogh/collect-i18n/blob/v0.19.0/docs/cli-reference.md#在提示消失前截图)和[在请求返回前截图](https://github.com/helloprogh/collect-i18n/blob/v0.19.0/docs/cli-reference.md#在请求返回前截图)。
