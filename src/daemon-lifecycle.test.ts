import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
  DEFAULT_DAEMON_START_TIMEOUT_MS,
  daemonSpawnEnv,
  evaluateDaemon,
  readDaemonPidRecord,
  spawnDaemon,
  stopDaemonFromCli,
} from "./daemon-lifecycle.js";
import { sashLayout } from "./paths.js";
import { githubTokenEnv } from "./process.js";
import { DEFAULT_SETTINGS } from "./settings.js";
import { acquireStateLock, type StateLockRecord } from "./state-lock.js";
import { createTestState, testSettings } from "./testing/state.js";

describe("daemon spawn environment", () => {
  const layout = sashLayout(path.join(os.tmpdir(), "sash-daemon-spawn-env"));

  it("forwards only the GitHub token and keeps unrelated credentials scrubbed", () => {
    const env = daemonSpawnEnv(layout, {
      PATH: "/usr/bin",
      GITHUB_TOKEN: "ghp_daemon",
      GH_TOKEN: "gh_daemon",
      GITHUB_PAT: "pat-secret",
      NPM_TOKEN: "npm-secret",
      npm_config_userconfig: "/tmp/credentialed-npmrc",
      SASH_HOME: "/somewhere/else",
      SAFE_VAR: "keep",
    });

    assert.equal(env.GITHUB_TOKEN, "ghp_daemon");
    assert.equal(env.GH_TOKEN, "gh_daemon");
    assert.equal(env.GITHUB_PAT, undefined);
    assert.equal(env.NPM_TOKEN, undefined);
    assert.equal(env.npm_config_userconfig, undefined);
    assert.equal(env.SAFE_VAR, "keep");
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.SASH_HOME, layout.root);
  });

  it("re-adds the GitHub token after the rest of the environment was scrubbed", () => {
    const env = daemonSpawnEnv(layout, {
      GITHUB_TOKEN: "ghp_daemon",
      NPM_TOKEN: "npm-secret",
    });

    assert.equal(env.GITHUB_TOKEN, "ghp_daemon");
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.NPM_TOKEN, undefined);
  });

  it("githubTokenEnv copies only the two GitHub token names, and only when set", () => {
    assert.deepEqual(
      githubTokenEnv({
        GITHUB_TOKEN: "ghp_daemon",
        GH_TOKEN: "gh_daemon",
        GITHUB_PAT: "pat-secret",
        NPM_TOKEN: "npm-secret",
        PATH: "/usr/bin",
      }),
      { GITHUB_TOKEN: "ghp_daemon", GH_TOKEN: "gh_daemon" },
    );
    assert.deepEqual(githubTokenEnv({ GITHUB_TOKEN: "", GH_TOKEN: undefined }), {});
  });
});

