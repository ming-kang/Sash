import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";
import { type CoreRunnerOptions, createCoreRunner } from "./core-runner.js";
import { mihomoEngine } from "./engine/index.js";
import { sashLayout } from "./paths.js";
import { type KillProcessOptions, readPidRecord, writePidRecord } from "./process.js";
import { DEFAULT_SETTINGS } from "./settings.js";
import {
  CORE_LOG_ROTATE_BYTES,
  CoreSupervisor,
  type CoreSupervisorOptions,
  rotateCoreLogs,
} from "./supervisor.js";
import type { HostedCore } from "./tun-service.js";

function createSupervisor(
  options: Omit<CoreSupervisorOptions, "runner"> & Omit<CoreRunnerOptions, "layout" | "engine">,
): CoreSupervisor {
  const { spawnFn, isAliveFn, killFn, classifyIdentityFn, tunHost, tunExpected, ...supervision } =
    options;
  return new CoreSupervisor({
    ...supervision,
    runner: createCoreRunner({
      layout: options.layout,
      engine: options.engine,
      spawnFn,
      isAliveFn,
      killFn,
      classifyIdentityFn,
      tunHost,
      tunExpected,
    }),
  });
}

test("restart: stale exit event from the replaced core does not clobber the new one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");

  const server = http.createServer((req, res) => {
    if (req.url === "/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: "v-test", meta: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const children: ChildProcess[] = [];
  const spawnFn = (): ChildProcess => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    children.push(child);
    return child;
  };

  const settings = { ...DEFAULT_SETTINGS, controller: `127.0.0.1:${port}`, secret: "" };
  let exitCalls = 0;
  const supervisor = createSupervisor({
    layout,
    settings: () => settings,
    engine: mihomoEngine,
    spawnFn,
    waitHealthyMs: 8000,
    onExit: () => {
      exitCalls += 1;
    },
  });

  try {
    const first = await supervisor.start();
    const oldChild = children[0];
    assert.ok(oldChild);
    const firstStatus = await supervisor.status();
    assert.equal(firstStatus.pid, first.pid);

    await supervisor.stop();
    const second = await supervisor.start();
    assert.ok(second.pid);
    assert.notEqual(first.pid, second.pid);

    // On Windows the exit event is routinely dispatched only after start() has
    // already assigned the new child handle.
    if (oldChild.listenerCount("exit") > 0) {
      oldChild.emit("exit", 0, null);
    }

    const state = await supervisor.status();
    assert.equal(state.running, true);
    assert.equal(state.pid, second.pid);
    assert.equal(state.healthy, true);
    assert.equal(exitCalls, 0);

    const record = readPidRecord(layout.pidFile);
    assert.equal(record?.pid, second.pid);
  } finally {
    await supervisor.stop().catch(() => {});
    for (const child of children) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stop verifies its Core by child handle and preserves ownership when termination fails", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-stop-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");

  const server = http.createServer((req, res) => {
    if (req.url === "/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: "v-test", meta: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const fakeChild = Object.assign(new EventEmitter(), { pid: 4242 }) as ChildProcess;
  const settings = { ...DEFAULT_SETTINGS, controller: `127.0.0.1:${port}` };
  let verify: KillProcessOptions["verify"] | undefined;
  const supervisor = createSupervisor({
    layout,
    settings: () => settings,
    engine: mihomoEngine,
    spawnFn: () => fakeChild,
    isAliveFn: (pid) => pid === fakeChild.pid,
    classifyIdentityFn: () => {
      throw new Error("a spawned Core must not need an OS identity lookup");
    },
    killFn: async (_pid, options) => {
      verify = options.verify;
      return false;
    },
  });

  try {
    await supervisor.start();
    await assert.rejects(supervisor.stop(), /still running after termination attempt/);
    assert.equal(await verify?.(), "match");
    assert.equal(supervisor.isRunning(), true);
    assert.equal(readPidRecord(layout.pidFile)?.pid, fakeChild.pid);

    fakeChild.emit("exit", 0, null);
    assert.equal(await verify?.(), "mismatch");
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stale Core cleanup preserves PID state when identity is unknown", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-stale-test-"));
  const layout = sashLayout(root);
  writePidRecord(layout.pidFile, {
    pid: 4242,
    exe: layout.coreExe,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  let killCalled = false;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    isAliveFn: () => true,
    engine: mihomoEngine,
    classifyIdentityFn: () => "unknown",
    killFn: async () => {
      killCalled = true;
      return true;
    },
  });

  try {
    await assert.rejects(supervisor.cleanStaleCore(), /identity could not be verified/);
    assert.equal(killCalled, false);
    assert.equal(readPidRecord(layout.pidFile)?.pid, 4242);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stale Core cleanup clears a PID record that belongs to another executable", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-mismatch-test-"));
  const layout = sashLayout(root);
  writePidRecord(layout.pidFile, {
    pid: 4242,
    exe: layout.coreExe,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    isAliveFn: () => true,
    engine: mihomoEngine,
    classifyIdentityFn: () => "mismatch",
  });

  try {
    await supervisor.cleanStaleCore();
    assert.equal(readPidRecord(layout.pidFile), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("start terminates the child when PID ownership cannot be persisted", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-pid-write-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  fs.mkdirSync(layout.pidFile, { recursive: true });
  const fakeChild = Object.assign(new EventEmitter(), { pid: 4343 }) as ChildProcess;
  let alive = true;
  let killCalls = 0;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    engine: mihomoEngine,
    spawnFn: () => fakeChild,
    isAliveFn: () => alive,
    killFn: async () => {
      killCalls++;
      alive = false;
      return true;
    },
  });

  try {
    await assert.rejects(supervisor.start(), /Failed to persist Core PID ownership/);
    assert.equal(killCalls, 1);
    assert.equal(supervisor.isRunning(), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stale Core cleanup rejects a corrupt PID record", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-corrupt-pid-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(layout.stateDir, { recursive: true });
  fs.writeFileSync(layout.pidFile, "{ broken");
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    engine: mihomoEngine,
  });

  try {
    await assert.rejects(supervisor.cleanStaleCore(), /Core PID record is corrupt/);
    assert.equal(fs.readFileSync(layout.pidFile, "utf8"), "{ broken");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("status reports stopped when its controller probe outlives the owned child", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-status-race-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");

  let holdResponse: (() => void) | undefined;
  let probeStarted: (() => void) | undefined;
  const probeSeen = new Promise<void>((resolve) => {
    probeStarted = resolve;
  });
  let delayProbe = false;
  const server = http.createServer((_req, res) => {
    const respond = () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: "v-test", meta: true }));
    };
    if (delayProbe) {
      probeStarted?.();
      holdResponse = respond;
      return;
    }
    respond();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const child = Object.assign(new EventEmitter(), { pid: 5151 }) as ChildProcess;
  let alive = true;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS, controller: `127.0.0.1:${port}` }),
    engine: mihomoEngine,
    spawnFn: () => child,
    isAliveFn: () => alive,
    waitHealthyMs: 2000,
  });

  try {
    await supervisor.start();
    delayProbe = true;
    const status = supervisor.status();
    await probeSeen;
    alive = false;
    child.emit("exit", 0, null);
    holdResponse?.();

    assert.deepEqual(await status, { running: false });
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stale Core cleanup never trusts an executable path supplied by the PID record", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-recorded-exe-test-"));
  const layout = sashLayout(root);
  writePidRecord(layout.pidFile, {
    pid: process.pid,
    exe: process.execPath,
    startedAt: "2026-01-01T00:00:00.000Z",
  });
  let killCalled = false;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    isAliveFn: () => true,
    engine: mihomoEngine,
    classifyIdentityFn: () => "match",
    killFn: async () => {
      killCalled = true;
      return true;
    },
  });

  try {
    await assert.rejects(supervisor.cleanStaleCore(), /does not match the managed path/);
    assert.equal(killCalled, false);
    assert.equal(readPidRecord(layout.pidFile)?.pid, process.pid);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("start installs an error listener before rejecting a child without a PID", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-no-pid-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    exitCode: null,
    signalCode: null,
  }) as ChildProcess;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    engine: mihomoEngine,
    spawnFn: () => child,
  });

  try {
    await assert.rejects(supervisor.start(), /no PID returned/);
    assert.doesNotThrow(() => child.emit("error", new Error("late spawn failure")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("PID write failure preserves uncertain ownership when termination fails", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-pid-preserve-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  fs.mkdirSync(layout.pidFile, { recursive: true });
  const child = Object.assign(new EventEmitter(), {
    pid: 5353,
    exitCode: null,
    signalCode: null,
  }) as ChildProcess;
  let rmCalls = 0;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    spawnFn: () => child,
    isAliveFn: () => true,
    engine: mihomoEngine,
    killFn: async () => false,
  });

  try {
    await assert.rejects(
      supervisor.start(),
      /Failed to persist Core PID ownership:.*could not be confirmed stopped/,
    );
    assert.equal(supervisor.isRunning(), true);
    vi.spyOn(fs, "rmSync").mockImplementation((..._args: unknown[]): void => {
      rmCalls++;
    });
    child.emit("exit", 1, null);
    assert.equal(rmCalls, 0);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("start aborts an owned child after an asynchronous spawn error", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-spawn-error-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  const child = Object.assign(new EventEmitter(), {
    pid: 5454,
    exitCode: null,
    signalCode: null,
  }) as ChildProcess;
  let alive = true;
  let killCalls = 0;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS, controller: "127.0.0.1:1" }),
    engine: mihomoEngine,
    spawnFn: () => {
      setImmediate(() => child.emit("error", new Error("synthetic spawn failure")));
      return child;
    },
    isAliveFn: () => alive,
    killFn: async () => {
      killCalls++;
      alive = false;
      return true;
    },
    waitHealthyMs: 2000,
  });

  try {
    await assert.rejects(supervisor.start(), /Failed to start core: synthetic spawn failure/);
    assert.equal(killCalls, 1);
    assert.equal(supervisor.isRunning(), false);
    assert.equal(readPidRecord(layout.pidFile), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("health timeout aborts the child and clears its owned PID record", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-health-timeout-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  const child = Object.assign(new EventEmitter(), {
    pid: 5555,
    exitCode: null,
    signalCode: null,
  }) as ChildProcess;
  let alive = true;
  let killCalls = 0;
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS, controller: "127.0.0.1:1" }),
    spawnFn: () => child,
    isAliveFn: () => alive,
    killFn: async () => {
      killCalls++;
      alive = false;
      return true;
    },
    engine: mihomoEngine,
    waitHealthyMs: 20,
  });

  try {
    await assert.rejects(supervisor.start(), /external-controller did not become healthy/);
    assert.equal(killCalls, 1);
    assert.equal(supervisor.isRunning(), false);
    assert.equal(readPidRecord(layout.pidFile), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function spawnedFixture(prefix: string, killFn: () => Promise<boolean>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  const child = Object.assign(new EventEmitter(), { pid: 5656 }) as ChildProcess;
  const state = { alive: true };
  const exits: unknown[] = [];
  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS }),
    spawnFn: () => child,
    isAliveFn: () => state.alive,
    killFn,
    onExit: (code, signal) => {
      exits.push([code, signal]);
    },
    engine: {
      ...mihomoEngine,
      api(controller, secret, dispatcher) {
        const api = mihomoEngine.api(controller, secret, dispatcher);
        return { ...api, version: async () => "v-spawned" };
      },
    },
  });
  return { root, layout, child, state, supervisor, exits };
}

