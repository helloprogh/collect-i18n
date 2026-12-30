import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { exportTranslationWorkbook, htmlPathForWorkbook } from "@collect-i18n/excel";
import type { ParsedTriggerPlan } from "@collect-i18n/runner";
import { privateDirectory, sessionArtifacts, writePrivateJson } from "./state-root.js";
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

export function refreshArtifacts(store: StateStore, sessionId: string) {
  const stateRoot = dirname(store.databasePath);
  const snapshot = store.artifactSnapshot(sessionId);
  const artifacts = sessionArtifacts(stateRoot, sessionId);
  const plans = readdirSync(privateDirectory(stateRoot, artifacts.plansDir), { withFileTypes: true })
    .filter(item => item.isFile() && item.name.endsWith(".json"))
    .map(item => join(artifacts.plansDir, item.name)).sort();
  const reports = importReports(stateRoot, artifacts.importsDir);
  writePrivateJson(artifacts.manifest, { version: 1, artifacts, plans, reports, ...snapshot });
  const { tasks, remainingKeys, ...summary } = snapshot;
  return { ...summary, artifacts, plans, reports, total: tasks.length, remaining: remainingKeys.length };
}

export function importReports(stateRoot: string, dir = join(stateRoot, "imports")) {
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  return readdirSync(privateDirectory(stateRoot, dir), { withFileTypes: true })
    .filter(item => item.isDirectory())
    .map(item => join(dir, item.name, "report.json"))
    .filter(path => lstatSync(path, { throwIfNoEntry: false })?.isFile()).sort().reverse();
}

export async function exportSessionFiles(store: StateStore, sessionId: string, output?: string, keys?: string[]) {
  const rows = store.exportRows(sessionId, keys);
  const stateRoot = dirname(store.databasePath);
  const { exportsDir } = sessionArtifacts(stateRoot, sessionId);
  const suffix = keys ? "-" + digest(rows.map(row => row.keyPath)) : "";
  const path = output ? resolve(output)
    : join(privateDirectory(stateRoot, exportsDir), `collect-i18n-translations${suffix}.xlsx`);
  if (!output) {
    for (const target of [path, htmlPathForWorkbook(path)]) {
      const info = lstatSync(target, { throwIfNoEntry: false });
      if (info && !info.isFile()) throw new Error(`导出路径不能是符号链接或目录：${target}`);
    }
  }
  const result = await exportTranslationWorkbook(rows, path);
  store.recordExport(sessionId, result);
  refreshArtifacts(store, sessionId);
  return result;
}
