import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";
import { runLogs } from "./commands/logs.js";
import {
  followLogFile,
  LOG_FOLLOW_CHUNK_BYTES,
  logCursorAtEnd,
  readLogGrowth,
} from "./log-follow.js";
import { sashLayout } from "./paths.js";
import { buildSanitizedEnv, killProcessGracefully } from "./process.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("timed out waiting for log follower output");
}

describe("log line counts", () => {
  it("reads all diagnostic logs while settings are corrupt without modifying state", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-corrupt-test-"));
    const previousHome = process.env.SASH_HOME;
    process.env.SASH_HOME = root;
    const layout = sashLayout();
    const chunks: string[] = [];
    const output = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      });
    try {
      fs.writeFileSync(layout.settingsFile, "{ broken");
      fs.mkdirSync(layout.logsDir);
      const cases = [
        { file: layout.coreLogFile, options: {} },
        { file: layout.coreErrLogFile, options: { errors: true } },
        { file: layout.daemonLogFile, options: { daemon: true } },
        { file: layout.daemonErrLogFile, options: { daemon: true, errors: true } },
        { file: layout.sashLogFile, options: { startup: true } },
      ];
      for (const { file, options } of cases) {
        const message = `diagnostic ${path.basename(file)}`;
        fs.writeFileSync(file, `${message}\n`);
        await runLogs(options);
        assert.equal(chunks.at(-1), `${message}\n`);
      }
      assert.equal(fs.readFileSync(layout.settingsFile, "utf8"), "{ broken");
    } finally {
      output.mockRestore();
      if (previousHome === undefined) delete process.env.SASH_HOME;
      else process.env.SASH_HOME = previousHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("sash logs --json", () => {
  const originalHome = process.env.SASH_HOME;
  const originalExitCode = process.exitCode;
  const roots: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = originalExitCode;
    if (originalHome === undefined) delete process.env.SASH_HOME;
    else process.env.SASH_HOME = originalHome;
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  function captureStdout(): () => string {
    let output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    });
    return () => output;
  }

  function logHome(): ReturnType<typeof sashLayout> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-json-test-"));
    roots.push(root);
    process.env.SASH_HOME = root;
    const layout = sashLayout(root);
    fs.mkdirSync(layout.logsDir, { recursive: true });
    return layout;
  }

  it("emits one structured snapshot for every log source", async () => {
    const layout = logHome();
    const cases = [
      { options: {}, file: layout.coreLogFile, source: "core" },
      { options: { errors: true }, file: layout.coreErrLogFile, source: "core-errors" },
      { options: { daemon: true }, file: layout.daemonLogFile, source: "daemon" },
      {
        options: { daemon: true, errors: true },
        file: layout.daemonErrLogFile,
        source: "daemon-errors",
      },
      { options: { startup: true }, file: layout.sashLogFile, source: "startup" },
    ];
    for (const { options, file, source } of cases) {
      fs.writeFileSync(file, "first\nsecond\nthird\n");
      const output = captureStdout();
      await runLogs({ ...options, lines: 2, json: true });
      assert.deepEqual(JSON.parse(output()), { source, file, lines: ["second", "third"] });
      vi.restoreAllMocks();
    }
  });

  it("represents a missing or empty log as an empty snapshot", async () => {
    const layout = logHome();
    const missingOutput = captureStdout();
    await runLogs({ json: true });
    assert.deepEqual(JSON.parse(missingOutput()), {
      source: "core",
      file: layout.coreLogFile,
      lines: [],
    });
    vi.restoreAllMocks();

    fs.writeFileSync(layout.coreLogFile, "\n\n");
    const emptyOutput = captureStdout();
    await runLogs({ json: true });
    assert.deepEqual(JSON.parse(emptyOutput()), {
      source: "core",
      file: layout.coreLogFile,
      lines: [],
    });
  });

  it("rejects incompatible sources and follow mode as structured errors", async () => {
    logHome();
    const sourceError = captureStdout();
    await runLogs({ json: true, startup: true, daemon: true });
    assert.equal(process.exitCode, 1);
    assert.match(JSON.parse(sourceError()).error, /--startup.*--daemon/);
    vi.restoreAllMocks();
    process.exitCode = originalExitCode;

    const followError = captureStdout();
    await runLogs({ json: true, follow: true });
    assert.equal(process.exitCode, 1);
    assert.match(JSON.parse(followError()).error, /--json.*--follow/);
  });
});

