import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { analyzeProject } from "@collect-i18n/analyzer";
import { runImport, summarizeImport } from "./imports.js";
import { acquireImportLock } from "./service-lock.js";
import { importReports } from "./artifacts.js";
import { resolveStateRoot } from "./state-root.js";
import { StateStore } from "./store.js";

const ExcelJS = createRequire(new URL("../../excel/package.json", import.meta.url))("exceljs");
let root: string;
let projectRoot: string;
let stateRoot: string;
let file: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "collect-standalone-import-"));
  projectRoot = join(root, "worktree");
  file = join(root, "returned.xlsx");
  vi.stubEnv("COLLECT_I18N_STATE_DIR", join(root, "state"));
  stateRoot = resolveStateRoot(projectRoot);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function locale(path: string, value: string) {
  const target = join(projectRoot, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, value);
  return target;
}

async function returned(...rows: string[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Translations");
  sheet.addRow(["中文", "英文", "Key Path"]);
  rows.forEach(row => sheet.addRow(row));
  await workbook.xlsx.writeFile(file);
}

it("matches multiple sibling locales in a clean checkout and preserves arrays, numeric object keys, dots and BOM", async () => {
  await locale("lib/a/zh-CN/page.json", '\uFEFF{"rows":[{"label":"标题"}],"labels":{"0":"选择"},"a.b":"保存"}');
  const first = await locale("lib/a/en_US/page.json", '\uFEFF{\r\n\t"a.b": "Save now",\r\n\t"extra": true\r\n}');
  await locale("lib/b/zh_cn/deep/options.json", '{"back":"返回"}');
  await locale("lib/c/zh_CN.json", '{"logout":"退出"}');
  await locale("lib/d/zh-cn/broken.json", "{");
  await locale("lib/e/en-us/page.json", "invalid JSON unrelated to this return");
  await returned(["标题", "Title", "page.rows.0.label"], ["保存", "Save", "page.a.b"],
    ["选择", "Select", "page.labels.0"], ["返回", "Back", "deep.options.back"], ["退出", "Logout", "logout"]);
  const before = await readFile(first);
  const request = { projectRoot, file };
  const preview = await runImport(request);
  expect(preview).toMatchObject({ canApply: true, applied: false, addedRows: 4, updatedRows: 1, issueCount: 0 });
  expect(await readdir(projectRoot)).toEqual(["lib"]);
  expect(await readdir(stateRoot)).toEqual(["imports"]);
  expect(importReports(stateRoot)).toEqual([preview.reportPath]);
  expect(await readFile(first)).toEqual(before);
  const applied = await runImport({ ...request, apply: true, previewId: preview.previewId });
  expect(applied.applied).toBe(true);
  expect(applied.writtenFiles.map(path => relative(projectRoot, path).replaceAll("\\", "/"))).toEqual([
    "lib/a/en_US/page.json", "lib/b/en_us/deep/options.json", "lib/c/en_US.json",
  ]);
  expect(applied.backupFiles).toEqual([join(dirname(applied.reportPath), "backups/lib/a/en_US/page.json")]);
  expect(await readFile(applied.backupFiles[0]!)).toEqual(before);
  expect((await readFile(first, "utf8")).startsWith('\uFEFF{\r\n\t"a.b": "Save",')).toBe(true);
  expect(JSON.parse((await readFile(first, "utf8")).slice(1))).toEqual({
    "a.b": "Save", extra: true, rows: [{ label: "Title" }], labels: { "0": "Select" },
  });
  expect(JSON.parse(await readFile(applied.reportPath, "utf8")).changes).toHaveLength(5);
  expect(await readdir(dirname(first))).toEqual(["page.json"]);
  expect(await runImport({ ...request, apply: true })).toMatchObject({ alreadyCurrentRows: 5, writtenFiles: [], backupFiles: [] });
  expect(summarizeImport(applied)).not.toHaveProperty("changes");
});

it("blocks ambiguous sources and English locales, and limits discovery to explicit roots", async () => {
  await locale("a/zh-cn/form.json", '{"save":"保存"}');
  await locale("b/zh-cn/form.json", '{"save":"保存"}');
  await returned(["保存", "Save", "form.save"]);
  const request = { projectRoot, file, apply: true };
  const ambiguous = await runImport(request);
  expect(ambiguous.issues).toContainEqual(expect.objectContaining({ code: "duplicate_key", row: 2 }));
  expect(ambiguous.applied).toBe(false);
  const roots = ["a"];
  expect((await runImport({ ...request, roots })).writtenFiles).toEqual([join(projectRoot, "a/en-us/form.json")]);
  await locale("a/en_US/form.json", "{}");
  expect((await runImport({ ...request, roots })).issues[0]?.message).toContain("多个英文语言包");
  expect((await runImport({ ...request, roots: [".."] })).issues[0]?.message).toContain("超出当前项目");
  expect(await readdir(join(projectRoot, "b"))).toEqual(["zh-cn"]);
});

it("treats a selected workspace directory literally even when its name looks like a glob", async () => {
  await locale("apps/[ab]/zh-cn/form.json", '{"save":"保存"}');
  await locale("apps/a/zh-cn/form.json", '{"save":"保存"}');
  await returned(["保存", "Save", "form.save"]);
  const result = await runImport({ projectRoot, file, roots: ["apps/[ab]"], apply: true });
  expect(result.writtenFiles).toEqual([join(projectRoot, "apps/[ab]/en-us/form.json")]);
  expect(await readdir(join(projectRoot, "apps/a"))).toEqual(["zh-cn"]);
});

it("resolves configured locale patterns the same way for CLI returns and Studio uploads", async () => {
  await locale("packages/store/src/zh-cn/form.json", '{"save":"保存"}');
  await locale("archived/zh-cn/form.json", '{"save":"旧版本"}');
  const roots = ["packages/*/src"];
  await locale(".collect-i18n/config.json", JSON.stringify({ locales: { roots } }));
  await returned(["保存", "Save", "form.save"]);
  const cli = await runImport({ projectRoot, file });
  const studio = await runImport({ projectRoot, upload: await readFile(file), rootPatterns: roots });
  expect(cli).toMatchObject({ canApply: true, translatedRows: 1 });
  expect(studio).toMatchObject({ canApply: true, previewId: cli.previewId, changes: cli.changes });
});

it("uses the current source by default, never a stale latest session, and verifies explicit snapshots", async () => {
  const path = await locale("src/zh-cn/form.json", '{"save":"保存","reset":"重置"}');
  const store = await StateStore.open(projectRoot);
  try {
    const project = store.syncProject(projectRoot, {}, await analyzeProject({ projectRoot, sourceOnly: true }));
    const session = { store, id: store.createSession(project, "http://localhost", undefined, ["form.save"]) };
    await returned(["保存", "Save", "form.save"]);
    const preview = await runImport({ projectRoot, file, session });
    expect(preview.canApply).toBe(true);
    await writeFile(path, '{"save":"提交","reset":"重置"}');
    const stale = await runImport({ projectRoot, file, session, apply: true });
    expect(stale).toMatchObject({ applied: false, issues: [expect.objectContaining({ code: "snapshot_changed", row: 2 })] });
    await returned(["重置", "Reset", "form.reset"]);
    expect((await runImport({ projectRoot, file, session, apply: true })).issues.map(issue => issue.code)).toContain("unknown_key");
    const live = await runImport({ projectRoot, file, apply: true });
    expect(live.applied).toBe(true);
    expect(JSON.parse(await readFile(live.writtenFiles[0]!, "utf8"))).toEqual({ reset: "Reset" });
    expect(JSON.parse(await readFile(join(stateRoot, "sessions", session.id, "manifest.json"), "utf8")).reports).toHaveLength(3);
    expect(importReports(stateRoot)).toEqual([live.reportPath]);
  } finally { store.close(); }
});

it("checks source bytes on apply, rejects a shared symlink and serializes concurrent writers", async () => {
  const source = await locale("zh-cn/form.json", '{"save":"保存"}');
  await returned(["保存", "Save", "form.save"]);
  const request = { projectRoot, file };
  const preview = await runImport(request);
  await writeFile(source, '{"save":"保存","new":"新增"}');
  expect((await runImport({ ...request, apply: true, previewId: preview.previewId })).issues[0]?.code).toBe("preview_changed");
  const lock = acquireImportLock(stateRoot, "other-run");
  try { await expect(runImport({ ...request, apply: true })).rejects.toThrow("已有导入操作"); }
  finally { lock.release(); }
  await symlink(dirname(source), join(projectRoot, "en-us"), "junction");
  const blocked = await runImport({ ...request, apply: true });
  expect(blocked).toMatchObject({ applied: false, issues: [expect.objectContaining({ code: "invalid_target" })] });
  expect(await readFile(source, "utf8")).toBe('{"save":"保存","new":"新增"}');
});

it("blocks duplicate locale properties and changes only the requested JSON string, preserving large IDs", async () => {
  const source = await locale("src/zh-cn/form.json", '{"save":"提交","save":"保存"}');
  const target = await locale("src/en-us/form.json", '{"save":"A","save":"B"}');
  await returned(["保存", "Save", "form.save"]);
  const request = { projectRoot, file, apply: true };
  const duplicateSource = await runImport(request);
  expect(duplicateSource.applied).toBe(false);
  expect(duplicateSource.issues[0]?.message).toContain("重复键");
  await writeFile(source, '{"save":"保存"}');
  const duplicateTarget = await runImport(request);
  expect(duplicateTarget.applied).toBe(false);
  expect(duplicateTarget.issues[0]?.message).toContain("重复键");
  const original = '{ "id": 18446744073709551615, "save" : "Old", "keep":"\\u0061" }\r\n';
  await writeFile(target, original);
  expect((await runImport(request)).applied).toBe(true);
  expect(await readFile(target, "utf8")).toBe(original.replace("Old", "Save"));
});
