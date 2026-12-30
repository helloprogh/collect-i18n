import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

type Channel = "chrome" | "msedge" | "chromium";

function executable(file: string): boolean {
  if (!isAbsolute(file)) return false;
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

// Only check known system locations. Never run a similarly named executable
// from the app checkout or a package manager's node_modules/.bin.
function systemPaths(): Record<Channel, string[]> {
  if (process.platform === "win32") {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
      .filter((path): path is string => !!path && isAbsolute(path));
    return {
      chrome: roots.map(path => join(path, "Google/Chrome/Application/chrome.exe")),
      msedge: roots.map(path => join(path, "Microsoft/Edge/Application/msedge.exe")),
      chromium: roots.map(path => join(path, "Chromium/Application/chrome.exe")),
    };
  }
  if (process.platform === "darwin") {
    const apps = (name: string) => ["/Applications", join(homedir(), "Applications")]
      .map(path => join(path, name + ".app", "Contents/MacOS", name));
    return { chrome: apps("Google Chrome"), msedge: apps("Microsoft Edge"), chromium: apps("Chromium") };
  }
  return {
    chrome: ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
    msedge: ["/opt/microsoft/msedge/msedge", "/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
    chromium: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/local/bin/chromium", "/snap/bin/chromium"],
  };
}

export function browserLaunchOptions(channel?: Channel, cachedChromium?: string): { executablePath?: string; channel?: string } {
  const override = process.env.COLLECT_I18N_BROWSER_EXECUTABLE;
  if (override) {
    if (!executable(override)) throw new Error("COLLECT_I18N_BROWSER_EXECUTABLE 必须指向可执行的本地浏览器绝对路径");
    return { executablePath: override };
  }
  const paths = systemPaths();
  // Respect explicitly requested Playwright channels. For Chromium an
  // installed system binary can replace a missing browser cache.
  if (channel && channel !== "chromium") return { channel };
  if (channel === "chromium" && cachedChromium && executable(cachedChromium)) return { executablePath: cachedChromium };
  const candidates = channel ? paths.chromium : [...paths.chrome, ...paths.chromium, ...paths.msedge];
  const installed = candidates.find(executable);
  if (installed) return { executablePath: installed };
  if (cachedChromium && executable(cachedChromium)) return { executablePath: cachedChromium };
  // Playwright may have a headless-shell-only cache or a private provider.
  return {};
}

export function playwrightModule(): string {
  const bundled = new URL("./driver/index.mjs", import.meta.url);
  return process.env.COLLECT_I18N_PLAYWRIGHT_MODULE || (existsSync(bundled) ? bundled.href : "playwright-core");
}
