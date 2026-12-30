import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { commitTargets, prepareTargets, PreviewChanged } from "./import-targets.js";
import { messageMismatch } from "./messages.js";
import {
  LEGACY_WORKBOOK_HEADERS, WORKBOOK_HEADERS, type ImportCatalog, type ImportIssue,
  type ImportWorkbookOptions, type LocaleCatalogEntry, type TranslationChange, type WorkbookImportReport,
} from "./types.js";

function literal(value: ExcelJS.CellValue): string | undefined {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && "richText" in value && Array.isArray(value.richText)) {
    return value.richText.map(part => part.text).join("");
  }
  // Never trust a formula's cached result, or silently turn an error/date
  // into "[object Object]" or a machine-specific date string.
  return undefined;
}

async function readTranslationCells(bytes: Buffer): Promise<ExcelJS.Workbook> {
  const zip = await JSZip.loadAsync(bytes);
  // Some older editors use drawing XML that ExcelJS cannot parse. Keep every
  // sheet, including hidden ones. A modern return needs no re-compression.
  const parts = zip.file(/^\/?xl\/(?:media\/|drawings\/|worksheets\/_rels\/|comments|tables\/)/i);
  for (const part of parts) zip.remove(part.name);
  const data = parts.length ? await zip.generateAsync({ type: "arraybuffer", compression: "STORE" })
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;
  return new ExcelJS.Workbook().xlsx.load(data, {
    ignoreNodes: ["drawing", "picture", "hyperlinks", "tableParts"],
  });
}

type InputRow = Pick<TranslationChange, "keyPath" | "chinese" | "english" | "row">;

function inputRows(workbook: ExcelJS.Workbook, selected: Set<string> | undefined, report: WorkbookImportReport) {
  const issues = report.issues;
  const rows: InputRow[] = [];
  const sheet = workbook.worksheets[0];
  if (workbook.worksheets.length !== 1 || sheet?.state !== "visible") {
    issues.push({ code: "invalid_workbook", message: "回稿必须且只能包含一个可见工作表", fatal: true });
    return rows;
  }
  const headers = literal(sheet.getCell(1, 3).value) === LEGACY_WORKBOOK_HEADERS[2]
    ? LEGACY_WORKBOOK_HEADERS : WORKBOOK_HEADERS;
  const keyColumn = headers.length;
  let validHeaders = headers.every((header, index) => literal(sheet.getCell(1, index + 1).value) === header);
  const seen = new Set<string>();
  // Legacy screenshots can span many completely empty rows. Do not create
  // missing rows or cells up to the last formatted row of a sparse sheet.
  sheet.eachRow((line, row) => {
    line.eachCell((cell, column) => {
      if (column > keyColumn && cell.value != null && cell.value !== "") validHeaders = false;
    });
    if (row === 1) return;
    const chinese = literal(line.findCell(1)?.value);
    const english = literal(line.findCell(2)?.value);
    const keyPath = literal(line.findCell(keyColumn)?.value)?.trim();
    if (chinese === "" && english?.trim() === "" && keyPath === "") return;
    report.totalRows++;
    if (keyPath && selected && !selected.has(keyPath)) {
      report.ignoredRows++;
      return;
    }
    // ExcelJS resolves merged followers to the master's value. Treating
    // that as a translation would silently copy one row to a different key.
    // A merged legacy screenshot column, however, carries no translations.
    if ([1, 2, keyColumn].some(column => line.findCell(column)?.isMerged)) {
      issues.push({ code: "invalid_cell", row, keyPath, fatal: true,
        message: `第 ${row} 行存在合并单元格，请拆分中文、英文和 Key Path 列，逐行核对译文` });
      return;
    }
    if (keyPath === undefined || chinese === undefined || english === undefined) {
      const column = keyPath === undefined ? "Key Path" : chinese === undefined ? "中文" : "英文";
      issues.push({ code: "invalid_cell", row, keyPath, message: `第 ${row} 行${column}列必须为文本，请将公式、日期或错误值转换为纯文本`, fatal: true });
      return;
    }
    if (!keyPath) {
      issues.push({ code: "invalid_key", row, message: "Key Path 不能为空", fatal: true });
      return;
    }
    if (seen.has(keyPath)) {
      issues.push({ code: "duplicate_key", keyPath, row, message: `回稿中 Key Path 重复：${keyPath}`, fatal: true });
      return;
    }
    seen.add(keyPath);
    rows.push({ row, keyPath, chinese, english });
  });
  if (!validHeaders) {
    issues.push({ code: "invalid_headers", row: 1, fatal: true,
      message: `仅支持按顺序排列的三列（${WORKBOOK_HEADERS.join("、")}）或旧版四列（${LEGACY_WORKBOOK_HEADERS.join("、")}），不能添加其他列` });
  }
  if (!report.totalRows) issues.push({ code: "invalid_workbook", message: "回稿中没有词条", fatal: true });
  if (selected) {
    if (!selected.size) issues.push({ code: "invalid_key", message: "必须指定至少一个 Key Path", fatal: true });
    for (const keyPath of selected) {
      if (!seen.has(keyPath)) issues.push({ code: "missing_key", keyPath, message: `回稿缺少指定词条：${keyPath}`, fatal: true });
    }
  }
  return rows;
}

