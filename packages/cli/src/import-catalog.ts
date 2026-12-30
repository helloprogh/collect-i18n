import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { discoverLocaleFiles, readLocaleSource, type LocaleFile } from "@collect-i18n/analyzer";
import type { ImportCatalog, ImportIssue, LocaleCatalogEntry } from "@collect-i18n/excel";
import { configPath } from "./config.js";
import type { StateStore } from "./store.js";

export interface ImportScope {
  projectRoot: string;
  /** CLI directory names are literal. Project config uses the same patterns as scan. */
  roots?: string[];
  rootPatterns?: string[];
  session?: { store: StateStore; id: string };
  keys?: string[];
}

async function configuredRoots(projectRoot: string): Promise<string[] | undefined> {
  try {
    const config = JSON.parse((await readFile(configPath(projectRoot), "utf8")).replace(/^\uFEFF/, ""));
    const roots: unknown = config?.locales?.roots;
    if (roots === undefined || (Array.isArray(roots) && roots.every(root => typeof root === "string" && root))) return roots;
    throw new Error("locales.roots 必须是目录列表");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`无法读取 locales.roots，请通过 --locale-root 指定目录。${String(error)}`);
  }
}

function relativeRoot(project: string, path: string) {
  const root = relative(project, resolve(project, path));
  if (root === ".." || root.startsWith(".." + sep) || isAbsolute(root)) throw new Error(`语言包路径超出当前项目：${path}`);
  return root || ".";
}

/** Match the sibling of this particular source. Never borrow the first
 * English directory found elsewhere in the repository. */
async function targetFor(source: LocaleFile, listings: Map<string, Promise<string[]>>) {
  const single = source.namespace === "";
  const parent = single ? source.localeDirectory : dirname(source.localeDirectory);
  let names = listings.get(parent);
  if (!names) {
    names = readdir(parent);
    listings.set(parent, names);
  }
  const pattern = single ? /^en[-_]us\.json$/i : /^en[-_]us$/i;
  const matches = (await names).filter(name => pattern.test(name));
  if (matches.length > 1) throw new Error(`存在多个英文语言包，无法确定目标：${parent} · ${matches.join("、")}`);
  const chineseName = basename(single ? source.absolutePath : source.localeDirectory);
  const fallback = chineseName.replace(/^zh([-_])cn/i, (_, separator) =>
    (chineseName.startsWith("ZH") ? "EN" : "en") + separator + (chineseName.includes("CN") ? "US" : "us"));
  const sibling = join(parent, matches[0] ?? fallback);
  return {
    targetRoot: single ? parent : sibling,
    targetFile: single ? sibling : join(sibling, source.relativeFile),
  };
}

export async function liveCatalog(scope: ImportScope, keys: string[]): Promise<ImportCatalog> {
  const { projectRoot, session } = scope;
  const roots = (scope.roots ?? scope.rootPatterns ?? await configuredRoots(projectRoot))?.map(root => relativeRoot(projectRoot, root));
  const snapshot = session ? new Map(session.store.exportRows(session.id).map(row => [row.keyPath, row])) : undefined;
  const files = await discoverLocaleFiles({
    projectRoot, roots, literalRoots: scope.roots !== undefined, followSymbolicLinks: false,
  });
  const requested = new Set(keys);
  const prefixes = new Set<string>();
  for (const key of keys) {
    for (let i = key.indexOf("."); i !== -1; i = key.indexOf(".", i + 1)) prefixes.add(key.slice(0, i));
  }
  const sources = files.filter(file => file.locale === "zh-cn" && (!file.namespace || prefixes.has(file.namespace)));
  const issues: ImportIssue[] = [];
  const entries: LocaleCatalogEntry[] = [];
  const checked = new Map<LocaleFile, { sha256: string; targetFile: string }>();
  const listings = new Map<string, Promise<string[]>>();
  const seen = new Map<string, string>();
  const realProject = await realpath(projectRoot);
  if (!files.some(file => file.locale === "zh-cn")) throw new Error("未找到 zh-cn 中文语言包，请检查 --project 或 --locale-root");
  for (const file of sources) {
    const path = file.absolutePath;
    const local = relativeRoot(projectRoot, path);
    if (relative(realProject, await realpath(path)) !== local) throw new Error(`中文语言包路径包含符号链接：${path}`);
    let parsed;
    try { parsed = await readLocaleSource(file); }
    catch (error) { throw new Error(`无法解析中文语言包 ${path} · ${String(error)}`); }
    let target: Awaited<ReturnType<typeof targetFor>> | undefined;
    for (const leaf of parsed.leaves) {
      const keyPath = file.namespace ? file.namespace + "." + leaf.keyPath : leaf.keyPath;
      if (!requested.has(keyPath)) continue;
      if (seen.has(keyPath)) {
        issues.push({ code: "duplicate_key", keyPath, fatal: true,
          message: `中文词条 ${keyPath} 有多个来源，请通过 --locale-root 限定范围。${seen.get(keyPath)}、${local}` });
        continue;
      }
      seen.set(keyPath, local);
      if (snapshot) {
        const saved = snapshot.get(keyPath);
        if (!saved) {
          issues.push({ code: "unknown_key", keyPath, fatal: true, message: `词条不在指定采集会话范围内：${keyPath}` });
          continue;
        }
        if (saved.chinese !== leaf.value || saved.relativeFile !== file.relativeFile ||
            JSON.stringify(saved.jsonPath) !== JSON.stringify(leaf.path)) {
          issues.push({ code: "snapshot_changed", keyPath, fatal: true,
            message: `${keyPath} 的中文或 JSON 路径在采集后已变化，请核对当前项目及回稿` });
          continue;
        }
      }
      if (!target) {
        target = await targetFor(file, listings);
        checked.set(file, { sha256: parsed.sha256, targetFile: target.targetFile });
      }
      entries.push({ keyPath, chinese: leaf.value, jsonPath: leaf.path, arrayDepths: leaf.arrayDepths, ...target });
    }
  }
  if (snapshot && !scope.keys) {
    for (const keyPath of snapshot.keys()) {
      if (!requested.has(keyPath)) issues.push({ code: "missing_key", keyPath, fatal: false, message: `回稿未包含会话词条：${keyPath}` });
    }
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([
    session?.id, [...checked].map(([file, check]) => [file.absolutePath, check]),
  ])).digest("hex");
  return {
    entries, issues, fingerprint,
    async verifySources() {
      const current = new Map<string, Promise<string[]>>();
      for (const [file, check] of checked) {
        const bytes = await readFile(file.absolutePath);
        if (createHash("sha256").update(bytes).digest("hex") !== check.sha256 ||
            (await targetFor(file, current)).targetFile !== check.targetFile) {
          throw new Error(`语言包在预检后发生变化，请重新预检：${file.absolutePath}`);
        }
      }
    },
  };
}
