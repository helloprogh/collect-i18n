import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { callService, readServiceDescriptor, serviceDescriptorPath, type ServiceDescriptor } from "./service-client.js";
import { releaseExitedServiceLock, serviceLockPath } from "./service-lock.js";
import { privateDirectory, resolveStateRoot, sessionArtifacts } from "./state-root.js";

export class BackgroundStartError extends Error {
  constructor(reason: string, logPath: string, readonly canRetryForeground: boolean) {
    super(`${reason}。请查看本地日志 ${logPath}，检查 Vite 配置、端口及后台进程权限。` +
      (canRetryForeground ? "可使用 --foreground 在当前进程中启动。" : ""));
    this.name = "BackgroundStartError";
  }
}

export async function removeDescriptorIfMatches(projectRoot: string, expected?: ServiceDescriptor): Promise<void> {
  // A failed start may never have obtained the lock or published a descriptor.
  if (!expected) return;
  const current = await readServiceDescriptor(projectRoot).catch(() => undefined);
  if (current?.pid === expected.pid && current.sessionId === expected.sessionId && current.capability === expected.capability) {
    await rm(serviceDescriptorPath(projectRoot), { force: true });
  }
}

function startupTimeout(): number {
  const timeout = Number(process.env.COLLECT_I18N_START_TIMEOUT_MS ?? 60_000);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
    throw new Error("COLLECT_I18N_START_TIMEOUT_MS 必须为正整数（毫秒），最大值为 2147483647");
  }
  return timeout;
}

function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function terminate(child: ChildProcess): Promise<boolean> {
  // Only signal the child we spawned, never a PID read from disk.
  if (!child.pid) return true;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (exited(child)) return true;
    child.kill(signal);
    const deadline = Date.now() + 1_500;
    while (!exited(child) && Date.now() < deadline) await delay(50);
  }
  return exited(child);
}

export async function launchBackground(
  projectRoot: string, sessionId: string, commandLine: string[],
): Promise<ServiceDescriptor> {
  const timeout = startupTimeout();
  const stateRoot = resolveStateRoot(projectRoot);
  const { root, logPath } = sessionArtifacts(stateRoot, sessionId);
  // The log and HTTP error bodies can contain project secrets. Only report
  // process-level status and the log path to the calling CLI.
  const failure = (reason: string, retry: boolean) => new BackgroundStartError(
    reason, logPath, retry && !existsSync(serviceLockPath(projectRoot)) && !existsSync(serviceDescriptorPath(projectRoot)),
  );
  let log: number;
  try {
    privateDirectory(stateRoot, root);
    const previous = lstatSync(logPath, { throwIfNoEntry: false });
    if (previous && (!previous.isFile() || previous.nlink !== 1)) throw new Error("服务日志路径无效");
    log = openSync(logPath, "a", 0o600);
  } catch (error) {
    throw failure(`无法打开后台服务日志（${(error as NodeJS.ErrnoException).code ?? "IO"}），请检查状态目录写入权限`, true);
  }
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, commandLine, {
      cwd: projectRoot, detached: true, windowsHide: true, stdio: ["ignore", log, log],
    });
  } catch (error) {
    throw failure(`无法创建后台服务进程（${(error as NodeJS.ErrnoException).code ?? "spawn"}）`, true);
  } finally {
    closeSync(log);
  }

  let spawnError: NodeJS.ErrnoException | undefined;
  child.on("error", (error) => { spawnError = error; });
  let cancelled = false;
  const cancel = () => { cancelled = true; };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  const deadline = Date.now() + timeout;
  let published = false;
  let conflict = false;
  try {
    while (!spawnError && !exited(child) && !cancelled && Date.now() < deadline) {
      const descriptor = await readServiceDescriptor(projectRoot).catch(() => undefined);
      if (descriptor) {
        if (descriptor.pid !== child.pid || descriptor.sessionId !== sessionId) {
          conflict = true;
          break;
        }
        published = true;
        const health = await callService<{ sessionId: string }>(projectRoot, "/api/health", {
          signal: AbortSignal.timeout(Math.max(1, Math.min(1_000, deadline - Date.now()))),
        }).catch(() => undefined);
        if (health?.sessionId === sessionId && !exited(child) && !cancelled) return descriptor;
      }
      await delay(Math.min(150, Math.max(0, deadline - Date.now())));
    }

    const earlyExit = exited(child);
    const reason = cancelled ? "已取消后台服务启动"
      : conflict ? "后台服务描述文件属于另一个进程或会话"
      : spawnError ? `无法创建后台服务进程（${spawnError.code ?? "spawn"}）`
      : earlyExit ? `后台服务提前退出（PID ${child.pid}，${child.signalCode ?? `退出码 ${child.exitCode}`}）`
      : `后台服务启动超时（${timeout}ms，${published ? "健康检查未通过" : "未收到描述文件"}），可调大 COLLECT_I18N_START_TIMEOUT_MS`;
    if (!await terminate(child)) {
      throw failure(`${reason}。未能确认 PID ${child.pid} 已退出，请先检查该进程`, false);
    }
    if (child.pid) {
      const descriptor = await readServiceDescriptor(projectRoot).catch(() => undefined);
      if (descriptor?.pid === child.pid && descriptor.sessionId === sessionId) {
        published = true;
        await removeDescriptorIfMatches(projectRoot, descriptor);
      }
      releaseExitedServiceLock(projectRoot, sessionId, child.pid);
    }
    // An explicit application failure (nonzero exit) needs diagnosis, not a
    // second attempt. Only an unpublished, retired service can be retried.
    throw failure(reason, !cancelled && !conflict && !published && (!child.pid || !child.exitCode));
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    child.unref();
  }
}
