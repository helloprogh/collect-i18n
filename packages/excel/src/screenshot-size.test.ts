import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { expect, it } from "vitest";
import { exportTranslationWorkbook } from "./export-workbook.js";
import { importTranslationWorkbook } from "./import-workbook.js";
import { WORKBOOK_HEADERS, type WorkbookExportRow } from "./types.js";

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
    await exportTranslationWorkbook(catalog, workbookPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const cell = workbook.worksheets[0]!.getCell("B2");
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

it("keeps consecutive screenshots at native size and imports the last key after blank rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "collect-i18n-sizes-"));
  try {
    const workbookPath = join(root, "translations.xlsx");
    const targetFile = join(root, "en-us.json");
    const images = [
      { key: "b", width: 1440, height: 900, next: "c" },
      { key: "c", width: 1920, height: 1080, next: "d" },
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
    expect(exported).toMatchObject({ rowCount: 4, imageCount: 2, stats: { total: 4, captured: 2 } });

    const zip = await JSZip.loadAsync(await readFile(workbookPath));
    const book = await zip.file("xl/workbook.xml")!.async("string");
    const drawing = await zip.file("xl/drawings/drawing1.xml")!.async("string");
    expect(book).toContain('autoCompressPictures="0"');
    expect(drawing).not.toContain("editAs=");
    expect(drawing.match(/cstate="none"/g)).toHaveLength(2);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    expect(workbook.worksheets).toHaveLength(1);
    const sheet = workbook.worksheets[0]!;
    expect(sheet.columnCount).toBe(4);
    expect(sheet.actualRowCount).toBe(5);
    expect(sheet.views[0]?.zoomScale).toBe(75);
    expect(sheet.getColumn(3).width).toBe(255);
    expect(sheet.autoFilter).toBeUndefined();
    expect([1, 2, 3, 4].map((column) => sheet.getCell(1, column).text)).toEqual(WORKBOOK_HEADERS);
    const rows = new Map<string, number>();
    for (let i = 2; i <= sheet.rowCount; i++) {
      const row = sheet.getRow(i);
      expect(row.height ?? sheet.properties.defaultRowHeight).toBeLessThanOrEqual(409);
      const key = row.getCell(4).text;
      if (key) {
        expect(rows.has(key)).toBe(false);
        rows.set(key, i);
      } else {
        for (let col = 1; col <= 4; col++) expect(row.getCell(col).text).toBe("");
      }
    }
    expect([...rows.keys()]).toEqual(["a", "b", "c", "d"]);
    expect(sheet.getImages()).toHaveLength(2);
    for (const { key, width, height, next } of images) {
      const firstRow = rows.get(key)!;
      const nextRow = rows.get(next)!;
      expect(nextRow).toBeGreaterThan(firstRow + 1);
      const image = sheet.getImages().find(({ range }) => range.tl.nativeRow === firstRow - 1)!;
      expect(image.range).toMatchObject({ tl: { nativeCol: 2 }, ext: { width, height } });
      expect(workbook.getImage(Number(image.imageId)).buffer).toEqual(png(width, height));
      // Row heights are points. Drawing offsets are EMUs (9,525 per pixel at 96 DPI).
      const top = image.range.tl.nativeRowOff / 9525;
      if (width === 1920) {
        // At Excel's maximum column width, the image reaches into D. Keep the key above it.
        expect(sheet.getCell(firstRow, 4).alignment.vertical).toBe("top");
        expect(top).toBeGreaterThanOrEqual(30);
      }
      let availablePoints = 0;
      for (let i = firstRow; i < nextRow; i++) {
        availablePoints += sheet.getRow(i).height ?? sheet.properties.defaultRowHeight;
      }
      expect(availablePoints * 96 / 72).toBeGreaterThanOrEqual(height + top);
    }

    sheet.getCell(rows.get("d")!, 2).value = "Last";
    await workbook.xlsx.writeFile(workbookPath);
    const report = await importTranslationWorkbook({ workbookPath, catalog, englishRoot: root, apply: true });
    expect(report).toMatchObject({ applied: true, issues: [], totalRows: 4, translatedRows: 1, unchangedRows: 3 });
    expect(JSON.parse(await readFile(targetFile, "utf8"))).toEqual({ d: "Last" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
