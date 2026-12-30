import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { analyzeProject } from "@collect-i18n/analyzer";
import { ProjectConfigSchema } from "@collect-i18n/core";
import { LocalService } from "./service.js";
import { resolveStateRoot, sessionArtifacts } from "./state-root.js";
import { StateStore } from "./store.js";

let root: string;
let directory: string;
let service: LocalService;
let origin: string;
let sessionId: string;
let headers: { authorization: string };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "collect-export-"));
  vi.stubEnv("COLLECT_I18N_STATE_DIR", join(root, "state"));
  const projectRoot = join(root, "project");

  const locale = join(projectRoot, "src", "locales", "zh-cn");
  await mkdir(locale, { recursive: true });
  await writeFile(join(locale, "form.json"), JSON.stringify({ save: "保存", reset: "重置" }));
  const config = ProjectConfigSchema.parse({ projectRoot });
  const store = await StateStore.open(projectRoot);
  try {
    const project = store.syncProject(projectRoot, config, await analyzeProject({ projectRoot, roots: ["src"] }));
    sessionId = store.createSession(project, config.app.baseUrl, undefined, ["form.save"]);
  } finally {
    store.close();
  }
  directory = sessionArtifacts(resolveStateRoot(projectRoot), sessionId).exportsDir;
  service = new LocalService({ config, sessionId });
  // Exercise the authenticated HTTP API and session database without starting Vite or Chrome.
  Object.assign(service, { startApplication: async () => {}, runDeterministicQueue: async () => {} });
  const started = await service.start();
  origin = started.serviceUrl;
  headers = { authorization: `Bearer ${started.capability}` };
});

afterEach(async () => {
  await service?.stop();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("exports both files and streams only the selected session keys as safe download attachments", async () => {
  const post = await fetch(`${origin}/api/export`, { method: "POST", headers });
  expect(await post.json()).toMatchObject({ ok: true, data: {
    outputPath: join(directory, "collect-i18n-translations.xlsx"), htmlPath: join(directory, "collect-i18n-translations.html"), rowCount: 1,
  } });
  const url = `${origin}/api/export-file?session=${sessionId}`;
  expect((await fetch(`${url}&format=html`)).status).toBe(401);
  expect((await fetch(`${url}&format=pdf`, { headers })).status).toBe(400);
  const [xlsx, html] = await Promise.all([fetch(url, { headers }), fetch(`${url}&format=html`, { headers })]);
  expect(xlsx.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  expect(xlsx.headers.get("content-disposition")).toBe(`attachment; filename="collect-i18n-${sessionId}.xlsx"`);
  expect(Buffer.from(await xlsx.arrayBuffer())).toEqual(await readFile(join(directory, "collect-i18n-translations.xlsx")));
  expect(html.headers.get("content-disposition")).toBe(`attachment; filename="collect-i18n-${sessionId}.html"`);
  expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(html.headers.get("cache-control")).toBe("no-store");
  expect(html.headers.get("x-content-type-options")).toBe("nosniff");
  expect(html.headers.get("content-security-policy")).toContain("sandbox");
  const content = await html.text();
  expect(content).toBe(await readFile(join(directory, "collect-i18n-translations.html"), "utf8"));
  expect(content).toContain("form.save");
  expect(content).not.toContain("form.reset");
});

it("checks the HTML sibling and export directory before writing either file", async () => {
  const outside = join(root, "outside");
  await mkdir(outside);
  await symlink(outside, directory, "junction");
  directory = join(root, "project", ".collect-i18n");
  await mkdir(directory, { recursive: true });
  await symlink(outside, join(directory, "collect-i18n-translations.html"), "junction");
  const get = await fetch(`${origin}/api/export-file?format=html`, { headers });
  const post = await fetch(`${origin}/api/export`, { method: "POST", headers, body: JSON.stringify({ output: ".collect-i18n/collect-i18n-translations.xlsx" }) });
  for (const response of [get, post]) {
    expect(response.ok).toBe(false);
    expect(await response.text()).toContain("符号链接");
  }
  expect(await readdir(outside)).toEqual([]);
  expect(await readdir(directory)).not.toContain("collect-i18n-translations.xlsx");
});

it("previews one upload, rechecks the approved content, and stores the reports and backups with its session", async () => {
  const ExcelJS = createRequire(new URL("../../excel/package.json", import.meta.url))("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Translations");
  sheet.addRow(["中文", "英文", "Key Path"]);
  sheet.addRow(["保存", "Save", "form.save"]);
  const body = await workbook.xlsx.writeBuffer();
  const endpoint = `${origin}/api/import-upload?session=${sessionId}`;
  const preview = async () => {
    const response = await fetch(endpoint, { method: "POST", body, headers });
    expect(response.status).toBe(200);
    return (await response.json() as { data: { previewId: string; uploadId: string; canApply: boolean } }).data;
  };
  const check = await preview();
  expect(check).toMatchObject({ canApply: true, addedRows: 1 });
  const apply = async (previous: typeof check) => {
    const response = await fetch(`${endpoint}&apply=true&uploadId=${previous.uploadId}&previewId=${previous.previewId}`, { method: "POST", headers });
    expect(response.status).toBe(200);
    return (await response.json() as { data: { backupFiles: string[] } }).data;
  };
  const unverified = await fetch(endpoint + "&apply=true", { method: "POST", body, headers });
  expect(unverified.status).toBe(400);
  const project = join(root, "project");
  const dir = join(project, "src/locales/en-us");
  await mkdir(dir);
  const target = join(dir, "form.json");
  await writeFile(target, '{"save":"Before"}');
  expect(await apply(check)).toMatchObject({ applied: false, issues: [expect.objectContaining({ code: "preview_changed" })] });
  expect(await readFile(target, "utf8")).toBe('{"save":"Before"}');
  const refreshed = await preview();
  expect(refreshed.uploadId).toBe(check.uploadId);
  const result = await apply(refreshed);
  expect(result).toMatchObject({ applied: true, updatedRows: 1 });
  expect(await readFile(target, "utf8")).toBe('{"save":"Save"}');
  expect(await readFile(result.backupFiles[0]!, "utf8")).toBe('{"save":"Before"}');
  const { importsDir, manifest } = sessionArtifacts(resolveStateRoot(project), sessionId);
  expect(await readdir(join(importsDir, "workbooks"))).toEqual([check.uploadId + ".xlsx"]);
  expect(JSON.parse(await readFile(manifest, "utf8")).reports).toHaveLength(4);
  expect(await readdir(project)).not.toContain(".collect-i18n");
});
