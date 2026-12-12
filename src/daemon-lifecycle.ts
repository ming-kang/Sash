import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadSettings } from "./app-state.js";
import type { DaemonPidRecord } from "./daemon/entry.js";
import { isPlainObject } from "./json-shape.js";
import { boundedLogTailSince, type LogFileCursor, logTailCursor } from "./log-follow.js";
import { type SashLayout, sashLayout } from "./paths.js";
import {
  buildSanitizedEnv,
  classifyProcessIdentityAsync,
  classifyProcessNameAsync,
  githubTokenEnv,
  isProcessAlive,
  killProcessGracefully,
  type ProcessIdentityCache,
  pidOwnershipGone,
  withPrivateAppendLogFds,
} from "./process.js";
import { createDaemonClient } from "./sash-client-node.js";
import type { SashSettings } from "./settings.js";
import { readStateLockRecord, withStateLock } from "./state-lock.js";

export interface DaemonStoppedInfo {
  kind: "stopped";
  running: false;
  healthy: false;
  pid?: number;
}

export interface DaemonHealthyInfo {
  kind: "healthy";
  running: true;
  healthy: true;
  pid: number;
  port: number;
}

export interface DaemonUnhealthyInfo {
  kind: "unhealthy";
  running: true;
  healthy: false;
  pid?: number;
  port?: number;
}

export type DaemonRunningInfo = DaemonStoppedInfo | DaemonHealthyInfo | DaemonUnhealthyInfo;

export function readDaemonPidRecord(
  layout: SashLayout = sashLayout(),
): DaemonPidRecord | undefined {
  try {
    if (!fs.existsSync(layout.daemonPidFile)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(layout.daemonPidFile, "utf8")) as unknown;
    if (
      !isPlainObject(parsed) ||
      typeof parsed.pid !== "number" ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.token !== "string" ||
      !parsed.token.trim() ||
      typeof parsed.port !== "number" ||
      !Number.isInteger(parsed.port) ||
      parsed.port < 1 ||
      parsed.port > 65_535
    ) {
      return undefined;
    }
    return {
      pid: parsed.pid,
      token: parsed.token,
      port: parsed.port,
      ...(typeof parsed.exe === "string" && parsed.exe ? { exe: parsed.exe } : {}),
    };
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type DaemonIdentityCache = ProcessIdentityCache;

/** A live pid only means the daemon is up while its image matches the exe the
 * record was written for; a pid recycled by an unrelated process is dead.
 * Records written before `exe` was stored fall back to an image-name check. */
async function daemonPidGone(
  cache: DaemonIdentityCache,
  pid: number,
  exe: string | undefined,
): Promise<boolean> {
  return pidOwnershipGone(cache, classifyProcessIdentityAsync, classifyProcessNameAsync, pid, exe);
}

export async function evaluateDaemon(
  layout: SashLayout = sashLayout(),
  settings?: SashSettings,
  identityCache: DaemonIdentityCache = new Map(),
): Promise<DaemonRunningInfo> {
  const record = readDaemonPidRecord(layout);
  const lease = readStateLockRecord(layout.daemonLeaseFile);

  if (record && lease && lease.pid === record.pid && isProcessAlive(record.pid)) {
    try {
      const client = createDaemonClient(record.port, settings?.daemonSecret ?? "");
      const health = await client.health();
      if (health.bootId === record.token && health.pid === record.pid) {
        return {
          kind: "healthy",
          running: true,
          healthy: true,
          pid: record.pid,
          port: record.port,
        };
      }
    } catch {}
  }

  const liveLease = lease && !(await daemonPidGone(identityCache, lease.pid, lease.exe));
  const liveRecord = record && !(await daemonPidGone(identityCache, record.pid, record.exe));
  if (!liveLease && !liveRecord)
    return {
      kind: "stopped",
      running: false,
      healthy: false,
      ...(record || lease ? { pid: record?.pid ?? lease?.pid } : {}),
    };
  return {
    kind: "unhealthy",
    running: true,
    healthy: false,
    pid: lease?.pid ?? record?.pid,
    ...(record ? { port: record.port } : {}),
  };
}

function daemonNodeArgs(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const compiled = path.join(here, "daemon-entry.js");
  if (fs.existsSync(compiled)) return [compiled];
  const source = path.join(here, "daemon", "entry.ts");
  return ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, source];
}

function daemonStartupDiagnostics(layout: SashLayout, cursor: LogFileCursor): string {
  const details = boundedLogTailSince(layout.daemonErrLogFile, cursor, { maxLines: 20 });
  return `${details ? `\nRecent errors:\n${details}` : ""}\nCheck logs at: ${layout.daemonErrLogFile}`;
}

export function daemonSpawnEnv(
  layout: SashLayout,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...buildSanitizedEnv(sourceEnv), ...githubTokenEnv(sourceEnv), SASH_HOME: layout.root };
}

export const DEFAULT_DAEMON_START_TIMEOUT_MS = 20_000;

const STARTUP_POLL_INTERVALS_MS = [50, 75, 100, 150, 200] as const;

