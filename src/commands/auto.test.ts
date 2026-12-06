import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it, vi } from "vitest";
import { runSanitizedCommandAsync } from "../process.js";
import { testAutostartContext } from "../testing/autostart-context.js";
import { type AutoController, runAuto } from "./auto.js";

describe("sash auto", () => {
  it("reports Sash startup before a failing write and keeps JSON output structured", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) =>
      logs.push(args.map(String).join(" ")),
    );
    const controller: AutoController = {
      inspect: async () => ({ state: "off", canEnable: true, reason: null }),
      set: async (_enabled, onStarted) => {
        onStarted?.();
        throw new Error("registration failed");
      },
    };
    await assert.rejects(runAuto("on", controller), /registration failed/);
    assert.ok(logs.some((line) => /Starting Sash to change the login startup entry/.test(line)));
    let output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    });
    logs.length = 0;
    await runAuto("status", controller, { json: true });
    assert.deepEqual(JSON.parse(output), { state: "off", canEnable: true, reason: null });
    assert.deepEqual(logs, []);
  });
  it("reports an unknown observation as JSON with exit code 2", async () => {
    const previousExitCode = process.exitCode;
    let output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    });
    try {
      await runAuto(
        "status",
        {
          inspect: async () => ({ state: "unknown", canEnable: false, reason: "no platform" }),
          set: async () => ({ state: "unknown", canEnable: false, reason: "no platform" }),
        },
        { json: true },
      );
      assert.equal(process.exitCode, 2);
      assert.deepEqual(JSON.parse(output), {
        state: "unknown",
        canEnable: false,
        reason: "no platform",
      });
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("does not inspect state before explicit off and keeps status read-only", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const writes: boolean[] = [];
    const controller = {
      inspect: async () => ({ state: "off" as const, canEnable: true, reason: null }),
      set: async (enabled: boolean) => {
        writes.push(enabled);
        return { state: "off" as const, canEnable: true, reason: null };
      },
    };
    const inspect = vi.spyOn(controller, "inspect");
    await runAuto("off", controller);
    assert.equal(inspect.mock.calls.length, 0);
    await runAuto("status", controller);
    assert.equal(inspect.mock.calls.length, 1);
    await runAuto(undefined, controller);
    assert.deepEqual(writes, [false]);
    assert.equal(inspect.mock.calls.length, 2);
  });

  it("renders command help without creating any autostart registration", async (t) => {
    const { ctx } = testAutostartContext(t, process.platform);
    const output = await runSanitizedCommandAsync(
      process.execPath,
      ["--import", "tsx", path.resolve("src/cli.ts"), "auto", "--help"],
      { timeoutMs: 15_000, sourceEnv: { ...process.env, SASH_HOME: ctx.dataDir } },
    );
    assert.match(output, /Usage: sash auto/);
    assert.match(output, /on.*off.*status/s);
    assert.equal(fs.existsSync(ctx.controlDir), false);
  });
});
