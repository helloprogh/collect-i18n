import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { importTranslationWorkbook } from "./import-workbook.js";
import { messageMismatch } from "./messages.js";
import { WORKBOOK_HEADERS, type LocaleCatalogEntry } from "./types.js";

let root: string;
let file: string;
let english: string;
let target: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "collect-import-safety-"));
  file = join(root, "return.xlsx");
  english = join(root, "en-us");
  target = join(english, "page.json");
  await mkdir(english);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function setup(rows: ExcelJS.CellValue[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("翻译");
  sheet.addRow([...WORKBOOK_HEADERS]);
  const catalog: LocaleCatalogEntry[] = rows.map(row => {
    sheet.addRow(row);
    return { chinese: String(row[0]), keyPath: String(row[2]), jsonPath: String(row[2]).split("."), targetFile: target };
  });
  await workbook.xlsx.writeFile(file);
  return { workbookPath: file, englishRoot: english, catalog };
}

it.each([
  ["您好，{name}（{0}）", "{0} · Hi {name}", true],
  ["{name} 点击 {button}", "Click {button}", false],
  ["选择 {0}", "Select {1}", false],
  ["名字 {user}", "Name {user", false],
  ["前往 @.lower:common.link", "Open @.lower:common.link", true],
  ["前往 @:common.link", "Open @:some.other", false],
  ["发送至 a{'@'}b.com", "Send to a{'@'}b.com", true],
  ["没结果 | 共 {n} 条", "None | One | {n} results", true],
  ["没结果 | 共 {n} 条", "{n} results", false],
  ["错误 {code}", "Error {code} {item}", false],
])("validates Vue I18n tokens in %s → %s", (source, translation, valid) => {
  expect(!messageMismatch(source, translation)).toBe(valid);
});

it("blocks cached formulas, dates, spreadsheet errors and lost placeholders with row numbers", async () => {
  const options = await setup([
    ["保存", { formula: "1+1", result: 2 }, "save"],
    ["取消", { error: "#VALUE!" }, "cancel"],
    ["时间", new Date(2026, 1, 1), "time"],
    ["欢迎 {user}", "Welcome", "welcome"],
    ["有效", "Valid", "valid"],
  ]);
  const result = await importTranslationWorkbook({ ...options, apply: true });
  expect(result.applied).toBe(false);
  expect(result.issues.filter(item => item.code === "invalid_cell").map(item => item.row)).toEqual([2, 3, 4]);
  expect(result.issues).toContainEqual(expect.objectContaining({ row: 5, code: "message_mismatch", keyPath: "welcome" }));
  expect(await readdir(english)).toEqual([]);
});

it("never applies the value of a merged English cell to another Key", async () => {
  const options = await setup([["保存", "Save", "save"], ["取消", "Cancel", "cancel"]]);
  const workbook = await new ExcelJS.Workbook().xlsx.readFile(file);
  workbook.worksheets[0]!.mergeCells("B2:B3");
  await workbook.xlsx.writeFile(file);
  const result = await importTranslationWorkbook({ ...options, apply: true });
  expect(result.applied).toBe(false);
  expect(result.issues.filter(issue => issue.code === "invalid_cell").map(issue => issue.row)).toEqual([2, 3]);
  expect(await readdir(english)).toEqual([]);
});

it("applies selected rich text only, requires requested keys and treats repeat imports as no-ops", async () => {
  const options = await setup([
    ["保存", { richText: [{ text: "Sa" }, { text: "ve" }] }, "save"],
    ["取消", "Cancel", "cancel"],
  ]);
  const original = '{"save":"Old","keep":true}';
  await writeFile(target, original);
  const invalid = await importTranslationWorkbook({ ...options, keys: ["save", "missing"], apply: true });
  expect(invalid).toMatchObject({ applied: false, issues: [expect.objectContaining({ code: "missing_key", fatal: true })] });
  const request = { ...options, keys: ["save"], backupRoot: join(root, "backups") };
  const preview = await importTranslationWorkbook(request);
  expect(preview).toMatchObject({
    canApply: true, applied: false, ignoredRows: 1, updatedRows: 1, addedRows: 0, backupFiles: [],
    changes: [expect.objectContaining({ previousEnglish: "Old", english: "Save" })],
  });
  expect(await readFile(target, "utf8")).toBe(original);
  const result = await importTranslationWorkbook({ ...request, apply: true, previewId: preview.previewId });
  expect(result.applied).toBe(true);
  expect(await readFile(result.backupFiles[0]!, "utf8")).toBe(original);
  expect(await readFile(target, "utf8")).toBe('{"save":"Save","keep":true}');
  expect(await readdir(english)).toEqual(["page.json"]);
  expect(await importTranslationWorkbook({ ...request, apply: true })).toMatchObject({
    applied: true, alreadyCurrentRows: 1, translatedRows: 0, unchangedRows: 1, writtenFiles: [], backupFiles: [],
  });
});

it("refuses to write after a concurrent target edit during staging and rolls back earlier files", async () => {
  const options = await setup([["保存", "Save", "save"], ["关闭", "Close", "close"]]);
  const second = join(english, "menu.json");
  options.catalog[1]!.targetFile = second;
  await writeFile(target, '{"save":"V1"}');
  await writeFile(second, '{"close":"V1"}');
  const preview = await importTranslationWorkbook(options);
  await writeFile(target, '{"save":"V2"}');
  const stale = await importTranslationWorkbook({ ...options, apply: true, previewId: preview.previewId });
  expect(stale.issues.map(issue => issue.code)).toContain("preview_changed");
  expect(await readFile(target, "utf8")).toBe('{"save":"V2"}');
  const result = await importTranslationWorkbook({
    ...options, apply: true, backupRoot: join(root, "backups"),
    catalog: async () => ({ entries: options.catalog, verifySources: () => writeFile(second, '{"close":"new"}') }),
  });
  expect(result).toMatchObject({ applied: false, writtenFiles: [], issues: [expect.objectContaining({ code: "preview_changed" })] });
  expect(await readFile(target, "utf8")).toBe('{"save":"V2"}');
  expect(await readFile(second, "utf8")).toBe('{"close":"new"}');
  expect((await readdir(english)).sort()).toEqual(["menu.json", "page.json"]);
});

it.each(['{"form":false}', '{"form":{"save":{"title":"keep"}}}', '{"form":[]}', 'not json'])(
  "rejects structural conflicts during dry-run as well as apply (%s)", async original => {
    const options = await setup([["保存", "Save", "form.save"]]);
    await writeFile(target, original);
    const preview = await importTranslationWorkbook(options);
    expect(preview.canApply).toBe(false);
    const result = await importTranslationWorkbook({ ...options, apply: true });
    expect(result.issues).toEqual(preview.issues);
    expect(result.issues[0]).toMatchObject({ fatal: true, row: 2, keyPath: "form.save" });
    expect(await readFile(target, "utf8")).toBe(original);
  },
);

it("rejects links inside the root and invalid workbook bytes", async () => {
  const options = await setup([["保存", "Save", "save"]]);
  const original = join(root, "zh-cn");
  await mkdir(original);
  await symlink(original, join(english, "alias"), "junction");
  options.catalog[0]!.targetFile = join(english, "alias", "page.json");
  const blocked = await importTranslationWorkbook({ ...options, apply: true });
  expect(blocked.issues[0]?.code).toBe("invalid_target");
  expect(await readdir(original)).toEqual([]);
  await writeFile(file, "not really xlsx");
  const broken = await importTranslationWorkbook({ ...options, apply: true });
  expect(broken.issues[0]?.code).toBe("invalid_workbook");
});
