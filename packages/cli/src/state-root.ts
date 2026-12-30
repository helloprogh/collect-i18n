import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Volatile collection state (SQLite database, evidence screenshots, browser
 * profile, logs, exports) lives OUTSIDE the target project. High-frequency
 * screenshot writes inside the project root would be observed by the
 * project's own file watcher: a Vite dev server watching the project root
 * reloads on every captured screenshot and can crash under the churn. The
 * directory is a stable hash of the project root, so concurrent collections
 * of different projects never share state. `COLLECT_I18N_STATE_DIR`
 * overrides the parent directory (the per-project hash folder is still
 * appended).
 */
export function resolveStateRoot(projectRoot: string): string {
  const base = process.env.COLLECT_I18N_STATE_DIR
    ? resolve(process.env.COLLECT_I18N_STATE_DIR)
    : join(homedir(), ".collect-i18n");
  const hash = createHash("sha256").update(resolve(projectRoot)).digest("hex").slice(0, 16);
  return join(base, "projects", hash);
}

/** In-project directory used before v0.4.0; migrated to the state root. */
export function legacyStateRoot(projectRoot: string): string {
  return join(resolve(projectRoot), ".collect-i18n");
}

export function sessionArtifacts(stateRoot: string, sessionId: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error("会话 ID 无效");
  const root = join(stateRoot, "sessions", sessionId);
  return {
    root,
    manifest: join(root, "manifest.json"),
    verificationPath: join(root, "verification.json"),
    evidenceDir: join(root, "evidence"),
    plansDir: join(root, "plans"),
    batchesDir: join(root, "batches"),
    exportsDir: join(root, "exports"),
    importsDir: join(root, "imports"),
    logPath: join(root, "service.log"),
  };
}

/** Read only local PNGs under this session or the legacy evidence root. */
export async function isEvidenceFile(stateRoot: string, sessionId: string, file: string): Promise<boolean> {
  if (!/\.png$/i.test(file)) return false;
  const roots = [join(stateRoot, "evidence"), sessionArtifacts(stateRoot, sessionId).evidenceDir];
  if (!roots.some(root => {
    const rel = relative(root, file);
    return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  })) return false;
  if (!(await lstat(file)).isFile()) return false;
  return relative(await realpath(stateRoot), await realpath(file)) === relative(stateRoot, file);
}

/** Check each component before creating descendants. In particular, never
 * follow a pre-existing symlink out of a session or into another session. */
export function privateDirectory(stateRoot: string, path: string): string {
  const suffix = relative(stateRoot, path);
  if (isAbsolute(suffix) || suffix.split(sep).includes("..")) throw new Error("产物目录超出本地状态目录");
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  let current = stateRoot;
  for (const part of suffix.split(sep)) {
    current = join(current, part);
    if (!lstatSync(current, { throwIfNoEntry: false })) {
      try { mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (!lstatSync(current).isDirectory()) throw new Error(`产物目录不能是符号链接或文件：${current}`);
  }
  return path;
}

export function writePrivateJson(path: string, value: unknown): void {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
