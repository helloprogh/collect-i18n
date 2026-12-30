import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, lstatSync, readdirSync } from "node:fs";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { ParsedTriggerPlan } from "@collect-i18n/runner";
import { isEvidenceFile, privateDirectory, sessionArtifacts, writePrivateJson } from "./state-root.js";
import type { StateStore } from "./store.js";

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/** Keep distinct attempts, including unsuccessful ones. Never put mock
 * payloads, clipboard data, login state or the Studio capability in the index. */
export function archivePlan(store: StateStore, sessionId: string, plan: ParsedTriggerPlan) {
  const stateRoot = dirname(store.databasePath);
  const { plansDir } = sessionArtifacts(stateRoot, sessionId);
  const label = plan.targetKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const path = join(privateDirectory(stateRoot, plansDir), `plan-${label}-${digest(plan)}.json`);
  writePrivateJson(path, plan);
  return path;
}

export function archiveBatch(store: StateStore, sessionId: string, report: object) {
  const stateRoot = dirname(store.databasePath);
  const { batchesDir } = sessionArtifacts(stateRoot, sessionId);
  const completedAt = new Date().toISOString();
  const path = join(privateDirectory(stateRoot, batchesDir), completedAt.replaceAll(":", "-") + "-" + randomUUID() + ".json");
  writePrivateJson(path, { version: 1, sessionId, completedAt, ...report });
  return path;
}

function jsonFiles(stateRoot: string, dir: string) {
  return readdirSync(privateDirectory(stateRoot, dir), { withFileTypes: true })
    .filter(item => item.isFile() && item.name.endsWith(".json"))
    .map(item => join(dir, item.name)).sort();
}

export function refreshArtifacts(store: StateStore, sessionId: string) {
  const stateRoot = dirname(store.databasePath);
  const snapshot = store.artifactSnapshot(sessionId);
  const artifacts = sessionArtifacts(stateRoot, sessionId);
  const plans = jsonFiles(stateRoot, artifacts.plansDir);
  const batches = jsonFiles(stateRoot, artifacts.batchesDir).reverse();
  const reports = importReports(stateRoot, artifacts.importsDir);
  writePrivateJson(artifacts.manifest, { version: 1, artifacts, plans, batches, reports, ...snapshot });
  const { tasks, remainingKeys, ...summary } = snapshot;
  return { ...summary, artifacts, plans, batches, reports, total: tasks.length, remaining: remainingKeys.length,
    captured: tasks.filter(task => task.status === "captured").length, sampleRemainingKeys: remainingKeys.slice(0, 20) };
}

export function importReports(stateRoot: string, dir = join(stateRoot, "imports")) {
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  return readdirSync(privateDirectory(stateRoot, dir), { withFileTypes: true })
    .filter(item => item.isDirectory())
    .map(item => join(dir, item.name, "report.json"))
    .filter(path => lstatSync(path, { throwIfNoEntry: false })?.isFile()).sort().reverse();
}

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
function hasPngHeader(bytes: Buffer): boolean {
  return bytes.length >= 24 && bytes.subarray(0, 8).equals(pngSignature) &&
    bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0;
}

/** Only reconstruct missing files directly in this session. Both the
 * destination and the expected bytes come from SQLite, never from HTML. */
