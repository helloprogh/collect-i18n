import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { importTranslationWorkbook } from "./import-workbook.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "collect-i18n-return-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function fixture() {
  const englishRoot = join(root, "en-us");
  const targetFile = join(englishRoot, "orders.json");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Translations");
  const options = {
    workbookPath: join(root, "return.xlsx"),
    englishRoot,
    catalog: [
      { keyPath: "orders.save", chinese: "保存", jsonPath: ["save"], targetFile },
      { keyPath: "orders.cancel", chinese: "取消", jsonPath: ["cancel"], targetFile },
    ],
  };
  return { workbook, sheet, options, targetFile };
}

const current = ["中文", "英文", "Key Path"];
const legacy = ["中文", "英文", "截图", "Key Path"];

it.each([{ headers: current, columns: 3 }, { headers: legacy, columns: 4 }])(
  "previews and applies a $columns-column return sheet using the last column for keys",
  async ({ headers, columns }) => {
    const { workbook, sheet, options, targetFile } = fixture();
    sheet.addRow(headers);
    const old = columns === 4;
    sheet.addRow(old ? ["取消", "Cancel", "", "orders.cancel"] : ["取消", "Cancel", "orders.cancel"]);
    if (old) sheet.addRow([]).height = 300;
    sheet.addRow(old ? ["保存", "Save", "待补拍", "orders.save"] : ["保存", "Save", "orders.save"]);
    if (old) {
      sheet.mergeCells("C2:C3");
      const imageId = workbook.addImage({
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        extension: "png",
      });
      sheet.addImage(imageId, "C2:C3");
    }
    await workbook.xlsx.writeFile(options.workbookPath);

    const preview = await importTranslationWorkbook(options);
    expect(preview).toMatchObject({
      totalRows: 2, translatedRows: 2, canApply: true, applied: false, issues: [],
      changes: [{ keyPath: "orders.cancel", row: 2 }, { keyPath: "orders.save", row: old ? 4 : 3 }],
    });
    await expect(readFile(targetFile)).rejects.toMatchObject({ code: "ENOENT" });
    const report = await importTranslationWorkbook({ ...options, apply: true });
    expect(report).toMatchObject({ applied: true, writtenFiles: [targetFile] });
    expect(JSON.parse(await readFile(targetFile, "utf8"))).toEqual({ cancel: "Cancel", save: "Save" });
  },
);

it.each([
  { headers: current, row: ["保存", "Save", "orders.save", "unexpected"] },
  { headers: current, row: ["保存", "Save", "", "orders.save"] },
  { headers: current, row: ["保存", "Save", "orders.save", "", "", "unexpected"] },
  { headers: legacy, row: ["保存", "Save", "orders.save"], code: "invalid_key" },
  { headers: legacy, row: ["保存", "Save", "", "orders.save", "unexpected"] },
  { headers: ["中文", "英文", "截图"], row: ["保存", "Save", "orders.save"] },
  { headers: ["中文", "英文", "Key Path", "截图"], row: ["保存", "Save", "orders.save"] },
  { headers: ["英文", "中文", "Key Path"], row: ["保存", "Save", "orders.save"] },
])("blocks inconsistent columns on apply for $headers with $row", async ({ headers, row, code }) => {
  const { workbook, sheet, options, targetFile } = fixture();
  sheet.addRows([headers, row]);
  await workbook.xlsx.writeFile(options.workbookPath);
  const report = await importTranslationWorkbook({ ...options, apply: true });
  expect(report).toMatchObject({ canApply: false, applied: false, writtenFiles: [] });
  expect(report.issues).toContainEqual(expect.objectContaining({ code: code ?? "invalid_headers", fatal: true }));
  await expect(readFile(targetFile)).rejects.toMatchObject({ code: "ENOENT" });
});
