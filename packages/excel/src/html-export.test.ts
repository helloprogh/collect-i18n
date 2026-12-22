import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { exportTranslationWorkbook, htmlPathForWorkbook } from "./export-workbook.js";
import type { WorkbookExportRow } from "./types.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAADklEQVR4nGP4jwQYkDkANvEX6SAXxcIAAAAASUVORK5CYII=", "base64");
const row = (keyPath: string, options: Partial<WorkbookExportRow> = {}): WorkbookExportRow => ({
  keyPath, chinese: "保存", english: "ignored", targetFile: "/local/business.json", jsonPath: [keyPath], ...options,
});

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "collect-table-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("keeps the three workbook columns in sync with HTML while retaining annotations and images in HTML only", async () => {
  const pending = join(root, "missing.png");
  const path = join(root, "first.png");
  const tall = Buffer.from(png);
  tall.writeUInt32BE(900, 20);
  await writeFile(path, tall);
  const output = await exportTranslationWorkbook([
    row("x.deprecated", { deprecated: true }),
    row("x.d", { screenshotPath: path }),
    row("x.c", { screenshotPath: pending }),
    row("x.e", { manualReason: "needs_manual" }),
    row("x.f", { manualReason: "unresolved_dynamic_source" }),
    row("x.b", { nonVisual: true }),
    row("x.a", { deadKey: true }),
  ], join(root, "sub.dir", "copy.zh.XLSX"));
  expect(output.htmlPath).toBe(join(root, "sub.dir", "copy.zh.html"));
  const html = await readFile(output.htmlPath, "utf8");
  const body = html.split("<tbody>")[1]!.split("</tbody>")[0]!;
  const lines = body.trim().split("\n");
  expect(lines).toHaveLength(7);
  expect(html).toContain("<strong>1</strong> 张截图");
  expect(html).toContain("原图 4 × 900 px");
  expect(html).toContain("data:image/png;base64," + tall.toString("base64"));
  expect(html).not.toContain(root);
  expect(html).not.toContain("business.json");
  expect(html).not.toContain("ignored");
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(output.outputPath);
  const records: string[][] = [];
  book.worksheets[0]!.eachRow((r, i) => {
    if (i > 1) records.push([1, 2, 3].map(c => r.getCell(c).text));
  });
  const htmlCells = lines.map(line => [...line.matchAll(/<td [^>]+>(.*?)<\/td>/g)].map(m => m[1]!.replace(/<[^>]+>/g, "")));
  expect(htmlCells.map(fields => fields[2])).toEqual(["非可视", "", "", "人工", "动态键", "死键", "词条废弃"]);
  expect(htmlCells.map(([chinese, english, , key]) => [chinese, english, key])).toEqual(records);
  expect([...html.matchAll(/class="heading"><i>.<\/i><span>(.*?)<\/span>/g)].map(match => match[1]))
    .toEqual(["中文", "英文", "截图", "Key Path"]);
});

it("escapes HTML in text, key and image attributes and allows only the embedded viewer script", async () => {
  const screenshotPath = join(root, "safe.png");
  await writeFile(screenshotPath, png);
  const chinese = '</td></tr><script>window.bad=1</script> & "保存"';
  const { htmlPath } = await exportTranslationWorkbook([
    row('evil"><img src=x onerror="bad()', { chinese, screenshotPath }),
  ], join(root, "output.xlsx"));
  const html = await readFile(htmlPath, "utf8");
  expect(html.match(/<script>/g)).toHaveLength(1);
  expect(html).toContain("&lt;script&gt;window.bad=1&lt;/script&gt; &amp; &quot;保存&quot;");
  expect(html).toContain('alt="evil&quot;&gt;&lt;img src=x onerror=&quot;bad()"');
  expect(html).not.toContain('<img src=x');
  const script = html.split("<script>")[1]!.split("</script>")[0]!;
  expect(html).toContain("script-src 'sha256-" + createHash("sha256").update(script).digest("base64") + "'");
  expect(html).toContain("default-src 'none'");
});

it("handles no screenshots, empty and reduced scopes, and leaves the previous pair on failed image validation", async () => {
  const file = join(root, "report.xlsx");
  expect(htmlPathForWorkbook(join(root, "report"))).toBe(join(root, "report.html"));
  const { htmlPath } = await exportTranslationWorkbook([], file);
  expect(await readFile(htmlPath, "utf8")).toContain("<tbody></tbody>");
  await exportTranslationWorkbook([row("form.a"), row("form.b")], file);
  await exportTranslationWorkbook([row("form.a")], file);
  const original = await readFile(file);
  const html = await readFile(htmlPath, "utf8");
  expect(html).toContain("form.a");
  expect(html).not.toContain("form.b");
  expect(html).toMatch(/id="shotCopy"[^>]*disabled/);
  expect(html).not.toContain("data:image/");
  const screenshotPath = join(root, "photo.png");
  await writeFile(screenshotPath, png);
  await expect(exportTranslationWorkbook([
    row("form.c", { screenshotPath, screenshotSha256: "mismatch" }),
  ], file)).rejects.toThrow("integrity check");
  expect(await readFile(htmlPath, "utf8")).toBe(html);
  expect((await readFile(file)).equals(original)).toBe(true);
});

it("preserves an unrelated HTML file and restores generated HTML when the workbook cannot be replaced", async () => {
  const path = join(root, "index.xlsx");
  const htmlPath = join(root, "index.html");
  await writeFile(htmlPath, "<p>business app</p>");
  await expect(exportTranslationWorkbook([row("a")], path)).rejects.toThrow("同名 HTML");
  await expect(exportTranslationWorkbook([row("a")], htmlPath)).rejects.toThrow("Excel 输出路径");
  expect(await readFile(htmlPath, "utf8")).toBe("<p>business app</p>");
  expect(await readdir(root)).toEqual(["index.html"]);

  const file = join(root, "output.xlsx");
  const exported = await exportTranslationWorkbook([row("a")], file);
  const previous = await readFile(exported.htmlPath, "utf8");
  await rm(file);
  await mkdir(file);
  await expect(exportTranslationWorkbook([row("b")], file)).rejects.toThrow();
  expect(await readFile(exported.htmlPath, "utf8")).toBe(previous);
  expect((await readdir(root)).sort()).toEqual(["index.html", "output.html", "output.xlsx"]);
});
