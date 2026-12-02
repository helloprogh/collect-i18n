# Collect I18n 架构

当前目标架构见 [v0.9 Key-centric 重构](./architecture-v0.9.md)。

## 产品原则

Collect I18n 以真实页面中的 i18n Key Marker 为识别依据，以 Key 为唯一词条身份。翻译文本不参与身份识别；相同 Key 的多个页面位置共享一个采集任务，成功后只保留一张截图。

## 模块职责

| 模块 | 职责 |
| --- | --- |
| marker | Key 的确定性、可逆、版本化隐形编码 |
| analyzer | 语言包发现、Key Catalog 和路由发现 |
| vite-vue | 仅在采集开发服务器注入 Bootstrap，不改写业务翻译表达式 |
| runtime | Composer Handler、DOM Marker Scanner、KeyRegistry |
| runner | 页面导航、交互、可见目标选择和截图 |
| cli | Key 任务队列、SQLite、服务生命周期 |
| excel | 翻译工作簿、回稿校验和语言包写回 |
| studio | Key 任务和截图证据工作台 |
| skill | Agent 驱动页面状态抵达和人工辅助 |

## 真实页面证据

只有页面 DOM 中存在有效 Marker、对应节点可见且截图成功，任务才算完成。Marker 本身不等于截图证据。不能进入 DOM 的字符串不属于 DOM 采集职责。

## 采集原则

- 同一个 Key 在一个会话中最多一张有效截图。
- 不同 Key 使用不同 Marker，即使翻译结果相同。
- 不按源码位置区分任务。
- 不通过相同翻译文本猜测 Key。
- DOM 候选位置仅用于定位截图，不成为持久化身份。
- 捕获逻辑只在开发采集服务器启用。
