import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { HtmlRow } from "./html/export.js";
import type { WorkbookExportRow } from "./types.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function imageExtension(file: string): "png" | "jpeg" | undefined {
  const extension = extname(file).toLowerCase();
  if (extension === ".png") return "png";
  if (extension === ".jpg" || extension === ".jpeg") return "jpeg";
  return undefined;
}

function imageMatchesExtension(buffer: Buffer, extension: "png" | "jpeg"): boolean {
  if (extension === "png") {
    return buffer.length >= 8
      && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
  }
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function pngDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length < 24) return undefined;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return undefined;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2) return undefined;
    if (
      marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    ) {
      if (offset + 9 > buffer.length) return undefined;
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + segmentLength;
  }
  return undefined;
}

function imageDimensions(
  buffer: Buffer,
  extension: "png" | "jpeg",
): { width: number; height: number } | undefined {
  return extension === "png" ? pngDimensions(buffer) : jpegDimensions(buffer);
}

/** Only the offline HTML receives image data. Validate the bytes before embedding. */
export async function readScreenshot(source: WorkbookExportRow): Promise<HtmlRow["image"]> {
  const file = source.screenshotPath;
  if (!file) return undefined;
  const extension = imageExtension(file);
  if (!extension) throw new Error(`Unsupported screenshot format: ${file}`);

  let buffer: Buffer;
  try {
    buffer = await readFile(resolve(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    console.warn(`[collect-i18n] screenshot missing on disk, leaving HTML cell empty: ${file}`);
    return undefined;
  }
  if (!imageMatchesExtension(buffer, extension)) {
    throw new Error(`Screenshot content does not match its extension: ${file}`);
  }
  if (source.screenshotSha256 && createHash("sha256").update(buffer).digest("hex") !== source.screenshotSha256) {
    throw new Error(`Screenshot integrity check failed for Key Path: ${source.keyPath}`);
  }
  const dimensions = imageDimensions(buffer, extension);
  if (!dimensions?.width || !dimensions.height) {
    throw new Error(`Unable to read screenshot dimensions: ${file}`);
  }
  return { base64: buffer.toString("base64"), extension, ...dimensions };
}