async function restoreMissing(
  tasks: ReturnType<StateStore["artifactSnapshot"]>["tasks"], stateRoot: string, evidenceDir: string, html: string,
) {
  const pending = new Map<string, { keyPath: string; path: string }[]>();
  for (const { status, sha256, screenshotPath, keyPath } of tasks) {
    if (status !== "captured" || !sha256 || !screenshotPath || dirname(screenshotPath) !== evidenceDir ||
        !/\.png$/i.test(screenshotPath) || lstatSync(screenshotPath, { throwIfNoEntry: false })) continue;
    const group = pending.get(sha256) ?? [];
    group.push({ keyPath, path: screenshotPath });
    pending.set(sha256, group);
  }
  const restored: string[] = [];
  if (!pending.size) return restored;
  privateDirectory(stateRoot, evidenceDir);
  const { embeddedPngs } = await import("@collect-i18n/excel");
  for await (const bytes of embeddedPngs(html)) {
    if (!hasPngHeader(bytes)) continue;
    const hash = createHash("sha256").update(bytes).digest("hex");
    const group = pending.get(hash);
    if (!group) continue;
    const staging = join(evidenceDir, randomUUID() + ".tmp");
    try {
      await writeFile(staging, bytes, { mode: 0o600, flag: "wx" });
      for (const { keyPath, path } of group) {
        try {
          await copyFile(staging, path, constants.COPYFILE_EXCL);
          restored.push(keyPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
    } finally { await rm(staging, { force: true }); }
    pending.delete(hash);
    if (!pending.size) break;
  }
  return restored;
}

/** Explicit because a complete integrity audit may read many gigabytes.
 * This is read-only for the session database and for all existing evidence. */
export async function verifyArtifacts(store: StateStore, sessionId: string, restoreFrom?: string) {
  const stateRoot = dirname(store.databasePath);
  const { tasks } = store.artifactSnapshot(sessionId);
  const { root, evidenceDir, verificationPath } = sessionArtifacts(stateRoot, sessionId);
  privateDirectory(stateRoot, root);
  const problems: Array<{ keyPath: string; reason: string }> = [];
  const restoredKeys = restoreFrom ? await restoreMissing(tasks, stateRoot, evidenceDir, resolve(restoreFrom)) : undefined;
  let checked = 0;
  for (const { keyPath, screenshotPath, sha256, status } of tasks) {
    if (status !== "captured") continue;
    checked++;
    try {
      if (!screenshotPath) problems.push({ keyPath, reason: "missing" });
      else if (!await isEvidenceFile(stateRoot, sessionId, screenshotPath)) problems.push({ keyPath, reason: "invalid_path" });
      else if (!sha256) problems.push({ keyPath, reason: "missing_hash" });
      else {
        const bytes = await readFile(screenshotPath);
        if (!hasPngHeader(bytes)) {
          problems.push({ keyPath, reason: "invalid_png" });
        } else if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
          problems.push({ keyPath, reason: "hash_mismatch" });
        }
      }
    } catch (error) {
      problems.push({ keyPath, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" });
    }
  }
  const verification = {
    checkedAt: new Date().toISOString(), checked, verified: checked - problems.length,
    ok: problems.length === 0, problems, problemCount: problems.length, restoredKeys, restored: restoredKeys?.length,
  };
  writePrivateJson(verificationPath, { sessionId, ...verification });
  return verification;
}

export function artifactSummary(
  result: ReturnType<typeof refreshArtifacts>, verification?: Awaited<ReturnType<typeof verifyArtifacts>>,
) {
  const { plans, batches, reports, exports, ...summary } = result;
  return {
    ...summary, planCount: plans.length, batchCount: batches.length, reportCount: reports.length, exportCount: exports.length,
    latestBatch: batches[0], latestReport: reports[0], latestExport: exports[0],
    verification: verification && {
      ...verification, problems: verification.problems.slice(0, 20), restoredKeys: verification.restoredKeys?.slice(0, 20),
    },
  };
}

async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

export async function exportSessionFiles(store: StateStore, sessionId: string, output?: string, keys?: string[]) {
  const { exportTranslationWorkbook, htmlPathForWorkbook } = await import("@collect-i18n/excel");
  const rows = store.exportRows(sessionId, keys);
  const stateRoot = dirname(store.databasePath);
  const { exportsDir } = sessionArtifacts(stateRoot, sessionId);
  const suffix = keys ? "-" + digest(rows.map(row => row.keyPath)) : "";
  const checkDestination = async (path: string) => {
    for (const target of [path, htmlPathForWorkbook(path)]) {
      const info = lstatSync(target, { throwIfNoEntry: false });
      if (info && !info.isFile()) throw new Error(`导出路径不能是符号链接或目录：${target}`);
    }
    return lstatSync(path, { throwIfNoEntry: false }) ? fileHash(path) : undefined;
  };
  let path = output ? resolve(output) : "";
  let previous: string | undefined;
  if (!output) {
    // A translator may have edited the template in place. Reuse only an
    // unchanged generated workbook, keeping edited pairs at their old paths.
    const base = join(privateDirectory(stateRoot, exportsDir), `collect-i18n-translations${suffix}`);
    const known = new Map(store.exportHistory(sessionId).map(item => [item.outputPath, item.workbookSha256]));
    for (let index = 1; ; index++) {
      path = base + (index === 1 ? "" : "-" + index) + ".xlsx";
      previous = await checkDestination(path);
      if (!previous || known.get(path) === previous) break;
    }
  }
  let workbookSha256 = "";
  const result = await exportTranslationWorkbook(rows, path, async staged => {
    workbookSha256 = await fileHash(staged);
    if (!output && await checkDestination(path) !== previous) {
      throw new Error(`生成 HTML 期间 Excel 文件已修改，已保留原文件，请重新导出：${path}`);
    }
  });
  store.recordExport(sessionId, result, workbookSha256);
  refreshArtifacts(store, sessionId);
  return result;
}
