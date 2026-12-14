import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as vite from "vite";
import { expect, it } from "vitest";
import { BrowserCollector } from "@collect-i18n/runner";
import { collectI18nKeyPlugin } from "@collect-i18n/vite-vue";
import { createCollectorViteServer } from "./vite-cache.js";

const fromRepo = (path: string) => fileURLToPath(new URL("../../../" + path, import.meta.url));

// CI runs browser tests before building the workspace packages.
const require = createRequire(import.meta.url);
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsup")] }));

it("captures distinct same-text keys without a project plugin or exported instance in a linked worktree", async () => {
  const base = await mkdtemp(join(tmpdir(), "collect-worktree-"));
  const root = join(base, "worktree");
  const state = join(base, "state");
  const runtime = join(base, "skill", "runtime.js");
  let server: vite.ViteDevServer | undefined;
  let collector: BrowserCollector | undefined;
  try {
    await mkdir(root);
    await symlink(fromRepo("examples/vue-i18n-translation-lab/node_modules"), join(root, "node_modules"), "junction");
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(join(root, "vite.config.js"), 'export default { base: "/demo/" }');
    await writeFile(join(root, "index.html"), '<div id="app"></div><script type="module" src="/main.js"></script>');
    await writeFile(join(root, "main.js"), `
      import { createApp, h } from 'vue'
      import { createI18n, useI18n } from 'vue-i18n'
      const local = createI18n({ legacy: false, locale: 'zh', messages: { zh: { a: '保存', b: '保存' } } })
      createApp({ setup() {
        const { t } = useI18n()
        return () => h('main', [h('button', t('a')), h('button', t('b'))])
      }}).use(local).mount('#app')
    `);
    await esbuild.build({
      entryPoints: [fromRepo("packages/runtime/src/index.ts")],
      alias: { "@collect-i18n/marker": fromRepo("packages/marker/src/index.ts") },
      outfile: runtime, platform: "browser", bundle: true, format: "esm",
    });
    server = await createCollectorViteServer(vite, state, {
      root, server: { host: "127.0.0.1", port: 0 },
      plugins: [collectI18nKeyPlugin({
        projectRoot: root, i18nModule: "src/i18n/index.ts",
        runtimeImport: "/@fs/" + runtime.replaceAll("\\", "/"),
      })],
    });
    await server.listen();
    const url = new URL(server.resolvedUrls!.local[0]);
    collector = new BrowserCollector({
      baseUrl: url.origin, viteBase: url.pathname, headless: true,
      artifactDir: join(state, "evidence"), userDataDir: join(state, "profile"),
    });
    await collector.start();
    await collector.open("/");
    const first = await collector.waitForKey("a", 2000);
    const second = await collector.waitForKey("b", 2000);
    expect(first.rect!.x).toBeLessThan(second.rect!.x);
    expect(await collector.capture(second)).toMatchObject({ key: "b", binding: "marker", text: "保存" });
  } finally {
    await collector?.close();
    await server?.close();
    await rm(base, { recursive: true, force: true });
  }
});
