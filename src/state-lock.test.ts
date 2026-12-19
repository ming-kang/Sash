import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from "vitest";
import {
  acquireStateLock,
  type StateLockRecord,
  StateMutationQueue,
  withStateLock,
} from "./state-lock.js";

describe("state locks", () => {
  let tmpDir: string;
  let lockFile: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sash-state-lock-test-"));
    lockFile = path.join(tmpDir, "state", "test.lock");
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  function writeLock(record: StateLockRecord): void {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  it("waits asynchronously without blocking the owner release", async () => {
    const owner = await acquireStateLock(lockFile, { purpose: "initial owner" });
    const pending = acquireStateLock(lockFile, {
      purpose: "next owner",
      // The assertion concerns yielding to the owner's setImmediate, not host
      // filesystem latency. Shared Windows runners can take over 500 ms here.
      timeoutMs: 5000,
      pollMs: 10,
    });

    await new Promise<void>((resolve) => {
      setImmediate(() => {
        owner.release();
        resolve();
      });
    });
    const lease = await pending;
    try {
      assert.equal(lease.record.purpose, "next owner");
    } finally {
      lease.release();
    }
  });

  it("keeps independent processes mutually exclusive after a dead owner", async () => {
    writeLock({ pid: 2_147_483_647, token: "dead", purpose: "interrupted owner" });
    const critical = path.join(tmpDir, "critical");
    const count = path.join(tmpDir, "count");
    fs.writeFileSync(count, "0");
    const script = `
      import fs from 'node:fs';
      import { acquireStateLock } from ${JSON.stringify(new URL("./state-lock.ts", import.meta.url).href)};
      for (let i = 0; i < 12; i++) {
        const lease = await acquireStateLock(${JSON.stringify(lockFile)}, {
          purpose: 'contender',
          timeoutMs: 15000,
          pollMs: 2,
          classifyIdentity: () => 'match',
          classifyName: () => 'match',
        });
        const fd = fs.openSync(${JSON.stringify(critical)}, 'wx');
        try {
          const value = Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8'));
          await new Promise(resolve => setTimeout(resolve, 3));
          fs.writeFileSync(${JSON.stringify(count)}, String(value + 1));
        } finally {
          fs.closeSync(fd);
          fs.unlinkSync(${JSON.stringify(critical)});
          lease.release();
        }
      }
    `;
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", script],
          {
            windowsHide: true,
            env: { ...process.env, SASH_HOME: tmpDir },
          },
        ),
      ),
    );
    for (const result of results)
      assert.equal(
        result.status,
        "fulfilled",
        result.status === "rejected" ? String(result.reason) : "",
      );
    assert.equal(fs.readFileSync(count, "utf8"), "48");
  });

  it("reclaims a lock held by a dead owner", async () => {
    const deadOwner: StateLockRecord = {
      pid: 2_147_483_647,
      token: "dead-async-owner-token",
      purpose: "dead async owner",
    };
    writeLock(deadOwner);

    const lease = await acquireStateLock(lockFile, { purpose: "async replacement", timeoutMs: 0 });
    try {
      assert.notEqual(lease.record.token, deadOwner.token);
      assert.equal(lease.record.purpose, "async replacement");
      assert.equal(
        fs.readdirSync(path.dirname(lockFile)).some((name) => name.includes(".stale.")),
        false,
      );
    } finally {
      lease.release();
    }
  });

  it("enforces mutual exclusion and reports the live owner", async () => {
    const first = await acquireStateLock(lockFile, { purpose: "first owner" });
    try {
      await assert.rejects(
        acquireStateLock(lockFile, { purpose: "second owner", timeoutMs: 20, pollMs: 5 }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.ok(err.message.includes(lockFile));
          assert.ok(err.message.includes(`owner PID ${process.pid}`));
          assert.ok(err.message.includes('purpose "first owner"'));
          return true;
        },
      );
    } finally {
      first.release();
    }
  });

  it("reclaims a lock whose recorded pid was recycled by an unrelated process", async () => {
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      writeLock({
        pid: child.pid ?? 0,
        token: "recycled-owner-token",
        purpose: "dead sashd",
        exe: "/nonexistent/sashd-image",
      });
      const lease = await acquireStateLock(lockFile, { purpose: "replacement", timeoutMs: 2000 });
      try {
        assert.equal(lease.record.purpose, "replacement");
      } finally {
        lease.release();
      }
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("drops a stale contender whose pid was recycled by an unrelated process", async () => {
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      const directory = `${lockFile}.contenders`;
      fs.mkdirSync(directory, { recursive: true });
      const name = `${child.pid}.${"a".repeat(48)}`;
      const candidate = path.join(directory, name);
      fs.writeFileSync(candidate, JSON.stringify({ ticket: "1", exe: "/nonexistent/sashd" }));

      const lease = await acquireStateLock(lockFile, { purpose: "replacement", timeoutMs: 2000 });
      try {
        assert.equal(lease.record.purpose, "replacement");
        assert.equal(fs.existsSync(candidate), false);
      } finally {
        lease.release();
      }
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("drops a legacy contender whose pid belongs to a foreign image", async () => {
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      const directory = `${lockFile}.contenders`;
      fs.mkdirSync(directory, { recursive: true });
      const name = `${child.pid}.${"b".repeat(48)}`;
      fs.writeFileSync(path.join(directory, name), "3");

      const lease = await acquireStateLock(lockFile, {
        purpose: "replacement",
        timeoutMs: 2000,
        classifyName: () => "mismatch",
      });
      try {
        assert.equal(lease.record.purpose, "replacement");
      } finally {
        lease.release();
      }
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("keeps a live legacy contender whose image name still matches", async () => {
    const child = execFile(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], () => {});
    try {
      const directory = `${lockFile}.contenders`;
      fs.mkdirSync(directory, { recursive: true });
      const name = `${child.pid}.${"c".repeat(48)}`;
      fs.writeFileSync(path.join(directory, name), "1");

      await assert.rejects(
        acquireStateLock(lockFile, { purpose: "blocked", timeoutMs: 100, pollMs: 20 }),
        /busy/,
      );
    } finally {
      child.kill("SIGKILL");
    }
  });

  function writeCorruptLock(ageMs: number): void {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, "{ not valid JSON");
    const { mtimeMs } = fs.statSync(lockFile);
    const now = vi.spyOn(Date, "now").mockReturnValue(mtimeMs + ageMs);
    onTestFinished(() => now.mockRestore());
  }

  it("reclaims a corrupt record left behind by an interrupted write", async () => {
    writeCorruptLock(250);

    const lease = await acquireStateLock(lockFile, { purpose: "replacement", timeoutMs: 0 });
    try {
      assert.equal(lease.record.purpose, "replacement");
    } finally {
      lease.release();
    }
  });

  it("leaves a record that may still be mid-write alone", async () => {
    writeCorruptLock(249);

    await assert.rejects(acquireStateLock(lockFile, { purpose: "blocked", timeoutMs: 0 }), /busy/);
    assert.equal(fs.readFileSync(lockFile, "utf8"), "{ not valid JSON");
  });

  it("does not delete a replacement lock when releasing a mismatched token", async () => {
    const lease = await acquireStateLock(lockFile, { purpose: "original" });
    const replacement: StateLockRecord = {
      ...lease.record,
      token: "replacement-token",
      purpose: "replacement",
    };
    const replacementText = `${JSON.stringify(replacement)}\n`;
    fs.writeFileSync(lockFile, replacementText);

    lease.release();

    assert.equal(fs.readFileSync(lockFile, "utf8"), replacementText);
  });

  it("releases a lock when withStateLock actions throw", async () => {
    await assert.rejects(
      withStateLock(lockFile, { purpose: "throwing action" }, async () => {
        throw new Error("action failed");
      }),
      /action failed/,
    );

    assert.equal(fs.existsSync(lockFile), false);
    const next = await acquireStateLock(lockFile, { purpose: "next action" });
    next.release();
  });

  it("serializes queued mutations and releases the cross-process lock afterward", async () => {
    const queue = new StateMutationQueue(lockFile);
    const events: string[] = [];
    let enterFirst!: () => void;
    const enteredFirst = new Promise<void>((resolve) => {
      enterFirst = resolve;
    });
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = queue.run("first mutation", async () => {
      events.push("first:start");
      enterFirst();
      await firstGate;
      events.push("first:end");
    });
    const second = queue.run("second mutation", () => {
      events.push("second");
    });

    await enteredFirst;
    assert.deepEqual(events, ["first:start"]);
    releaseFirst?.();
    await Promise.all([first, second]);

    assert.deepEqual(events, ["first:start", "first:end", "second"]);
    assert.equal(fs.existsSync(lockFile), false);
  });
});
