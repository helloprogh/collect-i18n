import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type ExcelJS from "exceljs";
import JSZip from "jszip";

const EMU_PER_PIXEL = 9525;
const POINTS_PER_PIXEL = 72 / 96;
const MARGIN = 8;
const MAX_COLUMN_WIDTH = 255;
const MAX_ROW_POINTS = 409;

export function addScreenshot(
  sheet: ExcelJS.Worksheet, row: ExcelJS.Row, imageId: number,
  size: { width: number; height: number }, keyPath: string,
): void {
  // Excel's default font uses ~7 pixels per column character. Leave a little
  // extra space for rounding. For ultra-wide images keep the key ABOVE the
  // picture, which is allowed to extend past the maximum column width.
  const width = Math.ceil((size.width + MARGIN * 2) / 7);
  const column = sheet.getColumn(3);
  column.width = Math.max(column.width ?? 0, Math.min(width, MAX_COLUMN_WIDTH));
  const overflow = width > MAX_COLUMN_WIDTH;
  row.alignment = { vertical: "top", wrapText: true };
  if (overflow) row.getCell(4).alignment = { vertical: "top", shrinkToFit: true };
  const top = overflow ? 32 : MARGIN;

  // Reserve height without merging or duplicating translation cells. A single
  // one-cell anchor spans these rows and keeps the source size when copied.
  const points = Math.ceil((top + size.height + MARGIN) * POINTS_PER_PIXEL);
  const count = Math.ceil(points / MAX_ROW_POINTS);
  if (row.number + count - 1 > 1_048_576) throw new Error(`截图超出 Excel 行数限制，请分批导出：${keyPath}`);
  const height = Math.max(sheet.properties.defaultRowHeight, Math.ceil(points / count));
  for (let i = 0; i < count; i++) sheet.getRow(row.number + i).height = height;

  sheet.addImage(imageId, {
    tl: {
      nativeCol: 2, nativeRow: row.number - 1,
      nativeColOff: MARGIN * EMU_PER_PIXEL, nativeRowOff: top * EMU_PER_PIXEL,
    },
    ext: size,
  } as unknown as Parameters<typeof sheet.addImage>[1]);
}

// ExcelJS 4 hard-codes print compression and writes editAs on oneCellAnchor,
// where it is invalid. Change only OOXML metadata, never decode the image data.
export async function writeWorkbook(workbook: ExcelJS.Workbook, file: string, imageCount: number): Promise<void> {
  if (!imageCount) return workbook.xlsx.writeFile(file);
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const book = await zip.file("xl/workbook.xml")!.async("string");
  zip.file("xl/workbook.xml", book.replace("<workbookPr ", '<workbookPr autoCompressPictures="0" '));
  const drawing = "xl/drawings/drawing1.xml";
  const xml = await zip.file(drawing)!.async("string");
  zip.file(drawing, xml.replaceAll('cstate="print"', 'cstate="none"')
    .replaceAll('<xdr:oneCellAnchor editAs="oneCell">', '<xdr:oneCellAnchor>'));
  await pipeline(zip.generateNodeStream({ compression: "DEFLATE" }), createWriteStream(file));
}
