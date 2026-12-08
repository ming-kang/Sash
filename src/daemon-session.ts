import fs from "node:fs";
import { loadSettings } from "./app-state.js";
import type { RoutingMode } from "./contracts.js";
import { type CoreUpdateProgressPrinter, withCoreUpdateProgress } from "./core-update-progress.js";
import {
  type DaemonHealthyInfo,
  type DaemonStoppedInfo,
  type DaemonUnhealthyInfo,
  ensureDaemon,
  evaluateDaemon,
  stopDaemonFromCli,
} from "./daemon-lifecycle.js";
import { errorMessage, withErrorPresentation } from "./error-utils.js";
import type { SashLayout } from "./paths.js";
import { createDaemonClient, type SashDaemonClient } from "./sash-client-node.js";
import type { SashSettings } from "./settings.js";

export interface RuntimeContext {
  layout: SashLayout;
  settings: SashSettings;
}
export type DaemonSession =
  | { kind: "daemon"; daemon: DaemonHealthyInfo; client: SashDaemonClient }
  | { kind: "offline"; daemon: DaemonStoppedInfo }
  | { kind: "unhealthy"; daemon: DaemonUnhealthyInfo };
export type HealthyDaemonSession = Extract<DaemonSession, { kind: "daemon" }>;
export interface DaemonSessionDependencies {
  evaluateDaemon?: typeof evaluateDaemon;
  clientFactory?: (port: number, secret: string) => SashDaemonClient;
}

export async function resolveDaemonSession(
  ctx: RuntimeContext,
  deps: DaemonSessionDependencies = {},
): Promise<DaemonSession> {
  const daemon = await (deps.evaluateDaemon ?? evaluateDaemon)(ctx.layout, ctx.settings);
  if (daemon.kind === "healthy")
    return {
      kind: "daemon",
      daemon,
      client: (deps.clientFactory ?? ((port, secret) => createDaemonClient(port, secret)))(
        daemon.port,
        ctx.settings.daemonSecret,
      ),
    };
  return daemon.kind === "stopped" ? { kind: "offline", daemon } : { kind: "unhealthy", daemon };
}

export async function ensureDaemonSession(
  ctx: RuntimeContext,
  opts: { timeoutMs?: number } = {},
): Promise<HealthyDaemonSession> {
  const ensured = await ensureDaemon({
    layout: ctx.layout,
    settings: ctx.settings,
    timeoutMs: opts.timeoutMs,
  });
  if (ensured.spawned || !ctx.settings.daemonSecret) {
    ctx.settings = loadSettings(ctx.layout);
  }
  const daemon: DaemonHealthyInfo = {
    kind: "healthy",
    running: true,
    healthy: true,
    pid: ensured.pid,
    port: ensured.port,
  };
  return {
    kind: "daemon",
    daemon,
    client: createDaemonClient(daemon.port, ctx.settings.daemonSecret),
  };
}

export async function ensureRunning(
  ctx: RuntimeContext,
  opts: {
    onCoreUpdateProgress?: CoreUpdateProgressPrinter;
    signal?: AbortSignal;
  } = {},
) {
  const owner = await ensureDaemonSession(ctx);
  const start = owner.client.startCore({ ...(opts.signal ? { signal: opts.signal } : {}) });
  const result = opts.onCoreUpdateProgress
    ? await withCoreUpdateProgress(owner.client, start, opts.onCoreUpdateProgress.onProgress)
    : await start;
  return { owner, result };
}

function hasRuntimeLeftovers(layout: SashLayout): boolean {
  return [layout.pidFile, layout.systemProxyStateFile, layout.coreUpdateTransactionFile].some(
    (file) => fs.existsSync(file),
  );
}

export async function stopRuntime(ctx: RuntimeContext): Promise<{ wasRunning: boolean }> {
  const initial = await resolveDaemonSession(ctx);
  if (initial.kind === "unhealthy")
    throw new Error(
      "Sash is unresponsive or its ownership is unknown; refusing an unverified stop",
    );
  let knownState: DaemonHealthyInfo | undefined;
  if (initial.kind === "offline") {
    if (!hasRuntimeLeftovers(ctx.layout)) return { wasRunning: false };
    knownState = (await ensureDaemonSession(ctx)).daemon;
  } else {
    knownState = initial.daemon;
  }
  if (!(await stopDaemonFromCli({ layout: ctx.layout, settings: ctx.settings, knownState })))
    throw withErrorPresentation(
      new Error("Sash shutdown could not be verified — run sash doctor to diagnose"),
      { message: "Sash shutdown could not be verified.", advice: "Run sash doctor to diagnose" },
    );
  return { wasRunning: initial.kind === "daemon" };
}

export async function restartRuntime(ctx: RuntimeContext, opts: { signal?: AbortSignal } = {}) {
  const owner = await ensureDaemonSession(ctx);
  return {
    owner,
    result: await owner.client.restartCore({ ...(opts.signal ? { signal: opts.signal } : {}) }),
  };
}

export async function stopCoreRuntime(ctx: RuntimeContext): Promise<{ daemonRunning: boolean }> {
  const owner = await resolveDaemonSession(ctx);
  if (owner.kind === "unhealthy")
    throw new Error("Cannot verify the running Sash; refusing an unverified Core stop");
  if (owner.kind === "offline") {
    if (!hasRuntimeLeftovers(ctx.layout)) return { daemonRunning: false };
    await (await ensureDaemonSession(ctx)).client.stopCore();
  } else await owner.client.stopCore();
  return { daemonRunning: true };
}

export async function setRuntimeMode(ctx: RuntimeContext, mode: RoutingMode): Promise<void> {
  const owner = await resolveDaemonSession(ctx);
  if (owner.kind !== "daemon")
    throw new Error(
      "A healthy running Core is required; inspect sash status and run sash start if stopped",
    );
  await owner.client.setMode(mode);
}

export async function setRuntimeAutostart(
  ctx: RuntimeContext,
  enabled: boolean,
  onDaemonStarted?: () => void,
) {
  const ensured = await ensureDaemon({ layout: ctx.layout, settings: ctx.settings });
  if (ensured.spawned || !ctx.settings.daemonSecret) {
    ctx.settings = loadSettings(ctx.layout);
  }
  const client = createDaemonClient(ensured.port, ctx.settings.daemonSecret);
  const daemonStarted = ensured.spawned;
  if (daemonStarted) onDaemonStarted?.();
  try {
    return { ...(await client.setAutostart(enabled)), daemonStarted };
  } catch (error) {
    if (daemonStarted)
      throw new Error(`${errorMessage(error)}. Sash was started for this command`, {
        cause: error,
      });
    throw error;
  }
}
