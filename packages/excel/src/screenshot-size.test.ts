import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { expect, it } from "vitest";
import { exportTranslationWorkbook } from "./export-workbook.js";
import { importTranslationWorkbook } from "./import-workbook.js";
import { LEGACY_WORKBOOK_HEADERS, WORKBOOK_HEADERS, type WorkbookExportRow } from "./types.js";

// A real, one-bit grayscale PNG keeps full-viewport fixtures small.
function png(width: number, height: number): Buffer {
  function chunk(type: string, data: Buffer) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  const pixels = Buffer.alloc((1 + Math.ceil(width / 8)) * height);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

it("imports translations after an editor saves drawings with a default namespace", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-i18n-drawings-"));
  try {
    const workbookPath = join(root, "translations.xlsx");
    const screenshotPath = join(root, "save.png");
    await writeFile(screenshotPath, png(1440, 900));
    const catalog = [{
      keyPath: "form.save", chinese: "保存", targetFile: join(root, "form.json"),
      jsonPath: ["save"], screenshotPath,
    }];
    // Recreate a legacy four-column return file with an actual drawing.
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Translations");
    sheet.addRow([...LEGACY_WORKBOOK_HEADERS]);
    sheet.addRow(["保存", "", "", "form.save"]);
    const imageId = workbook.addImage({ filename: screenshotPath, extension: "png" });
    sheet.addImage(imageId, "C2:C3");
    const cell = sheet.getCell("B2");
    cell.value = { text: "Save", hyperlink: "https://example.com/save" };
    cell.note = "Keep the button short"; // ExcelJS uses a separate VML drawing for notes.

    // openpyxl writes <wsDr xmlns="..."> instead of <xdr:wsDr xmlns:xdr="...">.
    const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
    const path = "xl/drawings/drawing1.xml";
    const xml = await zip.file(path)!.async("string");
    zip.file(path, xml.replace("xmlns:xdr=", "xmlns=").replaceAll("xdr:", ""));
    const saved = await zip.generateAsync({ type: "nodebuffer" });
    await writeFile(workbookPath, saved);
    const report = await importTranslationWorkbook({ workbookPath, catalog, englishRoot: root });
    expect(report).toMatchObject({
      canApply: true, issues: [], changes: [{ keyPath: "form.save", english: "Save" }],
    });
    expect(await readFile(workbookPath)).toEqual(saved);

    workbook.addWorksheet("Extra", { state: "veryHidden" });
    await workbook.xlsx.writeFile(workbookPath);
    const invalid = await importTranslationWorkbook({ workbookPath, catalog, englishRoot: root });
    expect(invalid.canApply).toBe(false);
    expect(invalid.issues).toContainEqual(expect.objectContaining({ code: "invalid_workbook" }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("preserves full-size screenshots only in HTML and keeps one compact, editable Excel row per key", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-i18n-sizes-"));
  try {
    const workbookPath = join(root, "translations.xlsx");
    const targetFile = join(root, "en-us.json");
    const images = [
      { key: "b", width: 1440, height: 900 },
      { key: "c", width: 1920, height: 1080 },
    ];
    const catalog: WorkbookExportRow[] = ["d", "b", "a", "c"].map((keyPath) => ({
      keyPath, chinese: `词条${keyPath}`, targetFile, jsonPath: [keyPath],
    }));
    for (const { key, width, height } of images) {
      const file = join(root, `${key}.png`);
      await writeFile(file, png(width, height));
      catalog.find((item) => item.keyPath === key)!.screenshotPath = file;
    }
    const exported = await exportTranslationWorkbook(catalog, workbookPath);
    expect(exported).toMatchObject({ rowCount: 4, imageCount: 0, htmlImageCount: 2, stats: { total: 4, captured: 2 } });
    const html = await readFile(exported.htmlPath, "utf8");
    for (const { width, height } of images) {
      expect(html).toContain(png(width, height).toString("base64"));
      expect(html).toContain(`data-width="${width}" data-height="${height}"`);
    }

    const zip = await JSZip.loadAsync(await readFile(workbookPath));
    expect(zip.file(/^xl\/(media|drawings)\//)).toHaveLength(0);
    const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(xml).not.toMatch(/<drawing|<mergeCells/);
    expect(xml).toContain('autoFilter ref="A1:C5"');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const sheet = workbook.worksheets[0]!;
    expect(sheet.rowCount).toBe(5);
    expect(sheet.columnCount).toBe(3);
    expect(sheet.getImages()).toHaveLength(0);
    expect([1, 2, 3].map(column => sheet.getCell(1, column).text)).toEqual(WORKBOOK_HEADERS);
    for (const [offset, key] of ["a", "b", "c", "d"].entries()) {
      const row = sheet.getRow(offset + 2);
      expect(row.getCell(3).text).toBe(key);
      expect(row.getCell(2).numFmt).toBe("@");
      expect(row.height ?? sheet.properties.defaultRowHeight).toBeLessThanOrEqual(24);
    }
    sheet.getCell("B5").value = "Last";
    await workbook.xlsx.writeFile(workbookPath);
    const report = await importTranslationWorkbook({ workbookPath, catalog, englishRoot: root, apply: true });
    expect(report).toMatchObject({ applied: true, issues: [], totalRows: 4, translatedRows: 1, unchangedRows: 3 });
    expect(JSON.parse(await readFile(targetFile, "utf8"))).toEqual({ d: "Last" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