describe("log file growth", () => {
  it("reads bounded chunks and resets on truncation and identity replacement", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-growth-test-"));
    const file = path.join(root, "follow.log");
    try {
      fs.writeFileSync(file, "before\n");
      let cursor = logCursorAtEnd(file);
      const originalIdentity = cursor.identity;
      const appended = "x".repeat(LOG_FOLLOW_CHUNK_BYTES * 2 + 1);
      fs.appendFileSync(file, appended);

      const chunks: Buffer[] = [];
      let growth = readLogGrowth(file, cursor);
      while (growth.chunks.length > 0) {
        assert.ok(growth.chunks.every((chunk) => chunk.length <= LOG_FOLLOW_CHUNK_BYTES));
        chunks.push(...growth.chunks);
        cursor = growth.cursor;
        growth = readLogGrowth(file, cursor);
      }
      assert.equal(Buffer.concat(chunks).toString("utf8"), appended);

      fs.writeFileSync(file, "truncated\n");
      const truncated = readLogGrowth(file, cursor);
      assert.equal(Buffer.concat(truncated.chunks).toString("utf8"), "truncated\n");
      assert.equal(truncated.cursor.identity, originalIdentity);

      const rotatedPath = path.join(root, "follow.log.1");
      fs.renameSync(file, rotatedPath);
      fs.writeFileSync(file, "replacement\n");
      const replacement = readLogGrowth(file, truncated.cursor);
      assert.equal(Buffer.concat(replacement.chunks).toString("utf8"), "replacement\n");
      assert.notEqual(replacement.cursor.identity, originalIdentity);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("followLogFile", () => {
  for (const change of ["append", "rotate"] as const) {
    it(`prints each line once when ${change} occurs between tail capture and follow`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-log-handoff-"));
      const previousHome = process.env.SASH_HOME;
      process.env.SASH_HOME = root;
      const file = sashLayout(root).coreLogFile;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "before\n");
      const original = fs.fstatSync;
      let changed = false;
      vi.spyOn(fs, "fstatSync").mockImplementation(((...args: Parameters<typeof fs.fstatSync>) => {
        const stat = original(...args);
        if (!changed) {
          changed = true;
          if (change === "rotate") fs.renameSync(file, `${file}.old`);
          fs.appendFileSync(file, "between\n");
        }
        return stat;
      }) as typeof fs.fstatSync);
      let text = "";
      const output = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk: string | Uint8Array) => {
          text += String(chunk);
          return true;
        });
      const listeners = process.listeners("SIGINT");
      const following = runLogs({ follow: true });
      try {
        await waitFor(() => text.includes("between"));
        assert.equal(text.match(/between/g)?.length, 1);
        assert.equal(text.match(/before/g)?.length, 1);
      } finally {
        const stop = process.listeners("SIGINT").find((listener) => !listeners.includes(listener));
        stop?.call(process, "SIGINT");
        await following;
        output.mockRestore();
        if (previousHome === undefined) delete process.env.SASH_HOME;
        else process.env.SASH_HOME = previousHome;
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    });
  }

  it("exits silently with zero when the CLI output pipe closes", { timeout: 15_000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-log-pipe-"));
    const file = sashLayout(root).coreLogFile;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "first\n");
    const child = spawn(
      process.execPath,
      ["--import", "tsx", path.resolve("src/cli.ts"), "logs", "-f", "-n", "1"],
      {
        env: { ...buildSanitizedEnv(), SASH_HOME: root },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let text = "";
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    const closed = once(child, "close");
    let timer: NodeJS.Timeout | undefined;
    try {
      await waitFor(() => text.includes("first"), 5000);
      child.stdout.destroy();
      fs.appendFileSync(file, "after pipe closed\n");
      const [code] = await Promise.race([
        closed,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("log CLI did not exit after EPIPE")), 5000);
        }),
      ]);
      assert.equal(code, 0, errors);
      assert.equal(errors, "");
    } finally {
      if (timer) clearTimeout(timer);
      if (child.pid && child.exitCode === null && child.signalCode === null)
        assert.equal(
          await killProcessGracefully(child.pid, {
            verify: () =>
              child.exitCode === null && child.signalCode === null ? "match" : "mismatch",
          }),
          true,
        );
      await closed;
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it("watches the native canonical directory when following an aliased path", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-alias-test-"));
    const directory = path.join(root, "logs");
    const alias = path.join(root, "alias");
    const controller = new AbortController();
    let following: Promise<void> | undefined;
    try {
      fs.mkdirSync(directory);
      fs.symlinkSync(directory, alias, process.platform === "win32" ? "junction" : "dir");
      const watch = vi.spyOn(fs, "watch");
      let output = "";
      following = followLogFile(path.join(alias, "follow.log"), {
        signal: controller.signal,
        onChunk: (chunk) => {
          output += chunk.toString("utf8");
        },
      });
      assert.equal(watch.mock.calls.length, 1);
      assert.equal(watch.mock.calls[0]?.[0], fs.realpathSync.native(directory));
      fs.writeFileSync(path.join(directory, "follow.log"), "created through alias\n");
      await waitFor(() => output === "created through alias\n");
    } finally {
      controller.abort();
      await following;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("waits for creation, follows append/truncate/rotation, and stops cleanly", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-follow-test-"));
    const file = path.join(root, "logs", "follow.log");
    const controller = new AbortController();
    let output = "";
    const following = followLogFile(file, {
      signal: controller.signal,
      pollMs: 10,
      onChunk: (chunk) => {
        output += chunk.toString("utf8");
      },
    });

    try {
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, "created\n");
      await waitFor(() => output.includes("created\n"));

      const appendStart = output.length;
      fs.appendFileSync(file, "appended\n");
      await waitFor(() => output.slice(appendStart).includes("appended\n"));

      const truncateStart = output.length;
      fs.writeFileSync(file, "truncated\n");
      await waitFor(() => output.slice(truncateStart).includes("truncated\n"));

      const rotationStart = output.length;
      fs.renameSync(file, path.join(root, "follow.log.1"));
      fs.writeFileSync(file, "replacement\n");
      await waitFor(() => output.slice(rotationStart).includes("replacement\n"));

      controller.abort();
      await following;
      const stoppedAt = output.length;
      fs.appendFileSync(file, "after-stop\n");
      await delay(50);
      assert.equal(output.length, stoppedAt);
    } finally {
      controller.abort();
      await following;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    it(`removes signal listeners after ${signal} cancellation`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "sash-logs-signals-test-"));
      const previousHome = process.env.SASH_HOME;
      const before = process.listeners(signal);
      process.env.SASH_HOME = root;
      try {
        const following = runLogs({ follow: true });
        await waitFor(() => process.listenerCount(signal) === before.length + 1);
        // Invoke the registered handler directly instead of emitting a process-wide
        // signal: an emitted signal with no matching listener terminates the test
        // process, which is not a risk worth taking inside a shared test runner.
        const registered = process.listeners(signal).find((listener) => !before.includes(listener));
        assert.ok(registered);
        registered.call(process, signal);
        await following;
        assert.equal(process.listenerCount(signal), before.length);
      } finally {
        if (previousHome === undefined) delete process.env.SASH_HOME;
        else process.env.SASH_HOME = previousHome;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
