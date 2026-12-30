import { randomUUID, type Hash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseLocaleDocument } from "@collect-i18n/analyzer";
import type { ImportIssue, ImportWorkbookOptions, LocaleCatalogEntry, TranslationChange } from "./types.js";

type JsonContainer = Record<string, unknown> | unknown[];
interface StagedFile {
  targetFile: string;
  temporary: string;
  original?: Buffer;
  mode?: number;
  body: string;
}

function inside(root: string, file: string) {
  const rel = relative(root, file);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

async function info(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Walk from the trusted root down. This catches dangling links and links
 * pointing *inside* the project too (e.g. en-us -> zh-cn). */
async function checkTarget(root: string, target: string) {
  if (extname(target).toLowerCase() !== ".json" || !inside(root, target)) {
    throw new Error(`目标语言文件必须是目录内的 JSON：${target}`);
  }
  let path = resolve(root);
  const parts = relative(path, target).split(sep);
  for (let i = 0; i <= parts.length; i++) {
    const current = await info(path);
    if (!current) return undefined;
    if (i === parts.length ? !current.isFile() : !current.isDirectory()) {
      throw new Error(`语言包路径包含符号链接或文件类型错误：${path}`);
    }
    if (i === parts.length) return current;
    path = join(path, parts[i]!);
  }
}

function isIndex(key: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 0xffff_ffff;
}

function container(entry: LocaleCatalogEntry, depth: number): JsonContainer {
  return (entry.arrayDepths?.includes(depth) ?? isIndex(entry.jsonPath[depth]!))
    ? [] : Object.create(null) as Record<string, unknown>;
}

function changeLeaf(json: JsonContainer, entry: LocaleCatalogEntry, change: TranslationChange) {
  const { jsonPath, arrayDepths } = entry;
  let cursor = json;
  for (const [depth, key] of jsonPath.entries()) {
    const array = Array.isArray(cursor);
    if (arrayDepths && array !== arrayDepths.includes(depth)) throw new Error("中英文 JSON 数组与对象层级不一致");
    if (array && (!isIndex(key) || (!arrayDepths && Number(key) > 1_048_575))) throw new Error(`数组下标无效：${key}`);
    const current: unknown = Object.hasOwn(cursor, key) ? (cursor as Record<string, unknown>)[key] : undefined;
    const last = depth === jsonPath.length - 1;
    const missing = current === undefined || (array && current === null);
    if (last) {
      if (!missing && typeof current !== "string") throw new Error("目标位置已有非字符串值，不能覆盖");
      if (typeof current === "string") change.previousEnglish = current;
      if (current === change.english) return;
    } else if (!missing) {
      if (!current || typeof current !== "object") throw new Error(`JSON 层级冲突：${jsonPath.slice(0, depth + 1).join(".")}`);
      cursor = current as JsonContainer;
      continue;
    }
    const value = last ? change.english : container(entry, depth + 1);
    // Locale segments such as "__proto__" and "constructor" are ordinary keys.
    Object.defineProperty(cursor, key, { value, writable: true, enumerable: true, configurable: true });
    if (!last) cursor = value as JsonContainer;
  }
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Reads/validates each target once even for a thousand keys. This is the
 * only preparation path, shared by dry-run and apply. Never writes on preview. */
export async function prepareTargets(
  root: string, candidates: TranslationChange[], catalog: Map<string, LocaleCatalogEntry>,
  issues: ImportIssue[], digest: Hash,
) {
  const groups = new Map<string, TranslationChange[]>();
  for (const change of candidates) {
    const target = resolve(change.targetFile);
    const boundary = catalog.get(change.keyPath)!.targetRoot;
    if (boundary && !inside(boundary, target)) {
      issues.push({ code: "invalid_target", row: change.row, keyPath: change.keyPath, message: `目标超出对应英文语言包：${target}`, fatal: true });
      continue;
    }
    const key = process.platform === "win32" ? target.toLowerCase() : target;
    const group = groups.get(key) ?? [];
    group.push(change);
    groups.set(key, group);
  }
  const staged: StagedFile[] = [];
  const changes: TranslationChange[] = [];
  let alreadyCurrentRows = 0;
  for (const group of groups.values()) {
    const first = group[0]!;
    const targetFile = resolve(first.targetFile);
    let details;
    try { details = await checkTarget(root, targetFile); }
    catch (error) {
      issues.push({ code: "invalid_target", message: describe(error), row: first.row, keyPath: first.keyPath, fatal: true });
      continue;
    }
    try {
      const original = details ? await readFile(targetFile) : undefined;
      digest.update(JSON.stringify([targetFile, original?.length ?? null])).update(original ?? "");
      const document = original ? parseLocaleDocument(original.toString("utf8")) : undefined;
      const json = document ? document.value as JsonContainer : container(catalog.get(first.keyPath)!, 0);
      if (!json || typeof json !== "object") throw new Error("语言包根节点必须为对象或数组");
      const seen = new Set<string>();
      const before = changes.length;
      for (const change of group) {
        const entry = catalog.get(change.keyPath)!;
        const path = JSON.stringify(entry.jsonPath);
        try {
          if (seen.has(path)) throw new Error("多个 Key 映射到同一 JSON 节点");
          seen.add(path);
          changeLeaf(json, entry, change);
          if (change.english === change.previousEnglish) alreadyCurrentRows++;
          else changes.push(change);
        } catch (error) {
          issues.push({ code: "invalid_target", row: change.row, keyPath: change.keyPath,
            message: `${targetFile} · ${change.keyPath} · ${describe(error)}`, fatal: true });
        }
      }
      if (changes.length > before) staged.push({
        targetFile, original, mode: details && (details.mode & 0o777), body: document ? document.render() : JSON.stringify(json, null, 2) + "\n",
        temporary: `${targetFile}.${randomUUID()}.tmp`,
      });
    } catch (error) {
      issues.push({ code: "write_failed", message: `无法准备英文文件 ${targetFile}：${describe(error)}`,
        row: first.row, keyPath: first.keyPath, fatal: true });
    }
  }
  changes.sort((a, b) => a.row - b.row);
  return { staged, changes, alreadyCurrentRows };
}

export class PreviewChanged extends Error {}

async function verifyOriginal(root: string, file: StagedFile) {
  const present = await checkTarget(root, file.targetFile);
  if (present ? !file.original?.equals(await readFile(file.targetFile)) : file.original !== undefined) {
    throw new PreviewChanged(`英文文件在校验后已变化，请重新预检：${file.targetFile}`);
  }
}

export async function commitTargets(
  options: ImportWorkbookOptions, staged: StagedFile[], backupFiles: string[], verifySources?: () => Promise<void>,
) {
  const { englishRoot, backupRoot } = options;
  const committed: StagedFile[] = [];
  try {
    for (const file of staged) {
      await verifyOriginal(englishRoot, file);
      await mkdir(dirname(file.targetFile), { recursive: true });
      await writeFile(file.temporary, file.body, { flag: "wx", mode: file.mode });
    }
    if (options.backup !== false) {
      for (const file of staged) {
        if (file.original === undefined) continue;
        const backup = backupRoot ? join(backupRoot, relative(englishRoot, file.targetFile))
          : `${file.targetFile}.${randomUUID()}.bak`;
        if (backupRoot) {
          await checkTarget(backupRoot, backup);
          await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        }
        await writeFile(backup, file.original, { flag: "wx", mode: 0o600 });
        backupFiles.push(backup);
      }
    }
    await verifySources?.();
    for (const file of staged) {
      await verifyOriginal(englishRoot, file);
      await rename(file.temporary, file.targetFile);
      committed.push(file);
    }
  } catch (error) {
    const failed: string[] = [];
    for (const file of committed.reverse()) {
      try {
        // A concurrent writer may already have replaced our version.
        await checkTarget(englishRoot, file.targetFile);
        if (!(await readFile(file.targetFile)).equals(Buffer.from(file.body))) throw new Error("内容已变化");
        if (file.original === undefined) await rm(file.targetFile);
        else {
          await writeFile(file.temporary, file.original, { flag: "wx", mode: file.mode });
          await rename(file.temporary, file.targetFile);
        }
      } catch { failed.push(file.targetFile); }
    }
    if (failed.length) throw new Error(`${describe(error)}，请检查未能回滚的文件：${failed.join("、")}`);
    throw error;
  } finally {
    await Promise.all(staged.map(file => rm(file.temporary, { force: true })));
  }
}
