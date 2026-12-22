import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { viewerScript } from "./interactions.js";
import { styles } from "./styles.js";

export interface HtmlRow {
  chinese: string;
  english: string;
  keyPath: string;
  annotation: string;
  image?: { width: number; height: number; extension: "png" | "jpeg"; base64: string };
}

const HTML_HEADERS = ["中文", "英文", "截图", "Key Path"] as const;
const signature = "<!doctype html>\n<!-- collect-i18n:translation-table -->";
const scriptHash = createHash("sha256").update(viewerScript).digest("base64");

// The user only supplies a workbook path. Never replace an unrelated
// sibling such as a project's index.html when exporting index.xlsx.
export async function checkHtmlDestination(file: string): Promise<boolean> {
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!stat) return false;
  if (stat.isFile()) {
    const handle = await open(file, "r");
    try {
      const prefix = Buffer.alloc(signature.length);
      await handle.read(prefix, 0, prefix.length, 0);
      if (prefix.toString() === signature) return true;
    } finally {
      await handle.close();
    }
  }
  throw new Error(`同名 HTML 已存在且不属于本工具，请更换 Excel 输出路径：${file}`);
}

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function tableRow(row: HtmlRow, index: number): string {
  const { image } = row;
  const key = escape(row.keyPath);
  const shot = image
    ? `<button type="button" tabindex="-1" class="shot" title="单击选格，双击查看原图" aria-label="双击查看 ${key} 原图"><img draggable="false" src="data:image/${image.extension};base64,${image.base64}" alt="${key}" data-width="${image.width}" data-height="${image.height}" data-ext="${image.extension}"><span aria-hidden="true"><svg><use href="#expand"/></svg></span></button>`
    : escape(row.annotation);
  const cells = [escape(row.chinese), escape(row.english), shot, `<code>${key}</code>`];
  return `<tr><th scope="row" data-row="${index}" title="选择第 ${index} 条">${String(index).padStart(2, "0")}</th>` +
    cells.map((cell, c) => `<td data-r="${index}" data-c="${c}">${cell}</td>`).join("") + "</tr>\n";
}

// Emit one logical row at a time. Keep image data out of JavaScript and
// avoid a second workbook-sized string for large collections.
export function* translationHtml(rows: HtmlRow[]): Generator<string> {
  const resolutions = new Set<string>();
  let imageCount = 0;
  for (const { image } of rows) {
    if (image) {
      imageCount++;
      resolutions.add(`${image.width} × ${image.height}`);
    }
  }
  const resolution = resolutions.size === 1 ? `原图 ${[...resolutions][0]} px` : "保留原始尺寸";
  const columnHeaders = HTML_HEADERS.map((name, c) =>
    `<th data-r="0" data-c="${c}" scope="col" tabindex="0" title="选择${name}列"><span class="heading"><i>${"ABCD"[c]}</i><span>${name}</span>${c === 2 ? '<svg><use href="#imageIcon"/></svg>' : ""}</span></th>`,
  ).join("\n");

  yield `${signature}
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>翻译词条与截图 · Collect I18n</title>
<style>${styles}</style>
</head>
<body>
<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"><defs>
<symbol id="copyIcon" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></symbol>
<symbol id="imageIcon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m4 18 4-4 3 3 5-6 5 6"/></symbol>
<symbol id="expand" viewBox="0 0 24 24"><path d="M14 4h6v6m-6 0 6-6M10 20H4v-6m6 0-6 6"/></symbol>
<symbol id="gridIcon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></symbol>
</defs></svg>
<main>
<header>
<div class="brand"><span class="logo"><svg viewBox="0 0 28 28" aria-hidden="true"><path d="M3 10V6a3 3 0 0 1 3-3h4m8 0h4a3 3 0 0 1 3 3v4m0 8v4a3 3 0 0 1-3 3h-4m-8 0H6a3 3 0 0 1-3-3v-4M9 11h10v6H9z"/></svg></span><div><small>COLLECT I18N</small><h1>翻译词条与截图</h1></div></div>
<div class="stats"><span><strong>${rows.length}</strong> 个词条</span><i></i><span><strong>${imageCount}</strong> 张截图</span>${imageCount ? `<i></i><span class="resolution">${resolution}</span>` : ""}</div>
</header>
<section class="tools" aria-label="表格工具">
<div class="legend" ${imageCount ? "" : 'style="display:none"'}>预览大小<div class="size" role="group" aria-label="截图预览大小"><button data-w="144" aria-pressed="false">小</button><button data-w="208" aria-pressed="true">中</button><button data-w="320" aria-pressed="false">大</button></div><span id="dimensions" class="thin"></span></div>
<div class="controls">
<button id="all" title="含表头选中所有行"><svg><use href="#gridIcon"/></svg>选择整表</button>
<button id="shotCopy" title="复制截图列，不含表头" ${imageCount ? "" : "disabled"}><svg><use href="#imageIcon"/></svg>复制截图列</button>
<button id="copy" class="primary"><svg><use href="#copyIcon"/></svg><span>复制选区</span></button>
</div></section>
<div class="grid" tabindex="0" role="region" aria-label="词条表格，可拖动选择区域，按 Ctrl 或 Command 加 C 复制">
<table id="sheet" aria-label="翻译词条及原图">
<colgroup><col style="width:54px"><col><col><col style="width:calc(var(--shot) + 66px)"><col style="width:24%"></colgroup>
<thead><tr><th id="corner" tabindex="0" aria-label="选择整表" title="选择整表"><svg><use href="#gridIcon"/></svg></th>
${columnHeaders}
</tr></thead>
<tbody>`;
  for (let i = 0; i < rows.length; i++) yield tableRow(rows[i]!, i + 1);
  yield `</tbody>
</table></div>
<footer><output id="statusText" aria-live="polite"></output><span class="help">单击选格，按住 <kbd>Shift</kbd> 点选另一角，双击截图查看原图。按 <kbd id="shortcut">Ctrl + C</kbd> 复制。</span></footer>
</main>
<div id="message" role="status" hidden></div>
<dialog id="lightbox" aria-labelledby="name">
<header><div><h2 id="name"></h2><small id="meta"></small></div><nav>
<button id="prev" aria-label="上一张">←</button><button id="next" aria-label="下一张">→</button>
<button id="scale">原始尺寸</button><a class="btn" id="download" download>下载原图</a><button id="close" aria-label="关闭原图">关闭</button>
</nav></header>
<div class="viewer"><img id="raw" alt=""></div>
</dialog>
<script>${viewerScript}</script>
</body></html>`;
}
