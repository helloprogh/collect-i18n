// Both distribution formats use the very same Playwright runtime as the
// runner tests. Keep the package layout intact (the in-process entry resolves
// data and bundle files relative to __dirname). No CLI, download scripts,
// recorder UI, browser binaries, or transitive node_modules are needed.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const runner = createRequire(new URL("../packages/runner/package.json", import.meta.url));
const manifest = runner.resolve("playwright-core/package.json");
const driverRoot = dirname(manifest);
const driverVersion = JSON.parse(readFileSync(manifest, "utf8")).version;

export const driverFiles = [
  "index.js", "index.mjs", "package.json", "browsers.json",
  "lib/bootstrap.js", "lib/coreBundle.js", "lib/package.js", "lib/utilsBundle.js",
  "lib/serverRegistry.js", "lib/server/deviceDescriptorsSource.json",
  "LICENSE", "NOTICE", "ThirdPartyNotices.txt",
  "lib/utilsBundle.js.LICENSE", "lib/serverRegistry.js.LICENSE",
].map(name => ({ name, source: join(driverRoot, name) }));

export function engineManifest(version) {
  return JSON.stringify({
    name: "@collect-i18n/skill-cli", version, private: true, type: "module",
    bundledDriver: { name: "playwright-core", version: driverVersion },
  }, null, 2) + "\n";
}