test("an unexpected exit is reported and clears the owned PID record", async () => {
  const f = spawnedFixture("sash-supervisor-unexpected-exit-test-", async () => true);
  try {
    await f.supervisor.start();
    assert.equal(readPidRecord(f.layout.pidFile)?.pid, 5656);
    f.state.alive = false;
    f.child.emit("exit", 1, null);
    assert.deepEqual(f.exits, [[1, null]]);
    assert.equal(f.supervisor.isRunning(), false);
    assert.equal(readPidRecord(f.layout.pidFile), undefined);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("an exit after an unconfirmed stop is not reported as unexpected", async () => {
  const f = spawnedFixture("sash-supervisor-late-exit-test-", async () => false);
  try {
    await f.supervisor.start();
    await assert.rejects(f.supervisor.stop(), /still running after termination attempt/);
    f.state.alive = false;
    f.child.emit("exit", 0, null);
    assert.deepEqual(f.exits, []);
    assert.equal(f.supervisor.isRunning(), false);
    assert.equal(readPidRecord(f.layout.pidFile), undefined);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

function hostedFixture(
  prefix: string,
  version: () => Promise<string> = async () => "v-hosted",
  tunExpected?: () => boolean,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.writeFileSync(layout.coreExe, "fake-core");
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "tun: {enable: true}\n");
  const host: HostedCore & {
    running: boolean;
    pid: number;
    starts: number;
    stops: number;
    unguards: number;
  } = {
    running: false,
    pid: 6565,
    starts: 0,
    stops: 0,
    unguards: 0,
    async start() {
      host.starts += 1;
      host.running = true;
      return { pid: host.pid };
    },
    async stop() {
      host.stops += 1;
      host.running = false;
    },
    async unguard() {
      host.unguards += 1;
    },
    async status() {
      return { running: host.running, pid: host.running ? host.pid : null };
    },
  };
  const settings = { ...DEFAULT_SETTINGS, tun: { ...DEFAULT_SETTINGS.tun, enable: true } };
  const exits: unknown[] = [];
  const supervisor = createSupervisor({
    layout,
    settings: () => settings,
    tunHost: host,
    ...(tunExpected ? { tunExpected } : {}),
    waitHealthyMs: 500,
    spawnFn: () => {
      throw new Error("a hosted TUN Core must not be spawned by Sash");
    },
    onExit: (code, signal) => {
      exits.push([code, signal]);
    },
    engine: {
      ...mihomoEngine,
      api(controller, secret, dispatcher) {
        const api = mihomoEngine.api(controller, secret, dispatcher);
        return { ...api, version };
      },
    },
  });
  return { root, layout, host, settings, supervisor, exits };
}

test("hosted TUN Core: the host starts and stops it under the usual ownership rules", async () => {
  const f = hostedFixture("sash-supervisor-hosted-test-");
  try {
    assert.deepEqual(await f.supervisor.start(), { pid: 6565, version: "v-hosted" });
    const owner = f.supervisor.ownedCoreSnapshot();
    assert.ok(owner);
    assert.equal(f.supervisor.ownsCore(owner), true);
    assert.equal((await f.supervisor.status()).pid, 6565);
    await assert.rejects(f.supervisor.start(), /already running/);
    await f.supervisor.stop();
    assert.equal(f.host.stops, 1);
    assert.equal(f.supervisor.isRunning(), false);
    assert.equal(f.supervisor.ownsCore(owner), false);
    assert.deepEqual(f.exits, []);
    assert.equal(readPidRecord(f.layout.pidFile), undefined);
  } finally {
    await f.supervisor.stop().catch(() => {});
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: an exit during startup reports the Core's recent errors", async () => {
  const f = hostedFixture("sash-supervisor-hosted-exit-test-");
  try {
    f.host.start = async () => {
      fs.appendFileSync(f.layout.coreErrLogFile, "fatal: configure tun interface: access denied\n");
      return { pid: f.host.pid };
    };
    await assert.rejects(f.supervisor.start(), /exited during startup[\s\S]*access denied/);
    assert.equal(f.supervisor.isRunning(), false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: the heartbeat reports a Core that went away", async () => {
  const f = hostedFixture("sash-supervisor-hosted-heartbeat-test-");
  try {
    vi.useFakeTimers();
    await f.supervisor.start();
    f.host.running = false;
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(f.supervisor.isRunning(), false);
    assert.deepEqual(f.exits, [[null, null]]);
    assert.equal(f.host.stops, 0);
    assert.equal(f.host.unguards, 0);
  } finally {
    vi.useRealTimers();
    await f.supervisor.stop().catch(() => {});
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: the heartbeat tolerates a briefly unreachable host", async () => {
  const f = hostedFixture("sash-supervisor-hosted-unreachable-test-");
  const status = f.host.status;
  try {
    vi.useFakeTimers();
    await f.supervisor.start();
    f.host.status = async () => {
      throw new Error("pipe busy");
    };
    await vi.advanceTimersByTimeAsync(2_000);
    assert.equal(f.supervisor.isRunning(), true);
    f.host.status = status;
    await vi.advanceTimersByTimeAsync(1_000);
    f.host.status = async () => {
      throw new Error("pipe gone");
    };
    await vi.advanceTimersByTimeAsync(2_000);
    assert.equal(f.supervisor.isRunning(), true);
    assert.deepEqual(f.exits, []);
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(f.supervisor.isRunning(), false);
    assert.deepEqual(f.exits, [[null, null]]);
  } finally {
    vi.useRealTimers();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: a failed stop keeps the session and resumes the heartbeat", async () => {
  const f = hostedFixture("sash-supervisor-hosted-stop-failure-test-");
  const stop = f.host.stop;
  try {
    vi.useFakeTimers();
    await f.supervisor.start();
    f.host.stop = async () => {
      throw new Error("pipe busy");
    };
    await assert.rejects(f.supervisor.stop(), /pipe busy/);
    assert.equal(f.supervisor.isRunning(), true);
    f.host.running = false;
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(f.supervisor.isRunning(), false);
    assert.deepEqual(f.exits, [[null, null]]);
  } finally {
    vi.useRealTimers();
    f.host.stop = stop;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: a failed start the host cannot stop keeps the session", async () => {
  const f = hostedFixture("sash-supervisor-hosted-abort-failure-test-", async () => {
    throw new Error("controller unreachable");
  });
  const stop = f.host.stop;
  try {
    fs.mkdirSync(f.layout.logsDir, { recursive: true });
    f.host.start = async () => {
      fs.appendFileSync(f.layout.coreErrLogFile, "fatal: controller bind failed\n");
      return { pid: f.host.pid };
    };
    f.host.running = true;
    f.host.stop = async () => {
      throw new Error("pipe busy");
    };
    await assert.rejects(
      f.supervisor.start(),
      /did not become healthy within 500ms\.\nRecent errors:\nfatal: controller bind failed\nThe TUN service could not stop the Core: pipe busy/,
    );
    assert.equal(f.supervisor.isRunning(), true);
    f.host.stop = stop;
    await f.supervisor.stop();
    assert.equal(f.supervisor.isRunning(), false);
    assert.deepEqual(f.exits, []);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: an orphan is stopped and converged when TUN is off", async () => {
  const f = hostedFixture(
    "sash-supervisor-hosted-orphan-test-",
    async () => "v-hosted",
    () => false,
  );
  try {
    f.host.running = true;
    await f.supervisor.cleanStaleCore();
    assert.equal(f.host.running, false);
    assert.equal(f.host.stops, 1);
    assert.equal(f.host.unguards, 1);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: an orphan stop keeps the guard when the configuration expects TUN", async () => {
  const f = hostedFixture(
    "sash-supervisor-hosted-orphan-keep-test-",
    async () => "v-hosted",
    () => true,
  );
  try {
    f.host.running = true;
    await f.supervisor.cleanStaleCore();
    assert.equal(f.host.running, false);
    assert.equal(f.host.stops, 1);
    assert.equal(f.host.unguards, 0);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: recovery keeps the host state when the configuration expects TUN", async () => {
  const f = hostedFixture(
    "sash-supervisor-hosted-keep-test-",
    async () => "v-hosted",
    () => true,
  );
  try {
    await f.supervisor.cleanStaleCore();
    assert.equal(f.host.stops, 0);
    assert.equal(f.host.unguards, 0);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: recovery converges the host state when TUN is off", async () => {
  const f = hostedFixture(
    "sash-supervisor-hosted-converge-test-",
    async () => "v-hosted",
    () => false,
  );
  try {
    await f.supervisor.cleanStaleCore();
    assert.equal(f.host.stops, 0);
    assert.equal(f.host.unguards, 1);
    assert.equal(f.host.running, false);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: recovery tolerates a convergence failure", async () => {
  const f = hostedFixture(
    "sash-supervisor-hosted-converge-failure-test-",
    async () => "v-hosted",
    () => false,
  );
  const warnings: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
    warnings.push(String(line));
  });
  try {
    f.host.unguard = async () => {
      throw new Error("pipe busy");
    };
    await f.supervisor.cleanStaleCore();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /pipe busy/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("hosted TUN Core: ordinary mode still spawns the Core as Sash's child", async () => {
  const f = hostedFixture("sash-supervisor-hosted-direct-test-");
  f.settings.tun = { ...f.settings.tun, enable: false };
  try {
    await assert.rejects(f.supervisor.start(), /must not be spawned/);
    assert.equal(f.host.starts, 0);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("rotateCoreLogs: file above threshold is rotated to .1 and replaces existing .1", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-rotate-threshold-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(layout.logsDir, { recursive: true });

  const logFd = fs.openSync(layout.coreLogFile, "w");
  fs.writeSync(logFd, "active-core-log-data");
  fs.ftruncateSync(logFd, CORE_LOG_ROTATE_BYTES);
  fs.closeSync(logFd);
  fs.writeFileSync(`${layout.coreLogFile}.1`, "stale-core-log-generation");

  const errFd = fs.openSync(layout.coreErrLogFile, "w");
  fs.writeSync(errFd, "active-core-err-data");
  fs.ftruncateSync(errFd, CORE_LOG_ROTATE_BYTES + 4096);
  fs.closeSync(errFd);
  fs.writeFileSync(`${layout.coreErrLogFile}.1`, "stale-core-err-generation");

  try {
    rotateCoreLogs(layout);

    assert.equal(fs.existsSync(layout.coreLogFile), false);
    assert.equal(fs.existsSync(layout.coreErrLogFile), false);

    assert.equal(fs.existsSync(`${layout.coreLogFile}.1`), true);
    assert.equal(fs.statSync(`${layout.coreLogFile}.1`).size, CORE_LOG_ROTATE_BYTES);

    assert.equal(fs.existsSync(`${layout.coreErrLogFile}.1`), true);
    assert.equal(fs.statSync(`${layout.coreErrLogFile}.1`).size, CORE_LOG_ROTATE_BYTES + 4096);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rotateCoreLogs: file below threshold is untouched", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-rotate-below-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(layout.logsDir, { recursive: true });

  fs.writeFileSync(layout.coreLogFile, "small core log");
  fs.writeFileSync(layout.coreErrLogFile, "small err log");

  try {
    rotateCoreLogs(layout);

    assert.equal(fs.existsSync(layout.coreLogFile), true);
    assert.equal(fs.readFileSync(layout.coreLogFile, "utf8"), "small core log");
    assert.equal(fs.existsSync(`${layout.coreLogFile}.1`), false);

    assert.equal(fs.existsSync(layout.coreErrLogFile), true);
    assert.equal(fs.readFileSync(layout.coreErrLogFile, "utf8"), "small err log");
    assert.equal(fs.existsSync(`${layout.coreErrLogFile}.1`), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rotateCoreLogs: symlink at the log path is not followed or rotated", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-rotate-symlink-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(layout.logsDir, { recursive: true });

  const targetLog = path.join(root, "symlink-target.log");
  const fd = fs.openSync(targetLog, "w");
  fs.writeSync(fd, "target-payload");
  fs.ftruncateSync(fd, CORE_LOG_ROTATE_BYTES + 1024);
  fs.closeSync(fd);

  try {
    fs.symlinkSync(targetLog, layout.coreLogFile);
  } catch {
    // Windows non-elevated: junctions are directory reparse points with isSymbolicLink() === true
    const targetDir = path.join(root, "symlink-target-dir");
    fs.mkdirSync(targetDir, { recursive: true });
    fs.symlinkSync(targetDir, layout.coreLogFile, "junction");
  }

  try {
    rotateCoreLogs(layout);

    const stat = fs.lstatSync(layout.coreLogFile);
    assert.equal(stat.isFile(), false);
    assert.equal(fs.existsSync(`${layout.coreLogFile}.1`), false);
    if (fs.existsSync(targetLog)) {
      assert.equal(fs.statSync(targetLog).size, CORE_LOG_ROTATE_BYTES + 1024);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rotateCoreLogs: rotation failure does not throw and logs a sashd warning", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-rotate-fail-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(layout.logsDir, { recursive: true });

  const fd = fs.openSync(layout.coreLogFile, "w");
  fs.ftruncateSync(fd, CORE_LOG_ROTATE_BYTES);
  fs.closeSync(fd);

  vi.spyOn(fs, "renameSync").mockImplementation(() => {
    const err = new Error("EBUSY: resource busy or locked, rename");
    (err as NodeJS.ErrnoException).code = "EBUSY";
    throw err;
  });

  const loggedErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((msg: unknown) => {
    loggedErrors.push(String(msg));
  });

  try {
    assert.doesNotThrow(() => {
      rotateCoreLogs(layout);
    });
    assert.equal(loggedErrors.length, 1);
    assert.match(loggedErrors[0] ?? "", /\[sashd\] Could not rotate Core log.*EBUSY/);
    assert.equal(fs.existsSync(layout.coreLogFile), true);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rotateCoreLogs: absent log files are safely ignored", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-rotate-absent-test-"));
  const layout = sashLayout(root);

  const loggedErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((msg: unknown) => {
    loggedErrors.push(String(msg));
  });

  try {
    assert.doesNotThrow(() => {
      rotateCoreLogs(layout);
    });
    assert.equal(loggedErrors.length, 0);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("defaultSpawn rotates oversized log files before opening append fds", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-supervisor-spawn-rotate-test-"));
  const layout = sashLayout(root);
  fs.mkdirSync(path.dirname(layout.coreExe), { recursive: true });
  fs.copyFileSync(process.execPath, layout.coreExe);
  fs.mkdirSync(path.dirname(layout.configFile), { recursive: true });
  fs.writeFileSync(layout.configFile, "mixed-port: 1\n");
  fs.mkdirSync(layout.logsDir, { recursive: true });

  const fd = fs.openSync(layout.coreLogFile, "w");
  fs.ftruncateSync(fd, CORE_LOG_ROTATE_BYTES);
  fs.closeSync(fd);

  const supervisor = createSupervisor({
    layout,
    settings: () => ({ ...DEFAULT_SETTINGS, controller: "127.0.0.1:1" }),
    engine: mihomoEngine,
    waitHealthyMs: 50,
  });

  try {
    await supervisor.start().catch(() => {});
    assert.equal(fs.existsSync(`${layout.coreLogFile}.1`), true);
    assert.equal(fs.statSync(`${layout.coreLogFile}.1`).size, CORE_LOG_ROTATE_BYTES);
  } finally {
    await supervisor.stop();
    // Windows can retain executable/directory handles briefly after process exit.
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
