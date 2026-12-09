import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { DaemonStatus } from "./contracts.js";
import type { DaemonContext } from "./daemon/context.js";
import { daemonStatus } from "./daemon/handlers.js";
import type { DaemonRequest } from "./daemon/router.js";
import { readDaemonStatus } from "./daemon/status.js";
import type { CoreState } from "./supervisor.js";
import type { SystemProxyInspection } from "./sysproxy/manager.js";
import { deferredValue, testProfile, testSettings, testStatus } from "./testing/state.js";

function request(authorized: boolean): DaemonRequest {
  return { authorized, searchParams: new URLSearchParams() } as DaemonRequest;
}

describe("daemon status authorization", () => {
  it("redacts each unauthenticated response without mutating shared in-flight status", async () => {
    const settings = testSettings();
    const profile = testProfile();
    const coreState = deferredValue<CoreState>();
    const proxyState = deferredValue<SystemProxyInspection>();
    const configuration = testStatus().configuration;
    const ctx = {
      supervisor: {
        ownedCoreSnapshot: () => undefined,
        status: () => coreState.promise,
        ownsCore: () => false,
      },
      systemProxy: { inspect: () => proxyState.promise },
      settings: { committed: () => settings },
      profiles: { active: () => profile },
      core: {
        configurationState: () => ({
          pending: configuration.pending,
          pendingChanges: configuration.pendingChanges,
          applyMethod: configuration.applyMethod,
        }),
        downloadTransport: () => undefined,
        progress: null,
      },
      lifecycle: {
        configuration: () => ({ profile, settings }),
        revision: 1,
        tunGuard: undefined,
      },
      stateRevision: () => 0,
      bootId: "test-boot",
      startedAt: "2026-09-08T00:00:00.000Z",
      version: "1.2.3",
      layout: {},
    } as unknown as DaemonContext;

    const unauthenticated = daemonStatus(ctx, request(false));
    const authenticated = daemonStatus(ctx, request(true));
    coreState.resolve({ running: false, version: "v1.0.0" });
    proxyState.resolve({
      applied: false,
      appliedKnown: true,
      stateKnown: true,
      state: { supported: true, enabled: false },
    });
    const [publicResponse, authorizedResponse] = await Promise.all([
      unauthenticated,
      authenticated,
    ]);
    const publicStatus = publicResponse.json as DaemonStatus;
    const authorizedStatus = authorizedResponse.json as DaemonStatus;

    assert.equal(publicStatus.activeProfile?.url, "");
    assert.equal(publicStatus.configuration.appliedProfile?.url, "");
    assert.equal(authorizedStatus.activeProfile?.url, profile.url);
    assert.equal(authorizedStatus.configuration.appliedProfile?.url, profile.url);
  });

  it("recomputes a shared in-flight status when state or runtime revisions change", async () => {
    const settings = testSettings();
    const configuration = testStatus().configuration;
    const firstCore = deferredValue<CoreState>();
    const ownership = {};
    let stateRevision = 0;
    let runtimeRevision = 0;
    let statusCalls = 0;
    const ctx = {
      supervisor: {
        ownedCoreSnapshot: () => ownership,
        ownsCore: () => true,
        status: () => {
          statusCalls += 1;
          return statusCalls === 1
            ? firstCore.promise
            : Promise.resolve({
                running: true,
                healthy: true,
                pid: 42,
                version: "v2.0.0",
              });
        },
      },
      systemProxy: {
        inspect: async () => ({
          applied: false,
          appliedKnown: true,
          stateKnown: true,
          state: { supported: true, enabled: false },
        }),
      },
      settings: { committed: () => settings },
      profiles: { active: () => null },
      core: {
        configurationState: () => ({
          pending: configuration.pending,
          pendingChanges: configuration.pendingChanges,
          applyMethod: configuration.applyMethod,
        }),
        downloadTransport: () => undefined,
        progress: null,
      },
      lifecycle: {
        configuration: () => undefined,
        get revision() {
          return runtimeRevision;
        },
        tunGuard: undefined,
      },
      stateRevision: () => stateRevision,
      bootId: "test-boot",
      startedAt: "2026-09-08T00:00:00.000Z",
      version: "1.2.3",
      layout: {},
    } as unknown as DaemonContext;

    const first = readDaemonStatus(ctx);
    stateRevision = 1;
    runtimeRevision = 1;
    const afterMutation = readDaemonStatus(ctx);
    assert.equal(afterMutation, first);
    firstCore.resolve({ running: false, version: "v1.0.0" });
    const [initial, refreshed] = await Promise.all([first, afterMutation]);

    assert.equal(statusCalls, 2);
    assert.equal(initial.core.running, true);
    assert.equal(refreshed.core.running, true);
    assert.deepEqual(initial.revisions, { state: 1, runtime: 1 });
  });
});
