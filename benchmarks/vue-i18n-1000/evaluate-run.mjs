import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import ExcelJS from '../../packages/excel/node_modules/exceljs/excel.js'

const [workbookArgument, databaseArgument] = process.argv.slice(2)
if (!workbookArgument || !databaseArgument) {
  throw new Error('Usage: node evaluate-run.mjs <workbook.xlsx> <state.sqlite>')
}

const workbookPath = resolve(workbookArgument)
const htmlPath = workbookPath.replace(/\.xlsx$/i, '') + '.html'
const databasePath = resolve(databaseArgument)
const workbook = new ExcelJS.Workbook()
await workbook.xlsx.readFile(workbookPath)
const sheet = workbook.getWorksheet('Translations')
if (!sheet) throw new Error('Missing Translations worksheet')

const headers = sheet.getRow(1).values.slice(1)
const expectedHeaders = ['中文', '英文', 'Key Path']
const keys = new Set()
let equalLanguageRows = 0
let populatedRows = 0
for (let row = 2; row <= sheet.rowCount; row += 1) {
  const chinese = sheet.getCell(row, 1).text
  const english = sheet.getCell(row, 2).text
  const keyPath = sheet.getCell(row, 3).text
  if (!keyPath) continue
  populatedRows += 1
  keys.add(keyPath)
  if (chinese === english) equalLanguageRows += 1
}

const database = new DatabaseSync(databasePath, { readOnly: true })
const session = database.prepare('SELECT id, created_at, updated_at, status FROM sessions ORDER BY created_at DESC LIMIT 1').get()
if (!session) throw new Error('No validation session found')
const evidenceRows = database.prepare(`
  SELECT key_path, screenshot_path, data_json, captured_at
  FROM evidence
  WHERE session_id=?
  ORDER BY captured_at DESC
`).all(session.id)
const evidenceHashes = new Map()
for (const row of evidenceRows) {
  const data = JSON.parse(row.data_json)
  const hashes = evidenceHashes.get(row.key_path) ?? new Set()
  if (typeof data.screenshotSha256 === 'string') hashes.add(data.screenshotSha256)
  evidenceHashes.set(row.key_path, hashes)
}

// The exporter terminates each table row with a newline. Read one row at
// a time so a thousand full-resolution screenshots never need to fit in
// a single JS string. Translations themselves can contain newlines.
async function* htmlRows(path) {
  let row = ''
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!row && !line.includes('<tr><th scope="row"')) continue
    row += line
    if (line.endsWith('</tr>')) {
      yield row
      row = ''
    } else {
      row += '\n'
    }
  }
}

const imageKeys = new Set()
const mismatches = []
let htmlRowCount = 0
let htmlImageCount = 0
for await (const row of htmlRows(htmlPath)) {
  const rowNumber = ++htmlRowCount + 1
  const keyPath = sheet.getCell(rowNumber, 3).text
  const escapedKey = keyPath.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
  if (!keyPath || !row.endsWith(`<code>${escapedKey}</code></td></tr>`)) {
    mismatches.push({ rowNumber, keyPath, reason: 'html_key_mismatch' })
  }
  const images = [...row.matchAll(/<img [^>]*src="data:image\/(?:png|jpeg);base64,([^"]+)"/g)]
  htmlImageCount += images.length
  if (!images.length && !evidenceHashes.has(keyPath) && !row.includes('<img ')) continue
  if (images.length !== 1 || !row.includes(`alt="${escapedKey}"`)) {
    mismatches.push({ rowNumber, keyPath, reason: 'missing_or_invalid_image' })
    continue
  }
  const hash = createHash('sha256').update(Buffer.from(images[0][1], 'base64')).digest('hex')
  if (!evidenceHashes.get(keyPath)?.has(hash)) {
    mismatches.push({ rowNumber, keyPath, hash, reason: 'image_not_owned_by_row_key' })
  } else {
    imageKeys.add(keyPath)
  }
}

const statusCounts = Object.fromEntries(
  database.prepare(`
    SELECT status, COUNT(*) count
    FROM tasks
    WHERE session_id=?
    GROUP BY status
    ORDER BY status
  `).all(session.id).map((row) => [row.status, Number(row.count)]),
)
const imageCount = sheet.getImages().length
const report = {
  ok:
    JSON.stringify(headers) === JSON.stringify(expectedHeaders) &&
    sheet.columnCount === 3 && sheet.rowCount === 1_001 && !sheet.hasMerges &&
    populatedRows === 1_000 &&
    keys.size === 1_000 &&
    equalLanguageRows === 1_000 &&
    imageCount === 0 && !workbook.model.media?.length &&
    htmlRowCount === populatedRows &&
    htmlImageCount > 0 && htmlImageCount === imageKeys.size && imageKeys.size === evidenceHashes.size &&
    mismatches.length === 0,
  workbookPath,
  htmlPath,
  headers,
  populatedRows,
  uniqueKeys: keys.size,
  equalLanguageRows,
  imageCount,
  htmlImageCount,
  uniqueImageKeys: imageKeys.size,
  imageBindingAccuracy: imageKeys.size / Math.max(1, htmlImageCount, evidenceHashes.size),
  mismatches: mismatches.slice(0, 20),
  statusCounts,
  session,
}
console.log(JSON.stringify(report, null, 2))
if (!report.ok) process.exitCode = 1