async function spawnDaemonUnlocked(
  opts: { layout?: SashLayout; settings?: SashSettings; timeoutMs?: number } = {},
): Promise<{ pid: number; port: number }> {
  const layout = opts.layout ?? sashLayout();
  const settings = opts.settings ?? loadSettings(layout);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DAEMON_START_TIMEOUT_MS;

  const identityCache: DaemonIdentityCache = new Map();
  const state = await evaluateDaemon(layout, settings, identityCache);
  if (state.kind === "healthy") {
    return { pid: state.pid, port: state.port };
  }
  if (state.kind !== "stopped") {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(200);
      const current = await evaluateDaemon(layout, settings, identityCache);
      if (current.kind === "healthy") return { pid: current.pid, port: current.port };
      if (current.kind === "stopped") break;
    }
    throw new Error(
      "Sash is already starting or unresponsive; refusing to start a competing process",
    );
  }
  fs.mkdirSync(layout.logsDir, { recursive: true });
  fs.mkdirSync(layout.stateDir, { recursive: true });

  const nodeArgs = daemonNodeArgs();

  const errLogCursor = logTailCursor(layout.daemonErrLogFile);
  const child = withPrivateAppendLogFds(
    layout.daemonLogFile,
    layout.daemonErrLogFile,
    ({ stdoutFd, stderrFd }) =>
      spawn(process.execPath, nodeArgs, {
        cwd: layout.root,
        detached: true,
        stdio: ["ignore", stdoutFd, stderrFd],
        windowsHide: true,
        env: daemonSpawnEnv(layout),
      }),
  );

  let spawnError: Error | undefined;
  child.once("error", (err) => {
    spawnError = err;
  });

  child.unref();

  const pid = child.pid;
  if (!pid) {
    throw new Error("Failed to start Sash (no PID returned)");
  }

  const client = createDaemonClient(settings.daemonPort, settings.daemonSecret);
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    if (spawnError) {
      throw new Error(
        `Failed to start Sash: ${spawnError.message}${daemonStartupDiagnostics(layout, errLogCursor)}`,
      );
    }

    if (!isProcessAlive(pid)) {
      throw new Error(
        `Sash exited unexpectedly during startup.${daemonStartupDiagnostics(layout, errLogCursor)}`,
      );
    }

    try {
      const record = readDaemonPidRecord(layout);
      if (record) {
        const health = await client.health();
        if (record.pid === pid && health.bootId === record.token && health.pid === pid) {
          return { pid, port: record.port };
        }
      }
    } catch {}

    const waitMs =
      STARTUP_POLL_INTERVALS_MS[Math.min(attempt, STARTUP_POLL_INTERVALS_MS.length - 1)] ?? 200;
    attempt += 1;
    await sleep(waitMs);
  }

  // An unreaped child still owns its PID, so no OS identity lookup is needed.
  const terminated = await killProcessGracefully(pid, {
    timeoutMs: 3000,
    verify: () =>
      (child.exitCode === null || child.exitCode === undefined) &&
      (child.signalCode === null || child.signalCode === undefined) &&
      isProcessAlive(pid)
        ? "match"
        : "mismatch",
  });
  const cleanup = terminated
    ? ""
    : " Sash could not be confirmed stopped; ownership state was preserved.";
  throw new Error(
    `Sash started but local API did not respond within ${timeoutMs}ms.${cleanup}${daemonStartupDiagnostics(layout, errLogCursor)}`,
  );
}

export async function spawnDaemon(
  opts: { layout?: SashLayout; settings?: SashSettings; timeoutMs?: number } = {},
): Promise<{ pid: number; port: number }> {
  const layout = opts.layout ?? sashLayout();
  const settings = opts.settings ?? loadSettings(layout);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DAEMON_START_TIMEOUT_MS;
  return withStateLock(
    layout.daemonStartLockFile,
    { purpose: "start sashd", timeoutMs: timeoutMs + 5000 },
    () => spawnDaemonUnlocked({ layout, settings, timeoutMs }),
  );
}

export async function ensureDaemon(
  opts: { layout?: SashLayout; settings?: SashSettings; timeoutMs?: number } = {},
): Promise<DaemonHealthyInfo & { spawned: boolean }> {
  const layout = opts.layout ?? sashLayout();
  const settings = opts.settings ?? loadSettings(layout);
  const state = await evaluateDaemon(layout, settings);
  if (state.kind === "healthy") return { ...state, spawned: false };
  const started = await spawnDaemon({ layout, settings, timeoutMs: opts.timeoutMs });
  return {
    kind: "healthy",
    running: true,
    healthy: true,
    pid: started.pid,
    port: started.port,
    spawned: true,
  };
}

export async function stopDaemonFromCli(
  opts: {
    layout?: SashLayout;
    settings?: SashSettings;
    timeoutMs?: number;
    knownState?: DaemonHealthyInfo;
  } = {},
): Promise<boolean> {
  const layout = opts.layout ?? sashLayout();
  const settings = opts.settings ?? loadSettings(layout);
  const identityCache: DaemonIdentityCache = new Map();
  const state = opts.knownState ?? (await evaluateDaemon(layout, settings, identityCache));
  if (state.kind === "stopped") return true;
  if (state.kind !== "healthy") return false;
  const client = createDaemonClient(state.port, settings.daemonSecret);
  const exe = readDaemonPidRecord(layout)?.exe;
  await client.shutdown();
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  while (!(await daemonPidGone(identityCache, state.pid, exe)) && Date.now() < deadline)
    await sleep(100);
  return daemonPidGone(identityCache, state.pid, exe);
}