function catalogMap(entries: LocaleCatalogEntry[], issues: ImportIssue[]) {
  const result = new Map<string, LocaleCatalogEntry>();
  for (const entry of entries) {
    if (!entry.keyPath || entry.jsonPath.length === 0) {
      issues.push({ code: "invalid_key", keyPath: entry.keyPath, message: `目录中的 Key Path 或 JSON 路径无效：${entry.keyPath}`, fatal: true });
    } else if (result.has(entry.keyPath)) {
      issues.push({ code: "duplicate_key", keyPath: entry.keyPath, message: `语言包中存在重复 Key Path：${entry.keyPath}`, fatal: true });
    } else result.set(entry.keyPath, entry);
  }
  return result;
}

export async function importTranslationWorkbook(options: ImportWorkbookOptions): Promise<WorkbookImportReport> {
  const workbookPath = resolve(options.workbookPath);
  const issues: ImportIssue[] = [];
  const report: WorkbookImportReport = {
    workbookPath, totalRows: 0, translatedRows: 0, unchangedRows: 0,
    ignoredRows: 0, alreadyCurrentRows: 0, addedRows: 0, updatedRows: 0,
    changes: [], issues, canApply: false, applied: false, writtenFiles: [], targetFiles: [], backupFiles: [], previewId: "",
  };
  const digest = createHash("sha256");
  const selected = options.keys ? new Set(options.keys) : undefined;
  let rows: InputRow[];
  try {
    const bytes = await readFile(workbookPath);
    digest.update(bytes).update(JSON.stringify([resolve(options.englishRoot), selected && [...selected].sort()]));
    rows = inputRows(await readTranslationCells(bytes), selected, report);
  } catch (error) {
    issues.push({ code: "invalid_workbook", message: `无法读取回稿，请提供未加密的 .xlsx 文件。${error instanceof Error ? error.message : String(error)}`, fatal: true });
    return report;
  }
  if (!rows.length) return report;
  const keys = new Set(rows.map(row => row.keyPath));
  let source: ImportCatalog;
  try {
    source = typeof options.catalog === "function" ? await options.catalog([...keys]) : { entries: options.catalog };
  } catch (error) {
    issues.push({ code: "invalid_source", message: error instanceof Error ? error.message : String(error), fatal: true });
    return report;
  }
  digest.update(source.fingerprint ?? "");
  if (source.issues?.length) {
    const rowNumbers = new Map(rows.map(row => [row.keyPath, row.row]));
    for (const issue of source.issues) {
      issues.push({ ...issue, row: issue.row ?? (issue.keyPath ? rowNumbers.get(issue.keyPath) : undefined) });
    }
  }
  const catalog = catalogMap(source.entries, issues);
  const invalid = new Set(issues.filter(issue => issue.fatal).map(issue => issue.keyPath));
  const candidates: TranslationChange[] = [];
  for (const input of rows) {
    const { keyPath, row, chinese, english } = input;
    if (invalid.has(keyPath)) continue;
    const expected = catalog.get(keyPath);
    if (!expected) {
      issues.push({ code: "unknown_key", keyPath, row, message: `当前项目或会话中不存在 Key Path：${keyPath}`, fatal: true });
    } else if (chinese !== expected.chinese) {
      issues.push({ code: "chinese_changed", keyPath, row, message: `中文列与当前项目不一致：${keyPath}`, fatal: true });
    } else if (!english.trim() || english === chinese) {
      report.unchangedRows++;
    } else {
      const mismatch = messageMismatch(chinese, english);
      if (mismatch) {
        issues.push({ code: "message_mismatch", keyPath, row, message: `${keyPath} · ${mismatch}`, fatal: true });
        continue;
      }
      candidates.push({ ...input, targetFile: expected.targetFile, jsonPath: expected.jsonPath });
    }
  }
  if (!selected && options.warnMissing !== false) {
    for (const keyPath of catalog.keys()) {
      if (!keys.has(keyPath)) issues.push({ code: "missing_key", keyPath, message: `回稿中缺少 Key Path：${keyPath}`, fatal: false });
    }
  }
  const { staged, changes, alreadyCurrentRows } = await prepareTargets(options.englishRoot, candidates, catalog, issues, digest);
  report.changes = changes;
  report.alreadyCurrentRows = alreadyCurrentRows;
  report.unchangedRows += alreadyCurrentRows;
  report.translatedRows = changes.length;
  report.addedRows = changes.filter(change => change.previousEnglish === undefined).length;
  report.updatedRows = changes.length - report.addedRows;
  report.targetFiles = staged.map(file => file.targetFile).sort();
  report.previewId = digest.update(JSON.stringify(changes)).digest("hex");
  if (options.previewId !== undefined && options.previewId !== report.previewId) {
    issues.push({ code: "preview_changed", message: "预检后回稿、选区或语言包已变化，请重新预检并确认差异", fatal: true });
  }
  report.canApply = !issues.some(issue => issue.fatal);
  if (options.apply && report.canApply) {
    try {
      await commitTargets(options, staged, report.backupFiles, source.verifySources);
      report.applied = true;
      report.writtenFiles = report.targetFiles;
    } catch (error) {
      issues.push({ code: error instanceof PreviewChanged ? "preview_changed" : "write_failed",
        message: error instanceof Error ? error.message : String(error), fatal: true });
      report.canApply = false;
    }
  }
  return report;
}
