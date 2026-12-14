import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { InlineConfig, ViteDevServer } from "vite";

type ProjectVite = {
  createServer(config: InlineConfig): Promise<ViteDevServer>;
  runnerImport?: unknown;
};

function isConfigTempWriteDenied(error: unknown, modules: string): boolean {
  const { code, path } = (error ?? {}) as NodeJS.ErrnoException;
  if (!path || (code !== "EACCES" && code !== "EROFS" && code !== "EPERM")) return false;
  const temp = join(modules, ".vite-temp");
  return resolve(path) === temp || dirname(resolve(path)) === temp;
}

export async function createCollectorViteServer(
  vite: ProjectVite,
  stateRoot: string,
  config: InlineConfig & { root: string },
): Promise<ViteDevServer> {
  // lstat detects a linked directory (including Windows junctions), without
  // treating individual pnpm package links as a shared node_modules.
  const modules = resolve(config.root, "node_modules");
  const linked = await lstat(modules).then(info => info.isSymbolicLink(), (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (!linked) return vite.createServer(config);

  const isolated = { ...config, cacheDir: join(stateRoot, "vite-cache") };
  try {
    return await vite.createServer(isolated);
  } catch (error) {
    // Vite's ESM config bundler uses node_modules/.vite-temp independently
    // of cacheDir. Keep the default loader for CJS and writable installs.
    if (typeof vite.runnerImport !== "function" || !isConfigTempWriteDenied(error, modules)) throw error;
    return vite.createServer({ ...isolated, configLoader: "runner" });
  }
}
