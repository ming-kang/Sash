import assert from "node:assert/strict";
import { describe, it, onTestFinished } from "vitest";
import { loadSettings } from "./app-state.js";
import { writeInstallRecord } from "./core.js";
import type { DaemonScheduler } from "./daemon/scheduler.js";
import type { CoreState, CoreSupervisor } from "./supervisor.js";
import type { SystemProxyController } from "./sysproxy/manager.js";
import { useDaemonTestHarness } from "./testing/daemon-harness.js";

describe("daemon status and system proxy", () => {
  const h = useDaemonTestHarness();

  describe("GET /sash/status", () => {
    it("never publishes proxy URL credentials, including to authenticated clients", async () => {
      const previous = process.env.HTTPS_PROXY;
      process.env.HTTPS_PROXY = "http://fixture-user:fixture-password@127.0.0.1:19876";
      onTestFinished(() => {
        if (previous === undefined) delete process.env.HTTPS_PROXY;
        else process.env.HTTPS_PROXY = previous;
      });
      await h.startServer();
      for (const token of ["", h.settings.daemonSecret]) {
        const response = await h.apiRequest("/sash/daemon/status", { token });
        assert.equal(response.statusCode, 200);
        const text = JSON.stringify(response.data);
        assert.ok(!text.includes("fixture-user") && !text.includes("fixture-password"));
        assert.ok(text.includes("127.0.0.1:19876"));
      }
    });

    it("returns daemon, core, system proxy, and canonical installed version", async () => {
      await h.startServer();
      writeInstallRecord(
        {
          coreVersion: "v1.2.3",
        },
        h.layout,
      );
      const res = await h.apiRequest("/sash/daemon/status");
      assert.equal(res.statusCode, 200);
      const data = res.data as {
        daemon: { pid: number };
        core: { running: boolean; version?: string };
        systemProxy: { desired: boolean };
      };
      assert.equal(data.daemon.pid, process.pid);
      assert.equal(data.core.running, false);
      assert.equal(data.core.version, "v1.2.3");
      assert.equal(data.systemProxy.desired, false);
    });

    it("keeps health responsive while async proxy inspection is pending", async () => {
      let inspectFresh: boolean | undefined;
      let inspectEnteredResolve: (() => void) | undefined;
      const inspectEntered = new Promise<void>((resolve) => {
        inspectEnteredResolve = resolve;
      });
      let releaseInspect: (() => void) | undefined;
      const inspectBlocked = new Promise<void>((resolve) => {
        releaseInspect = resolve;
      });
      const systemProxy: SystemProxyController = {
        supported: true,
        apply: async () => {},
        release: async () => {},
        inspect: async (fresh) => {
          inspectFresh = fresh;
          inspectEnteredResolve?.();
          await inspectBlocked;
          return {
            applied: false,
            state: { supported: true, enabled: false },
            appliedKnown: true,
            stateKnown: true,
          };
        },
      };
      await h.startServer({ systemProxy });

      const status = h.apiRequest("/sash/daemon/status?fresh=1");
      await inspectEntered;
      const health = await h.apiRequest("/sash/daemon/health");
      assert.equal(health.statusCode, 200);
      releaseInspect?.();
      assert.equal((await status).statusCode, 200);
      assert.equal(inspectFresh, true);
    });
  });

  describe("system proxy management", () => {
    it("persists system proxy enable/disable and dispatches to the controller", async () => {
      let enabledCalls = 0;
      let disabledCalls = 0;
      let applied = false;
      const systemProxy: SystemProxyController = {
        supported: true,
        apply: async () => {
          enabledCalls++;
          applied = true;
        },
        release: async () => {
          if (!applied) return;
          disabledCalls++;
          applied = false;
        },
        inspect: async () => ({
          applied,
          appliedKnown: true,
          stateKnown: true,
          state: { supported: true, enabled: applied, server: "127.0.0.1:7890" },
        }),
      };

      let running = false;
      let ownership: object = {};
      const fakeSupervisor = {
        isRunning: () => running,
        ownedCoreSnapshot: () => (running ? { session: ownership, pid: 1234 } : undefined),
        ownsCore: (snapshot: { session: object }) => running && snapshot.session === ownership,
        status: async (): Promise<CoreState> => ({ running, healthy: running }),
        start: async () => {
          running = true;
          ownership = {};
          return { pid: 1234, version: "v1.0.0" };
        },
        stop: async () => {
          running = false;
          ownership = {};
        },
        restart: async () => {
          running = true;
          ownership = {};
          return { pid: 1234, version: "v1.0.0" };
        },
        cleanStaleCore: async () => {},
      } as unknown as CoreSupervisor;

      await h.startServer({ supervisor: fakeSupervisor, systemProxy });

      const failRes = await h.apiRequest("/sash/settings", {
        method: "PATCH",
        body: { systemProxy: true },
      });
      assert.equal(failRes.statusCode, 409);
      assert.equal((failRes.data as { error: { code: string } }).error.code, "core_unhealthy");

      await h.apiRequest("/sash/core/start", { method: "POST" });

      const enableRes = await h.apiRequest("/sash/settings", {
        method: "PATCH",
        body: { systemProxy: true },
      });
      assert.equal(enableRes.statusCode, 200);
      assert.equal(enabledCalls, 1);

      const stateRes = await h.apiRequest("/sash/proxy");
      assert.equal(stateRes.statusCode, 200);
      const state = stateRes.data as { desired: boolean; applied: boolean };
      assert.equal(state.desired, true);
      assert.equal(state.applied, true);

      const disableRes = await h.apiRequest("/sash/settings", {
        method: "PATCH",
        body: { systemProxy: false },
      });
      assert.equal(disableRes.statusCode, 200);
      assert.equal(disabledCalls, 1);
    });

    it("persists proxy-off despite release failure without fetching or validating profiles", async () => {
      let fetches = 0;
      let releases = 0;
      const systemProxy: SystemProxyController = {
        supported: true,
        apply: async () => {},
        release: async () => {
          if (++releases === 1) throw new Error("release failed");
        },
        inspect: async () => ({
          appliedKnown: true,
          stateKnown: true,
          applied: true,
          state: { supported: true, enabled: true },
        }),
      };
      h.settings = { ...h.settings, systemProxy: true };
      await h.startServer({
        systemProxy,
        fetchProfile: async () => {
          fetches++;
          return {
            yamlText: "rules:\n  - MATCH,DIRECT\n",
          };
        },
      });

      const response = await h.apiRequest("/sash/settings", {
        method: "PATCH",
        body: { systemProxy: false },
      });
      assert.equal(response.statusCode, 500);
      assert.equal(fetches, 0);
      assert.equal(loadSettings(h.layout).systemProxy, false);
    });

    it("returns shutdown cleanup failures without stopping the listener or scheduler", async () => {
      let releases = 0;
      let clears = 0;
      const timer = { unref: () => timer } as unknown as NodeJS.Timeout;
      const scheduler: DaemonScheduler = {
        setInterval: ((_: () => void) => timer) as typeof setInterval,
        clearInterval: (() => {
          clears++;
        }) as typeof clearInterval,
        setTimeout: ((_: () => void) => timer) as typeof setTimeout,
        clearTimeout: (() => {
          clears++;
        }) as typeof clearTimeout,
      };
      const systemProxy: SystemProxyController = {
        supported: true,
        apply: async () => {},
        release: async () => {
          if (++releases === 1) throw new Error("restore failed");
        },
        inspect: async () => ({
          appliedKnown: true,
          stateKnown: true,
          applied: false,
          state: { supported: true, enabled: false },
        }),
      };
      const inst = await h.startServer({ systemProxy, scheduler });

      const failed = await h.apiRequest("/sash/daemon/shutdown", { method: "POST" });
      assert.equal(failed.statusCode, 500);
      assert.equal(inst.server.listening, true);
      assert.equal(clears, 0);

      const closed = new Promise<void>((resolve) => inst.server.once("close", resolve));
      const successful = await h.apiRequest("/sash/daemon/shutdown", { method: "POST" });
      assert.equal(successful.statusCode, 204);
      await closed;
      assert.equal(inst.server.listening, false);
      assert.equal(clears, 2);
    });

    it("closes mutation admission before stopping Core", async () => {
      let running = true;
      let starts = 0;
      let stopEnteredResolve: (() => void) | undefined;
      let releaseStop: (() => void) | undefined;
      const stopEntered = new Promise<void>((resolve) => {
        stopEnteredResolve = resolve;
      });
      const supervisor = {
        isRunning: () => running,
        ownedCoreSnapshot: () => (running ? { child: {}, pid: 1234 } : undefined),
        ownsCore: () => running,
        status: async (): Promise<CoreState> => ({ running, healthy: running, pid: 1234 }),
        start: async () => {
          starts++;
          running = true;
          return { pid: 1234 };
        },
        stop: async () => {
          stopEnteredResolve?.();
          await new Promise<void>((resolve) => {
            releaseStop = resolve;
          });
          running = false;
        },
        restart: async () => ({ pid: 1234 }),
        cleanStaleCore: async () => {},
      } as unknown as CoreSupervisor;
      const inst = await h.startServer({ supervisor });

      const maintenance = h.apiRequest("/sash/daemon/shutdown", { method: "POST" });
      await stopEntered;
      const inserted = await h.apiRequest("/sash/core/start", { method: "POST" });
      assert.equal(inserted.statusCode, 503);
      assert.equal(starts, 0);

      const closed = new Promise<void>((resolve) => inst.server.once("close", resolve));
      releaseStop?.();
      const result = await maintenance;
      assert.equal(result.statusCode, 204);
      await closed;
    });

    it("allows daemon close to be retried after a transient cleanup failure", async () => {
      let releases = 0;
      const systemProxy: SystemProxyController = {
        supported: true,
        apply: async () => {},
        release: async () => {
          releases++;
          if (releases === 1) throw new Error("transient restore failure");
        },
        inspect: async () => ({
          applied: false,
          state: { supported: true, enabled: false },
          appliedKnown: true,
          stateKnown: true,
        }),
      };
      const inst = await h.startServer({ systemProxy });

      await assert.rejects(inst.close(), /transient restore failure/);
      await inst.close();

      assert.equal(releases, 2);
      assert.equal(inst.server.listening, false);
    });
  });
});
