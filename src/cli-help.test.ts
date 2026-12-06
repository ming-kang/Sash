import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, onTestFinished } from "vitest";
import { runSanitizedCommandAsync } from "./process.js";

it("documents every command without starting Sash or initializing application state", async () => {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "sash-help-copy-"));
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const commands = [
    [],
    ...[
      "start",
      "stop",
      "restart",
      "auto",
      "status",
      "doctor",
      "profile",
      "proxy",
      "tun",
      "mode",
      "logs",
      "update",
      "upgrade",
      "web",
      "version",
    ].map((command) => [command]),
    ...["list", "use", "add", "update", "rename", "remove"].map((command) => ["profile", command]),
  ];
  const outputs = new Map<string, string>();
  for (const command of commands) {
    const output = await runSanitizedCommandAsync(
      process.execPath,
      ["--import", "tsx", path.resolve("src/cli.ts"), ...command, "--help"],
      {
        timeoutMs: 15_000,
        sourceEnv: {
          ...process.env,
          SASH_HOME: path.join(root, "data"),
          LOCALAPPDATA: path.join(root, "local"),
        },
      },
    );
    outputs.set(command.join(" "), output);
    assert.match(output, /Usage: sash/);
    assert.ok(!output.includes("[sash]"));
  }
  assert.match(outputs.get("status") ?? "", /--verbose/);
  for (const command of [
    "auto",
    "status",
    "doctor",
    "profile list",
    "profile use",
    "profile add",
    "profile update",
    "profile rename",
    "profile remove",
    "proxy",
    "tun",
    "mode",
    "logs",
    "update",
    "upgrade",
    "web",
  ]) {
    assert.match(outputs.get(command) ?? "", /--json/, command);
  }
  assert.match(outputs.get("restart") ?? "", /Reload Core when possible/);
  assert.match(outputs.get("restart") ?? "", /TUN Mode/);
  assert.match(outputs.get("profile") ?? "", /Changes to the selected profile are applied/);
  assert.match(outputs.get("profile") ?? "", /restart-requiring settings/);
  assert.match(outputs.get("web") ?? "", /without opening a browser/);
  assert.match(outputs.get("tun") ?? "", /Helper action/);
  assert.ok(!(outputs.get("tun") ?? "").includes("guard"));
  assert.ok(!(outputs.get("") ?? "").includes("guard"));
  assert.match(outputs.get("") ?? "", /-v, --version/);
  assert.ok(!(outputs.get("") ?? "").includes("SASH_DEBUG"));
  assert.deepEqual(fs.readdirSync(root), []);
});
