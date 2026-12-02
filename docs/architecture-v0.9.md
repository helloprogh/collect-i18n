# Collect I18n v0.9 — Key-centric 重构

## 核心原则

- i18n Key 是唯一词条身份；翻译文本不参与身份识别。
- 同一个 Key 在页面出现多次，只创建一个任务，成功后只保留一张截图。
- 不追踪源码调用位置，不建立 occurrence、anchor 或证据等级。
- 只有真实 DOM 中存在有效 Marker 才能证明页面渲染了该 Key。
- 采集仅运行于隔离的开发服务器，不修改目标项目磁盘源码和 Vite 配置。

## 数据链路

```text
Vue I18n global Composer
  -> postTranslation(translated, key)
  -> deterministic key marker
  -> DOM text / attributes / form values
  -> incremental DOM scanner
  -> KeyRegistry
  -> visible DOM target
  -> one screenshot per key per session
```

## Marker 协议

Marker 使用版本化、确定性、可逆编码。每个 UTF-8 字节使用四个四进制隐形字符表示，载荷包含协议版本、Key 长度、Key 字节和 FNV-1a 校验值。起止边界使用双 U+2063。

- 不维护进程内 token 映射。
- 同一个 Key 在任何页面和进程中编码一致。
- 不同 Key 编码不同。
- 解码失败时保留原字符串，不删除未知字符。
- 只移除校验成功的完整 Marker。

零宽字符并非在所有 Unicode 排版环境中都能被数学意义上证明“零影响”。当前字符集是工程候选，浏览器、字体、复制粘贴、规范化和混排验证列入独立验收。

## Runtime

Runtime 只维护 Key -> DOM 候选节点集合。DOM 绑定是临时定位信息，不是词条身份。扫描器支持文本节点、属性和表单 value；MutationObserver 对新增、移除、文本及属性变化执行增量扫描。

可见性由连接状态、hidden/aria-hidden、计算样式和有效 ClientRect 判定。截图成功由 Runner 确认，Registry 不根据 Marker 存在直接将任务标记完成。

## Composer 覆盖范围

第一阶段通过 vue-i18n 官方 Composer 的 getPostTranslationHandler / setPostTranslationHandler 注册全局 Handler。局部 Composer、i18n-t、v-t 和 rt 不自动视为已覆盖；必须由适配层明确检测或提示。不得使用 vue-i18n 私有 API。

## 模块边界

- marker：纯编码协议。
- runtime：DOM 扫描、KeyRegistry 和 Composer Handler。
- vite-vue：采集开发服务器的 bootstrap 注入，不改写业务翻译表达式。
- analyzer：语言包目录、Key 清单及路由发现；不扫描翻译调用。
- runner：导航、交互、可见目标选择、截图。
- cli：Key 任务和证据的持久化。
- excel/studio/skill：以 Key 任务为中心，不暴露源码 occurrence。

## 任务与证据

任务唯一键为 (session_id, key_path)。每个会话每个 Key 最多一份有效截图。相同 Key 的多个 DOM 位置只作为候选，首个可见且截图成功的位置完成任务；失败时可以尝试其他候选。

## 明确删除的旧概念

Occurrence、OccurrenceDescriptor、OccurrenceAnchor、VNode Host roots、Canary、Evidence Grade、inline occurrence token、按源码位置统计词条使用次数、offscreen runtime mirror。
