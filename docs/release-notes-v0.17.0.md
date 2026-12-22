# Collect I18n v0.17.0

Excel 现在只用于填写和导入英文译文。需要查看界面上下文时，打开同名 HTML 即可。

## 交付与回稿

- `run` 和 `export` 仍同时生成两个文件，词条顺序一致。Studio 支持分别下载。
- Excel 只保留「中文」「英文」「Key Path」三列，每个词条占一行，支持筛选。工作簿不含截图、截图列和图片占位行。
- B 列「英文」初始值与中文相同。只编辑这一列，保留表头、中文和 Key Path，另存为 `.xlsx` 即可交回。导入时会跳过空白或与中文相同的英文单元格，保留已有译文。
- 离线 HTML 保留原尺寸截图和采集备注。双击截图可放大，支持选择矩形区域或整列复制。只交回 Excel 就能导入译文。

## 升级提示

- 旧版四列回稿仍可导入，已有截图和占位行可原样保留。
- 读取 Excel 的脚本请按表头定位 Key Path。新版在 C 列，旧版在 D 列。
- 导出结果中的 `imageCount` 代表 Excel 内嵌图片数，新版固定为 0。请用 `htmlImageCount` 获取 HTML 中的截图数。

详见[导出与回稿](https://github.com/helloprogh/collect-i18n/blob/v0.17.0/docs/cli-reference.md#导出与回稿)。
