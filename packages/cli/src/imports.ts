import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { refreshArtifacts } from "./artifacts.js";
import { liveCatalog, type ImportScope } from "./import-catalog.js";
import { acquireImportLock } from "./service-lock.js";
import { privateDirectory, resolveStateRoot, sessionArtifacts, writePrivateJson } from "./state-root.js";

type ImportRequest = ImportScope & {
  apply?: boolean;
  previewId?: string;
} & ({ file: string } | { upload: Buffer } | { uploadId: string });

async function workbook(request: ImportRequest, stateRoot: string, directory: string) {
  if ("file" in request) return { workbookPath: resolve(request.file), uploadId: undefined };
  const dir = privateDirectory(stateRoot, join(directory, "workbooks"));
  const uploadId = "uploadId" in request ? request.uploadId : createHash("sha256").update(request.upload).digest("hex");
  if (!/^[a-f0-9]{64}$/.test(uploadId)) throw new Error("回稿文件标识无效，请重新上传");
  const workbookPath = join(dir, uploadId + ".xlsx");
  if ("upload" in request) {
    try {
      await writeFile(workbookPath, request.upload, { mode: 0o600, flag: "wx" });
      return { workbookPath, uploadId };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (!(await lstat(workbookPath)).isFile() ||
      createHash("sha256").update(await readFile(workbookPath)).digest("hex") !== uploadId) {
    throw new Error("已上传的回稿有变化，请重新上传");
  }
  return { workbookPath, uploadId };
}

/** Standalone imports don't open SQLite, bootstrap Vite, or require a scan.
 * Only an explicit session opts into additional snapshot/scope validation. */
export async function runImport(request: ImportRequest) {
  const { importTranslationWorkbook } = await import("@collect-i18n/excel");
  const { session, projectRoot, apply, previewId, keys } = request;
  const stateRoot = session ? dirname(session.store.databasePath) : resolveStateRoot(projectRoot);
  if (session && !session.store.session(session.id)) throw new Error(`会话不存在：${session.id}。可省略 --session 按当前语言包独立导入`);
  const directory = session ? sessionArtifacts(stateRoot, session.id).importsDir : join(stateRoot, "imports");
  const { workbookPath, uploadId } = await workbook(request, stateRoot, directory);
  const id = new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID().slice(0, 8);
  const root = privateDirectory(stateRoot, join(directory, id));
  const reportPath = join(root, "report.json");
  const backupRoot = join(root, "backups");
  const lock = apply ? acquireImportLock(stateRoot, id) : undefined;
  try {
    const result = await importTranslationWorkbook({
      workbookPath, englishRoot: projectRoot, apply, previewId, keys, backupRoot,
      catalog: selected => liveCatalog(request, selected),
    });
    const report = {
      ...result, reportPath, uploadId, sessionId: session?.id, mode: apply ? "apply" : "dry-run",
      issueCount: result.issues.length, fatalCount: result.issues.filter(issue => issue.fatal).length,
    };
    writePrivateJson(reportPath, report);
    if (session) refreshArtifacts(session.store, session.id);
    return report;
  } finally { lock?.release(); }
}

export function summarizeImport(report: Awaited<ReturnType<typeof runImport>>) {
  const { changes, issues, ...summary } = report;
  return { ...summary, issues: [...issues].sort((a, b) => Number(b.fatal) - Number(a.fatal)).slice(0, 20),
    sampleChanges: changes.slice(0, 5) };
}
