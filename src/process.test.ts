import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import {
  buildSanitizedEnv,
  classifyProcessIdentityAsync,
  clearPidRecord,
  findExecutableOnPath,
  isProcessAlive,
  killProcessGracefully,
  readPidRecord,
  runSanitizedCommand,
  runSanitizedCommandAsync,
  withPrivateAppendLogFds,
  writePidRecord,
} from "./process.js";

describe("process utilities", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sash-process-test-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  describe("isProcessAlive", () => {
    it("checks executable identity asynchronously and rejects an unrelated path", async () => {
      let advanced = false;
      const identity = classifyProcessIdentityAsync(process.pid, process.execPath);
      await new Promise<void>((resolve) =>
        setImmediate(() => {
          advanced = true;
          resolve();
        }),
      );
      assert.equal(await identity, "match");
      assert.equal(advanced, true);
      assert.equal(
        await classifyProcessIdentityAsync(process.pid, path.join(tmpDir, "other.exe")),
        "mismatch",
      );
      assert.equal(await classifyProcessIdentityAsync(-1, process.execPath), "mismatch");
    });

    it.skipIf(process.platform !== "linux")(
      "falls back to argv[0] when a capability-granted Core hides its exe link",
      async () => {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          stdio: "ignore",
        });
        try {
          const pid = child.pid as number;
          const readlink = fs.promises.readlink.bind(fs.promises);
          vi.spyOn(fs.promises, "readlink").mockImplementation((async (file: fs.PathLike) => {
            if (String(file) === `/proc/${pid}/exe`)
              throw Object.assign(new Error("permission denied"), { code: "EACCES" });
            return readlink(file);
          }) as typeof fs.promises.readlink);
          assert.equal(await classifyProcessIdentityAsync(pid, process.execPath), "match");
          assert.equal(await classifyProcessIdentityAsync(pid, "/usr/bin/other"), "mismatch");
        } finally {
          child.kill();
        }
      },
    );

    it("reports true for the current process", () => {
      assert.equal(isProcessAlive(process.pid), true);
    });

    it("reports false for non-positive or invalid pids", () => {
      assert.equal(isProcessAlive(0), false);
      assert.equal(isProcessAlive(-1), false);
      assert.equal(isProcessAlive(Number.NaN), false);
    });
  });

  describe("killProcessGracefully", () => {
    it("refuses to signal a process whose identity is not verified", async () => {
      const stopped = await killProcessGracefully(process.pid, {
        timeoutMs: 100,
        verify: () => "mismatch",
      });

      assert.equal(stopped, false);
      assert.equal(isProcessAlive(process.pid), true);
    });

    it("revalidates identity before escalating to a force signal", async () => {
      let identityChecks = 0;
      const signals: boolean[] = [];
      const stopped = await killProcessGracefully(1234, {
        timeoutMs: 2,
        graceful: true,
        verify: () => (++identityChecks === 1 ? "match" : "mismatch"),
        isAliveFn: () => true,
        signalFn: async (_pid, force) => {
          signals.push(force);
          return true;
        },
        sleepFn: async () => undefined,
      });

      assert.equal(stopped, false);
      assert.ok(identityChecks >= 2);
      assert.deepEqual(signals, [false]);
    });

    it("forces termination after a single identity check when graceful exit is off", async () => {
      let identityChecks = 0;
      const signals: boolean[] = [];
      let alive = true;
      const stopped = await killProcessGracefully(1234, {
        graceful: false,
        verify: () => {
          identityChecks++;
          return "match";
        },
        isAliveFn: () => alive,
        signalFn: async (_pid, force) => {
          signals.push(force);
          alive = false;
          return true;
        },
        sleepFn: async () => undefined,
      });

      assert.equal(stopped, true);
      assert.equal(identityChecks, 1);
      assert.deepEqual(signals, [true]);
    });
  });

  describe("buildSanitizedEnv", () => {
    it("strips sensitive tokens and npm auth configuration", () => {
      const source: NodeJS.ProcessEnv = {
        PATH: "/usr/bin",
        GITHUB_TOKEN: "ghp_secret",
        GH_TOKEN: "ghp_secret2",
        npm_config__auth: "secret3",
        NPM_CONFIG_AUTHTOKEN: "secret4",
        npm_config_userconfig: "/tmp/credentialed-npmrc",
        NPM_CONFIG_PASSWORD: "secret5",
        SAFE_VAR: "keep",
      };
      const sanitized = buildSanitizedEnv(source);
      assert.equal(sanitized.PATH, "/usr/bin");
      assert.equal(sanitized.SAFE_VAR, "keep");
      assert.equal(sanitized.GITHUB_TOKEN, undefined);
      assert.equal(sanitized.GH_TOKEN, undefined);
      assert.equal(sanitized.npm_config__auth, undefined);
      assert.equal(sanitized.NPM_CONFIG_AUTHTOKEN, undefined);
      assert.equal(sanitized.npm_config_userconfig, undefined);
      assert.equal(sanitized.NPM_CONFIG_PASSWORD, undefined);
    });

    it("executes helper children with the sanitized environment", () => {
      const output = runSanitizedCommand(
        process.execPath,
        [
          "-e",
          "process.stdout.write(JSON.stringify({ github: process.env.GITHUB_TOKEN, npm: process.env.NPM_TOKEN, userconfig: process.env.npm_config_userconfig, safe: process.env.SAFE_VAR }))",
        ],
        {
          sourceEnv: {
            ...process.env,
            GITHUB_TOKEN: "github-secret",
            NPM_TOKEN: "npm-secret",
            npm_config_userconfig: "/tmp/private-npmrc",
            SAFE_VAR: "visible",
          },
        },
      );

      assert.deepEqual(JSON.parse(output), { safe: "visible" });
    });

    it("executes async helper children with the same sanitized environment", async () => {
      const output = await runSanitizedCommandAsync(
        process.execPath,
        [
          "-e",
          "process.stdout.write(JSON.stringify({ github: process.env.GITHUB_TOKEN, npm: process.env.NPM_TOKEN, userconfig: process.env.npm_config_userconfig, safe: process.env.SAFE_VAR }))",
        ],
        {
          sourceEnv: {
            ...process.env,
            GITHUB_TOKEN: "github-secret",
            NPM_TOKEN: "npm-secret",
            npm_config_userconfig: "/tmp/private-npmrc",
            SAFE_VAR: "visible",
          },
        },
      );

      assert.deepEqual(JSON.parse(output), { safe: "visible" });
      assert.equal(
        await runSanitizedCommandAsync(
          process.execPath,
          ["-e", "process.stdout.write('discarded')"],
          { stdio: "ignore" },
        ),
        "",
      );
    });

    it("does not block the event loop while an async helper is running", async () => {
      let eventLoopAdvanced = false;
      const pending = runSanitizedCommandAsync(process.execPath, [
        "-e",
        "setTimeout(() => process.stdout.write('done'), 50)",
      ]);
      await new Promise<void>((resolve) => {
        setImmediate(() => {
          eventLoopAdvanced = true;
          resolve();
        });
      });

      assert.equal(eventLoopAdvanced, true);
      assert.equal(await pending, "done");
    });

    it("rejects non-zero exits, timeouts, and maxBuffer overflow", async () => {
      await assert.rejects(() =>
        runSanitizedCommandAsync(process.execPath, ["-e", "process.exit(7)"]),
      );
      await assert.rejects(() =>
        runSanitizedCommandAsync(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], {
          timeoutMs: 20,
        }),
      );
      await assert.rejects(() =>
        runSanitizedCommandAsync(
          process.execPath,
          ["-e", "process.stdout.write('x'.repeat(1024))"],
          {
            maxBuffer: 16,
          },
        ),
      );
    });

    it("resolves helpers only from absolute PATH entries", () => {
      const executableName = process.platform === "win32" ? "sash-helper.exe" : "sash-helper";
      const executable = path.join(tmpDir, executableName);
      fs.writeFileSync(executable, "helper");
      fs.chmodSync(executable, 0o755);

      assert.equal(
        findExecutableOnPath(executableName, {
          PATH: `relative${path.delimiter}${tmpDir}`,
        }),
        executable,
      );
      assert.equal(findExecutableOnPath("missing-helper", { PATH: tmpDir }), undefined);
    });

    it("notices executable installation and removal with an unchanged PATH", () => {
      const name = process.platform === "win32" ? "sash-new-tool.exe" : "sash-new-tool";
      const executable = path.join(tmpDir, name);
      const env = { PATH: tmpDir };

      assert.equal(findExecutableOnPath(name, env), undefined);
      fs.writeFileSync(executable, "helper");
      fs.chmodSync(executable, 0o755);
      assert.equal(findExecutableOnPath(name, env), executable);

      fs.rmSync(executable);
      assert.equal(findExecutableOnPath(name, env), undefined);
      fs.writeFileSync(executable, "replacement");
      fs.chmodSync(executable, 0o755);
      assert.equal(findExecutableOnPath(name, env), executable);
    });
  });

  describe("PID records", () => {
    it("writes and reads PID records accurately", () => {
      const pidFile = path.join(tmpDir, "test.pid");
      assert.equal(readPidRecord(pidFile), undefined);

      writePidRecord(pidFile, {
        pid: 12345,
        exe: "/bin/test",
        startedAt: "2026-08-31T00:00:00.000Z",
      });

      const read = readPidRecord(pidFile);
      assert.ok(read);
      assert.equal(read.pid, 12345);
      assert.equal(read.exe, "/bin/test");

      clearPidRecord(pidFile);
      assert.equal(readPidRecord(pidFile), undefined);
    });

    it("ignores malformed PID files without throwing", () => {
      const pidFile = path.join(tmpDir, "corrupt.pid");
      fs.writeFileSync(pidFile, "not json");
      assert.equal(readPidRecord(pidFile), undefined);
    });
  });

  describe("private append log descriptors", () => {
    it("appends without truncating and restricts POSIX permissions", () => {
      const stdout = path.join(tmpDir, "stdout.log");
      const stderr = path.join(tmpDir, "stderr.log");
      fs.writeFileSync(stdout, "old stdout\n");
      fs.writeFileSync(stderr, "old stderr\n");
      if (process.platform !== "win32") {
        fs.chmodSync(stdout, 0o666);
        fs.chmodSync(stderr, 0o666);
      }

      const descriptors = withPrivateAppendLogFds(stdout, stderr, ({ stdoutFd, stderrFd }) => {
        fs.writeSync(stdoutFd, "new stdout\n");
        fs.writeSync(stderrFd, "new stderr\n");
        return [stdoutFd, stderrFd] as const;
      });

      assert.equal(fs.readFileSync(stdout, "utf8"), "old stdout\nnew stdout\n");
      assert.equal(fs.readFileSync(stderr, "utf8"), "old stderr\nnew stderr\n");
      for (const fd of descriptors) {
        assert.throws(
          () => fs.fstatSync(fd),
          (err: unknown) => (err as NodeJS.ErrnoException).code === "EBADF",
        );
      }
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(stdout).mode & 0o777, 0o600);
        assert.equal(fs.statSync(stderr).mode & 0o777, 0o600);
      }
    });

    it("rejects directories and symlinks as log paths", () => {
      const directory = path.join(tmpDir, "directory.log");
      const stderr = path.join(tmpDir, "stderr.log");
      fs.mkdirSync(directory);
      assert.throws(
        () => withPrivateAppendLogFds(directory, stderr, () => undefined),
        /non-regular log file/,
      );

      const target = path.join(tmpDir, "target.log");
      const link = path.join(tmpDir, "linked.log");
      fs.writeFileSync(target, "do not append here");
      try {
        fs.symlinkSync(target, link, "file");
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EPERM" || code === "EACCES") return;
        throw err;
      }
      assert.throws(
        () => withPrivateAppendLogFds(link, stderr, () => undefined),
        /non-regular log file/,
      );
      assert.equal(fs.readFileSync(target, "utf8"), "do not append here");
    });

    it("closes stdout when opening stderr fails", () => {
      const stdout = path.join(tmpDir, "stdout.log");
      const stderr = path.join(tmpDir, "stderr.log");
      fs.writeFileSync(stdout, "");
      fs.writeFileSync(stderr, "");
      const originalOpenSync = fs.openSync as unknown as (...args: unknown[]) => number;
      let calls = 0;
      let stdoutFd: number | undefined;
      vi.spyOn(fs, "openSync").mockImplementation((...args: unknown[]): number => {
        calls++;
        if (calls === 1) {
          stdoutFd = originalOpenSync(...args);
          return stdoutFd;
        }
        throw Object.assign(new Error("synthetic stderr open failure"), { code: "EACCES" });
      });

      assert.throws(
        () => withPrivateAppendLogFds(stdout, stderr, () => undefined),
        /synthetic stderr open failure/,
      );
      assert.equal(calls, 2);
      assert.notEqual(stdoutFd, undefined);
      assert.throws(
        () => fs.fstatSync(stdoutFd as number),
        (err: unknown) => (err as NodeJS.ErrnoException).code === "EBADF",
      );
    });

    it("closes both descriptors without masking a callback failure", () => {
      const stdout = path.join(tmpDir, "stdout.log");
      const stderr = path.join(tmpDir, "stderr.log");
      const originalCloseSync = fs.closeSync;
      const closed: number[] = [];
      let descriptors: readonly [number, number] | undefined;
      let first = true;
      vi.spyOn(fs, "closeSync").mockImplementation((fd: number): void => {
        closed.push(fd);
        originalCloseSync(fd);
        if (first) {
          first = false;
          throw new Error("synthetic first close failure");
        }
      });

      assert.throws(
        () =>
          withPrivateAppendLogFds(stdout, stderr, ({ stdoutFd, stderrFd }) => {
            descriptors = [stdoutFd, stderrFd];
            throw new Error("callback failed");
          }),
        /callback failed/,
      );
      assert.ok(descriptors);
      assert.deepEqual(closed, [...descriptors]);
      for (const fd of descriptors) {
        assert.throws(
          () => fs.fstatSync(fd),
          (err: unknown) => (err as NodeJS.ErrnoException).code === "EBADF",
        );
      }
    });
  });
});
