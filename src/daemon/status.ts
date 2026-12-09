import { type DaemonStatus, tunApplyStateFor } from "../contracts.js";
import { currentCoreVersion } from "../core.js";
import { errorMessage } from "../error-utils.js";
import { publicSettings } from "../settings.js";
import type { SystemProxyState } from "../sysproxy/types.js";
import type { DaemonContext } from "./context.js";

const inflightStatus = new WeakMap<DaemonContext, Promise<DaemonStatus>>();

async function computeDaemonStatus(ctx: DaemonContext, freshProxy: boolean): Promise<DaemonStatus> {
  const stateRevision = ctx.stateRevision();
  const runtimeRevision = ctx.lifecycle.revision;
  const ownership = ctx.supervisor.ownedCoreSnapshot();
  const [runtimeCore, proxyResult] = await Promise.all([
    ctx.supervisor.status(),
    ctx.systemProxy.inspect(freshProxy).then(
      (inspection) => ({ ok: true as const, inspection }),
      (err: unknown) => ({ ok: false as const, error: errorMessage(err) }),
    ),
  ]);
  const installedVersion = runtimeCore.version ? undefined : currentCoreVersion(ctx.layout);
  let core =
    runtimeCore.version || !installedVersion
      ? runtimeCore
      : { ...runtimeCore, version: installedVersion };
  let actualProxy: SystemProxyState | undefined;
  let proxyApplied = false;
  let proxyAppliedKnown = false;
  let proxyStateKnown = false;
  let proxyQueryError: string | undefined;
  if (proxyResult.ok) {
    proxyApplied = proxyResult.inspection.applied;
    proxyAppliedKnown = proxyResult.inspection.appliedKnown;
    proxyStateKnown = proxyResult.inspection.stateKnown;
    actualProxy = proxyResult.inspection.state;
    proxyQueryError = proxyResult.inspection.queryError;
  } else {
    proxyQueryError = proxyResult.error;
  }
  const committedSettings = ctx.settings.committed();
  const activeProfile = ctx.profiles.active();
  if (core.running && (!ownership || !ctx.supervisor.ownsCore(ownership)))
    core = { running: false };
  const configurationState = ctx.core.configurationState(core);
  const applied = ctx.lifecycle.configuration();
  const appliedTun = core.running ? applied?.settings.tun : undefined;
  const transport = ctx.core.downloadTransport();
  if (transport) {
    try {
      const address = new URL(transport.uri);
      if (address.username || address.password) {
        address.username = "";
        address.password = "";
        transport.uri = address.href;
      }
    } catch {
      transport.uri = "";
    }
  }
  const status: DaemonStatus = {
    coreUpdate: ctx.core.progress,
    downloadTransport: transport,
    daemon: {
      pid: process.pid,
      bootId: ctx.bootId,
      startedAt: ctx.startedAt,
      port: committedSettings.daemonPort,
      version: ctx.version,
    },
    revisions: {
      state: ctx.stateRevision(),
      runtime: ctx.lifecycle.revision,
    },
    configuration: {
      pending: configurationState.pending,
      pendingChanges: configurationState.pendingChanges,
      applyMethod: configurationState.applyMethod,
      appliedProfile: applied?.profile ? { ...applied.profile } : null,
      appliedSettings: applied
        ? {
            mixedPort: applied.settings.mixedPort,
            allowLan: applied.settings.allowLan,
            tun: applied.settings.tun,
          }
        : null,
      tunApply: tunApplyStateFor(committedSettings.tun, appliedTun),
    },
    core,
    systemProxy: {
      desired: committedSettings.systemProxy,
      applied: proxyApplied,
      actual: actualProxy,
      appliedKnown: proxyAppliedKnown,
      stateKnown: proxyStateKnown,
      ...(proxyQueryError ? { queryError: proxyQueryError } : {}),
    },
    settings: publicSettings(committedSettings),
    activeProfile: activeProfile
      ? { id: activeProfile.id, name: activeProfile.name, url: activeProfile.url }
      : null,
  };
  const tunGuard = ctx.lifecycle.tunGuard;
  if (tunGuard?.supported) {
    const last = tunGuard.lastResult();
    status.tunGuard = {
      supported: true,
      lastReconcile: last
        ? { state: last.state, verb: last.verb, detail: last.detail, at: last.at }
        : null,
    };
  }
  if (stateRevision !== ctx.stateRevision() || runtimeRevision !== ctx.lifecycle.revision) {
    return computeDaemonStatus(ctx, freshProxy);
  }
  return status;
}

export function readDaemonStatus(ctx: DaemonContext, freshProxy = false): Promise<DaemonStatus> {
  if (freshProxy) return computeDaemonStatus(ctx, true);
  const existing = inflightStatus.get(ctx);
  if (existing) return existing;
  const promise = computeDaemonStatus(ctx, false).finally(() => {
    if (inflightStatus.get(ctx) === promise) inflightStatus.delete(ctx);
  });
  inflightStatus.set(ctx, promise);
  return promise;
}