describe("daemon ownership evaluation", () => {
  let root: string;
  let server: http.Server | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-daemon-lifecycle-test-"));
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
    // Windows keeps a just-exited sashd's directory locked for a moment.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it("accepts bounded daemon PID records and ignores extra fields", () => {
    const layout = sashLayout(root);
    fs.mkdirSync(layout.stateDir, { recursive: true });
    const valid = {
      pid: 1234,
      token: "boot-token",
      port: 19090,
    };
    fs.writeFileSync(
      layout.daemonPidFile,
      `${JSON.stringify({ ...valid, future: true, startedAt: "2026-01-01T00:00:00.000Z" })}\n`,
    );
    assert.deepEqual(readDaemonPidRecord(layout), valid);

    for (const document of [
      null,
      [],
      { ...valid, pid: 0 },
      { ...valid, pid: 1.5 },
      { ...valid, pid: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, token: "   " },
      { ...valid, port: 0 },
      { ...valid, port: 65_536 },
      { ...valid, port: 19090.5 },
    ]) {
      fs.writeFileSync(layout.daemonPidFile, `${JSON.stringify(document)}\n`);
      assert.equal(readDaemonPidRecord(layout), undefined);
    }
  });

  it("treats a live singleton lease without a PID record as a starting daemon", async () => {
    const layout = sashLayout(root);
    const lease = await acquireStateLock(layout.daemonLeaseFile, { purpose: "test sashd" });
    try {
      const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });
      assert.deepEqual(state, {
        kind: "unhealthy",
        running: true,
        healthy: false,
        pid: process.pid,
      });
    } finally {
      lease.release();
    }
  });

  it("treats an unreadable singleton lease as a stale acquisition artefact", async () => {
    const layout = sashLayout(root);
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(layout.daemonLeaseFile, "{ broken");

    const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });

    assert.equal(state.running, false);
    assert.equal(state.healthy, false);
  });

  it("reports a dead singleton lease as stale rather than running", async () => {
    const layout = sashLayout(root);
    const dead: StateLockRecord = {
      pid: 2_147_483_647,
      token: "dead-daemon-token",
      purpose: "dead sashd",
    };
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(layout.daemonLeaseFile, `${JSON.stringify(dead)}\n`);

    const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });

    assert.deepEqual(state, {
      kind: "stopped",
      running: false,
      healthy: false,
      pid: dead.pid,
    });
  });

  it("reports a recycled daemon pid record as stopped", async () => {
    const layout = sashLayout(root);
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      fs.mkdirSync(layout.stateDir, { recursive: true });
      fs.writeFileSync(
        layout.daemonPidFile,
        `${JSON.stringify({
          pid: child.pid,
          token: "stale-token",
          port: 19090,
          exe: "/nonexistent/sashd-image",
        })}\n`,
      );
      fs.writeFileSync(
        layout.daemonLeaseFile,
        `${JSON.stringify({
          pid: child.pid,
          token: "stale-lease",
          purpose: "sashd singleton",
          exe: "/nonexistent/sashd-image",
        })}\n`,
      );

      const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });

      assert.equal(state.kind, "stopped");
      assert.equal(state.running, false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("keeps a recycled-pid record alive when the image name matches a legacy record", async () => {
    const layout = sashLayout(root);
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      fs.mkdirSync(layout.stateDir, { recursive: true });
      fs.writeFileSync(
        layout.daemonPidFile,
        `${JSON.stringify({ pid: child.pid, token: "stale-token", port: 19090 })}\n`,
      );

      const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });

      // No recorded exe: only the image name is checked; a node child counts
      // as possibly-alive, so the daemon still fails closed.
      assert.equal(state.running, true);
      assert.equal(state.healthy, false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("fails closed for a live PID without its singleton lease", async () => {
    const layout = sashLayout(root);
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(
      layout.daemonPidFile,
      `${JSON.stringify({
        pid: process.pid,
        token: "stale-token",
        port: 19090,
        startedAt: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );

    const state = await evaluateDaemon(layout, { ...DEFAULT_SETTINGS });

    assert.equal(state.running, true);
    assert.equal(state.healthy, false);
    assert.equal(state.pid, process.pid);
  });

  it("requires a matching singleton lease, PID and boot token", async () => {
    const layout = sashLayout(root);
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          bootId: "boot-token",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(
      layout.daemonPidFile,
      `${JSON.stringify({
        pid: process.pid,
        token: "boot-token",
        port,
        startedAt: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );

    const lease = await acquireStateLock(layout.daemonLeaseFile, { purpose: "test sashd" });
    const state = await evaluateDaemon(layout, testSettings({ daemonPort: port }));
    lease.release();

    assert.equal(state.running, true);
    assert.equal(state.healthy, true);
    assert.equal(state.pid, process.pid);
  });

  it("does not mark a live PID safe to replace when its health token mismatches", async () => {
    const layout = sashLayout(root);
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          bootId: "different-token",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(
      layout.daemonPidFile,
      `${JSON.stringify({
        pid: process.pid,
        token: "expected-token",
        port,
        startedAt: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );

    const lease = await acquireStateLock(layout.daemonLeaseFile, { purpose: "test sashd" });
    const state = await evaluateDaemon(layout, {
      ...DEFAULT_SETTINGS,
      daemonPort: port,
      daemonSecret: "test-secret",
    });
    lease.release();

    assert.equal(state.running, true);
    assert.equal(state.healthy, false);
    assert.equal(state.pid, process.pid);
  });

  it("refuses to stop a leased daemon when the boot token no longer matches", async () => {
    const layout = sashLayout(root);
    let shutdownRequests = 0;
    server = http.createServer((req, res) => {
      if (req.url === "/sash/daemon/shutdown") shutdownRequests += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          bootId: "successor-token",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    fs.mkdirSync(layout.stateDir, { recursive: true });
    fs.writeFileSync(
      layout.daemonPidFile,
      `${JSON.stringify({
        pid: process.pid,
        token: "expected-token",
        port,
        startedAt: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );
    const lease = await acquireStateLock(layout.daemonLeaseFile, { purpose: "test sashd" });

    try {
      const stopped = await stopDaemonFromCli({
        layout,
        settings: { ...DEFAULT_SETTINGS, daemonPort: port, daemonSecret: "test-secret" },
      });
      assert.equal(stopped, false);
      assert.equal(shutdownRequests, 0);
    } finally {
      lease.release();
    }
  });

  it("serializes concurrent daemon spawns behind the singleton startup lock", {
    timeout: 30_000,
  }, async () => {
    const layout = sashLayout(root);
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const settings = {
      ...testSettings(),
      daemonPort: port,
      secret: "test-core-secret",
      daemonSecret: "test-daemon-secret",
    };
    createTestState(layout, settings);

    let pid: number | undefined;
    try {
      const [first, second] = await Promise.all([
        spawnDaemon({ layout, settings, timeoutMs: 15_000 }),
        spawnDaemon({ layout, settings, timeoutMs: 15_000 }),
      ]);
      pid = first.pid;
      assert.equal(second.pid, first.pid);
      const state = await evaluateDaemon(layout, settings);
      assert.equal(state.running, true);
      assert.equal(state.healthy, true);
      assert.equal(state.pid, first.pid);
    } finally {
      const stopped = await stopDaemonFromCli({ layout, settings, timeoutMs: 10_000 });
      assert.equal(stopped, true, `failed to stop spawned daemon PID ${pid ?? "unknown"}`);
    }
  });

  it("surfaces a clear startup error when the daemon port is already in use", {
    timeout: 30_000,
  }, async () => {
    const layout = sashLayout(root);
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as AddressInfo).port;
    const settings = { ...testSettings(), daemonPort: port };
    createTestState(layout, settings);
    try {
      await assert.rejects(
        spawnDaemon({ layout, settings, timeoutMs: 15_000 }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /already in use/);
          assert.ok(error.message.includes(String(port)));
          return true;
        },
      );
      assert.match(
        fs.readFileSync(layout.daemonErrLogFile, "utf8"),
        /\[sashd\] fatal: .*already in use/,
      );
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("uses a 20-second default startup timeout for cold-start and defender headroom", () => {
    assert.equal(DEFAULT_DAEMON_START_TIMEOUT_MS, 20_000);
  });
});
