import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import ExcelJS from "exceljs";
import { checkHtmlDestination, writeTranslationHtml, type HtmlRow } from "./html/export.js";
import { readScreenshot } from "./screenshots.js";
import {
  WORKBOOK_HEADERS,
  WORKSHEET_NAME,
  type ExportInput,
} from "./types.js";

const THIN_BORDER = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" },
} as const;

function validateRows(rows: ExportInput[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.keyPath || row.keyPath !== row.keyPath.trim()) {
      throw new Error(`Invalid Key Path: ${JSON.stringify(row.keyPath)}`);
    }
    if (seen.has(row.keyPath)) {
      throw new Error(`Duplicate Key Path: ${row.keyPath}`);
    }
    seen.add(row.keyPath);
  }
}

export interface WorkbookStats {
  total: number;
  captured: number;
  deprecated: number;
  deadKey: number;
  nonVisual: number;
  /** Manual rows annotated as unresolvable dynamic source keys. */
  dynamic: number;
  /** Manual rows awaiting assisted review (everything else). */
  manual: number;
}

export function htmlPathForWorkbook(outputPath: string): string {
  return resolve(outputPath).replace(/\.xlsx$/i, "") + ".html";
}

export async function exportTranslationWorkbook(
  rows: ExportInput[],
  outputPath: string,
  beforePublish?: (stagedWorkbook: string) => Promise<void>,
): Promise<{ outputPath: string; htmlPath: string; rowCount: number; imageCount: 0; htmlImageCount: number; stats: WorkbookStats }> {
  validateRows(rows);
  const resolvedOutput = resolve(outputPath);
  if (/\.html?$/i.test(resolvedOutput)) throw new Error("请指定 Excel 输出路径（.xlsx），HTML 会同步生成");
  const htmlPath = htmlPathForWorkbook(resolvedOutput);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "";
  workbook.lastModifiedBy = "";
  workbook.created = new Date(0);
  workbook.modified = new Date(0);
  workbook.calcProperties.fullCalcOnLoad = false;

  const worksheet = workbook.addWorksheet(WORKSHEET_NAME, {
    properties: { defaultRowHeight: 22 },
    views: [{ state: "frozen", ySplit: 1, showGridLines: false }],
  });

  worksheet.columns = [
    { header: WORKBOOK_HEADERS[0], key: "chinese", width: 40 },
    { header: WORKBOOK_HEADERS[1], key: "english", width: 50 },
    { header: WORKBOOK_HEADERS[2], key: "keyPath", width: 48 },
  ];

  const header = worksheet.getRow(1);
  header.eachCell(cell => { cell.border = THIN_BORDER; });
  header.height = 28;
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF2563EB" },
  };
  header.alignment = { vertical: "middle", horizontal: "left" };

  // Deprecated rows (classified at finalize as no-source-occurrence) and
  // dead keys (needs_manual with zero occurrences) are grouped at the very
  // end of the sheet — dead keys first, then deprecated; every other row —
  // including non-visual rows — keeps the alphabetical order.
  const normalRows = rows
    .filter((row) => !row.deprecated && !row.deadKey)
    .sort((a, b) => a.keyPath.localeCompare(b.keyPath, "en"));
  const deadKeyRows = rows
    .filter((row) => row.deadKey && !row.deprecated)
    .sort((a, b) => a.keyPath.localeCompare(b.keyPath, "en"));
  const deprecatedRows = rows
    .filter((row) => row.deprecated)
    .sort((a, b) => a.keyPath.localeCompare(b.keyPath, "en"));
  const orderedRows = [...normalRows, ...deadKeyRows, ...deprecatedRows];
  const stats: WorkbookStats = {
    total: orderedRows.length,
    captured: 0,
    deprecated: deprecatedRows.length,
    deadKey: deadKeyRows.length,
    nonVisual: 0,
    dynamic: 0,
    manual: 0,
  };

  for (const source of orderedRows) {
    // Both exports start from the same text. An unchanged English cell
    // is ignored on import, preserving any existing en-us translation.
    const { chinese, keyPath } = source;
    const row = worksheet.addRow([chinese, chinese, keyPath]);
    row.alignment = { vertical: "middle", wrapText: true };
    row.numFmt = "@";
    row.eachCell(cell => { cell.border = THIN_BORDER; });
  }

  async function* htmlRows(): AsyncGenerator<HtmlRow> {
    for (const source of orderedRows) {
      const { chinese, keyPath } = source;
      const image = await readScreenshot(source);
      let annotation = "";
      if (image) {
        stats.captured += 1;
      } else if (!source.screenshotPath) {
        if (source.deprecated) {
          annotation = "词条废弃";
        } else if (source.nonVisual) {
          stats.nonVisual += 1;
          annotation = "非可视";
        } else if (source.deadKey) {
          annotation = "死键";
        } else if (source.manualReason === "unresolved_dynamic_source") {
          stats.dynamic += 1;
          annotation = "动态键";
        } else if (source.manualReason) {
          stats.manual += 1;
          annotation = "人工";
        }
      }
      yield { chinese, english: chinese, keyPath, annotation, image };
    }
  }
  worksheet.autoFilter = { from: "A1", to: `C${worksheet.rowCount}` };
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const suffix = `.${process.pid}.${randomUUID()}.tmp`;
  const temporary = resolvedOutput + suffix;
  const temporaryHtml = htmlPath + suffix;
  const previousHtml = temporaryHtml + ".previous";
  try {
    await workbook.xlsx.writeFile(temporary);
    await writeTranslationHtml(temporaryHtml, orderedRows.length, htmlRows());
    // Stage both files first. If Excel has the workbook locked, restore the
    // previous HTML too, so a failed re-export cannot mix two sessions.
    const replacing = await checkHtmlDestination(htmlPath);
    if (replacing && stats.captured < rows.filter(row => row.screenshotPath).length) {
      throw new Error(`部分已采集原图丢失，已保护原有导出。可用 artifacts --session <id> --restore-from "${htmlPath}" 恢复，或另选导出路径`);
    }
    await beforePublish?.(temporary);
    if (replacing) await rename(htmlPath, previousHtml);
    let publishedHtml = false;
    try {
      await rename(temporaryHtml, htmlPath);
      publishedHtml = true;
      await rename(temporary, resolvedOutput);
    } catch (error) {
      if (replacing) await rename(previousHtml, htmlPath);
      else if (publishedHtml) await rm(htmlPath, { force: true });
      throw error;
    }
    if (replacing) await rm(previousHtml, { force: true });
  } finally {
    await Promise.all([rm(temporary, { force: true }), rm(temporaryHtml, { force: true })]);
  }
  return { outputPath: resolvedOutput, htmlPath, rowCount: orderedRows.length, imageCount: 0, htmlImageCount: stats.captured, stats };
}
