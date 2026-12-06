import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const temporaryParent = fs.realpathSync(os.tmpdir());
const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(temporaryParent, "sash-package-smoke-")));
const npmConfig = path.join(tempRoot, "npmrc");
const npmGlobalConfig = path.join(tempRoot, "global-npmrc");
fs.writeFileSync(npmConfig, "", { mode: 0o600 });
fs.writeFileSync(npmGlobalConfig, "", { mode: 0o600 });

function sanitizedEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  const fixedKeys = new Set([
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_PAT",
    "GITHUB_ACCESS_TOKEN",
    "GH_PAT",
    "NPM_TOKEN",
    "NPM_AUTH_TOKEN",
    "NODE_AUTH_TOKEN",
    "NPM_ID_TOKEN",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
    "ACTIONS_ID_TOKEN_REQUEST_URL",
  ]);
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (
      fixedKeys.has(key.toUpperCase()) ||
      (lower.startsWith("npm_config_") &&
        (lower.includes("authtoken") ||
          lower.includes("auth_token") ||
          lower.endsWith("_auth") ||
          lower.includes("password") ||
          lower.includes("username") ||
          lower === "npm_config_userconfig" ||
          lower === "npm_config_globalconfig"))
    ) {
      delete env[key];
    }
  }
  const noProxy = [env.NO_PROXY, env.no_proxy, "127.0.0.1", "localhost", "::1"]
    .filter(Boolean)
    .join(",");
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;
  return env;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    env: sanitizedEnv(options.env),
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout;
}

function runNpm(args, options = {}) {
  const isolatedArgs = [
    "--userconfig",
    npmConfig,
    "--globalconfig",
    npmGlobalConfig,
    "--cache",
    path.join(tempRoot, "npm-cache"),
    "--registry=https://registry.npmjs.org",
    ...args,
  ];
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    return run(process.execPath, [npmExecPath, ...isolatedArgs], options);
  }
  const bundledCli = path.join(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  if (fs.existsSync(bundledCli)) {
    return run(process.execPath, [bundledCli, ...isolatedArgs], options);
  }
  return run(process.platform === "win32" ? "npm.cmd" : "npm", isolatedArgs, options);
}

function assertNonEmptyFile(file) {
  const stat = fs.statSync(file);
  assert.equal(stat.isFile(), true, `${file} is not a regular file`);
  assert.ok(stat.size > 0, `${file} is empty`);
}

function assertPackedFiles(files) {
  const byPath = new Map(files.map((entry) => [entry.path.replaceAll("\\", "/"), entry]));
  const required = [
    "package.json",
    "LICENSE",
    "README.md",
    "CHANGELOG.md",
    "docs/usage.md",
    "docs/autostart.md",
    "docs/backend.md",
    "docs/frontend.md",
    "docs/completions/sash.ps1",
    "docs/remix-icon-license.txt",
    "dist/cli.js",
    "dist/daemon-entry.js",
    "dist/autostart-entry.js",
    "dist/webui.js",
    "dist/profile-worker.js",
    "dist/sash-installation.js",
    "dist/ui/index.html",
    "dist/ui/.vite/manifest.json",
  ];
  for (const file of required) {
    const entry = byPath.get(file);
    assert.ok(entry, `tarball is missing ${file}`);
    assert.ok(entry.size > 0, `tarball contains empty ${file}`);
  }

  const uiAssets = [...byPath.values()].filter((entry) =>
    /^dist\/ui\/assets\/.*\.(?:css|js)$/.test(entry.path),
  );
  assert.ok(uiAssets.some((entry) => entry.path.endsWith(".js") && entry.size > 0));
  assert.ok(uiAssets.some((entry) => entry.path.endsWith(".css") && entry.size > 0));

  for (const file of [
    "dist/ui/licenses/index.txt",
    "dist/ui/licenses/vue.LICENSE.txt",
    "dist/ui/licenses/LXGWWenKaiLite-OFL-1.1.txt",
  ]) {
    const entry = byPath.get(file);
    assert.ok(entry && entry.size > 0, `tarball is missing ${file}`);
  }

  const manifestEntry = byPath.get("dist/bootstrap-manifest.json");
  if (process.env.SASH_PACKAGE_SMOKE_REQUIRE_BOOTSTRAP === "1") {
    assert.ok(
      manifestEntry,
      "tarball is missing dist/bootstrap-manifest.json (built by scripts/build-bootstrap-manifest.mjs)",
    );
  }
  if (manifestEntry) {
    assert.ok(manifestEntry.size > 0, "tarball contains empty dist/bootstrap-manifest.json");
  }

  const digestsEntry = byPath.get("dist/tun-helper-digests.json");
  if (process.env.SASH_PACKAGE_SMOKE_REQUIRE_BOOTSTRAP === "1") {
    assert.ok(
      digestsEntry,
      "tarball is missing dist/tun-helper-digests.json (built by scripts/build-helper-digests.mjs)",
    );
  }
  if (digestsEntry) {
    assert.ok(digestsEntry.size > 0, "tarball contains empty dist/tun-helper-digests.json");
  }

  const allowedTopLevel = new Set([
    "package.json",
    "LICENSE",
    "README.md",
    "CHANGELOG.md",
    "dist",
    "docs",
  ]);
  for (const file of byPath.keys()) {
    const first = file.split("/")[0];
    assert.ok(allowedTopLevel.has(first), `unexpected top-level tarball path: ${file}`);
    assert.doesNotMatch(file, /(^|\/)(?:node_modules|src|web|scripts|test|tests)(\/|$)/i);
    assert.doesNotMatch(file, /(?:^|\.)test\.[cm]?[jt]sx?$/i);
    assert.doesNotMatch(file, /(^|\/)(?:profiles|state|logs|bin)(\/|$)/i);
    assert.doesNotMatch(file, /(^|\/)(?:sash\.json|config\.ya?ml|\.npmrc|\.env(?:\..*)?)$/i);
    assert.doesNotMatch(file, /\.(?:exe|dll|dylib|so|zip|gz|tgz|tar|bak|pid|lock)$/i);
    // The npm package carries no executables: Core is downloaded at runtime
    // and the Windows TUN helper comes from the GitHub Release.
    assert.doesNotMatch(file, /(^|\/)(?:mihomo|sash-helper|sash-tun-[\w.-]+)$/i);
  }
}

const installSpec = process.argv[2];

try {
  const packDir = path.join(tempRoot, "pack");
  const installDir = path.join(tempRoot, "install");
  const homeDir = path.join(tempRoot, "home");
  fs.mkdirSync(packDir, { recursive: true });

  let spec = installSpec;
  let expectedVersion = packageJson.version;
  let packedFiles;
  if (spec) {
    const packOutput = Object.values(
      JSON.parse(runNpm(["pack", spec, "--dry-run", "--json", "--pack-destination", packDir])),
    );
    assert.equal(packOutput.length, 1, "npm pack produced an unexpected result count");
    expectedVersion = packOutput[0].version ?? expectedVersion;
    packedFiles = packOutput[0].files;
  } else {
    const packOutput = Object.values(
      JSON.parse(runNpm(["pack", "--json", "--pack-destination", packDir])),
    );
    assert.equal(packOutput.length, 1, "npm pack produced an unexpected result count");
    const packed = packOutput[0];
    spec = path.join(packDir, packed.filename);
    assertNonEmptyFile(spec);
    packedFiles = packed.files;
  }
  assertPackedFiles(packedFiles);

  runNpm([
    "install",
    "--global",
    "--prefix",
    installDir,
    "--install-strategy=nested",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    spec,
  ]);
  const installedRoot = path.join(
    installDir,
    ...(process.platform === "win32" ? [] : ["lib"]),
    "node_modules",
    "@astralyn",
    "sash",
  );
  assert.equal(fs.statSync(installedRoot).isDirectory(), true);
  assertNonEmptyFile(path.join(installedRoot, "dist", "ui", "index.html"));
  const worker = new Worker(path.join(installedRoot, "dist", "profile-worker.js"), {
    execArgv: [],
    env: sanitizedEnv({ SASH_HOME: homeDir }),
  });
  try {
    const parsed = new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) =>
        reject(new Error(`Profile worker exited before responding (${code})`)),
      );
    });
    worker.postMessage({ id: 1, kind: "inspect", text: "rules: ['MATCH,DIRECT']\n" });
    assert.deepEqual(await parsed, { id: 1, value: { proxyCount: 0 } });
  } finally {
    await worker.terminate();
  }
  const installedManifest = path.join(installedRoot, "dist", "bootstrap-manifest.json");
  if (fs.existsSync(installedManifest)) {
    const manifest = JSON.parse(fs.readFileSync(installedManifest, "utf8"));
    assert.equal(typeof manifest.core?.tag, "string", "manifest is missing the Core tag");
    assert.equal(typeof manifest.geodata?.tag, "string", "manifest is missing the geodata tag");
    assert.ok(manifest.core.assets.length > 0, "manifest pins no Core assets");
    assert.ok(manifest.geodata.assets.length > 0, "manifest pins no geodata files");
    for (const asset of [...manifest.core.assets, ...manifest.geodata.assets]) {
      assert.match(asset.sha256, /^[0-9a-f]{64}$/, `manifest asset ${asset.name} has no digest`);
      assert.ok(Number.isSafeInteger(asset.size) && asset.size > 0);
    }
  }
  const installedDigests = path.join(installedRoot, "dist", "tun-helper-digests.json");
  if (fs.existsSync(installedDigests)) {
    const digests = JSON.parse(fs.readFileSync(installedDigests, "utf8"));
    assert.equal(
      digests.version,
      expectedVersion,
      "helper digests do not match the package version",
    );
    assert.ok(Array.isArray(digests.assets), "helper digests carry no asset list");
    for (const arch of ["x64", "arm64"]) {
      const name = `sash-tun-helper-win32-${arch}.exe`;
      const asset = digests.assets.find((entry) => entry.name === name);
      assert.ok(asset, `helper digests carry no ${name}`);
      assert.match(asset.sha256, /^[0-9a-f]{64}$/, `helper digest for ${name} is malformed`);
      assert.ok(Number.isSafeInteger(asset.size) && asset.size > 0);
    }
  }
  const { inspectInstallation } = await import(
    pathToFileURL(path.join(installedRoot, "dist", "sash-installation.js")).href
  );
  assert.equal(inspectInstallation().kind, "npm-global");
  const licensesIndex = fs.readFileSync(
    path.join(installedRoot, "dist", "ui", "licenses", "index.txt"),
    "utf8",
  );
  assert.match(licensesIndex, /vue .+\(MIT\)/);
  assert.match(licensesIndex, /sortablejs .+\(MIT\)/);
  assert.match(licensesIndex, /@remixicon\/vue .+\(Remix Icon License 1\.0\)/);
  const uiAssetDir = path.join(installedRoot, "dist", "ui", "assets");
  assert.ok(
    fs
      .readdirSync(uiAssetDir)
      .filter((file) => file.endsWith(".js"))
      .some((file) => fs.readFileSync(path.join(uiAssetDir, file), "utf8").includes("@license")),
    "dashboard assets are missing preserved legal comments",
  );

  const previousHome = process.env.SASH_HOME;
  process.env.SASH_HOME = homeDir;
  try {
    const installedWebui = await import(
      `${pathToFileURL(path.join(installedRoot, "dist", "webui.js")).href}?smoke=${Date.now()}`
    );
    assert.equal(
      path.resolve(installedWebui.resolveUiDir()),
      path.resolve(installedRoot, "dist", "ui"),
    );
  } finally {
    if (previousHome === undefined) delete process.env.SASH_HOME;
    else process.env.SASH_HOME = previousHome;
  }

  const cliEnv = {
    SASH_HOME: homeDir,
    LOCALAPPDATA: path.join(tempRoot, "local"),
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
  };
  const runCli = (args, extension = ".ps1") =>
    process.platform === "win32"
      ? run(
          "pwsh",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference = 'Stop'; $sashSmokeArgs = @(ConvertFrom-Json -InputObject $env:SASH_PACKAGE_SMOKE_ARGS); & $env:SASH_PACKAGE_SMOKE_SHIM @sashSmokeArgs; exit $LASTEXITCODE",
          ],
          {
            env: {
              ...cliEnv,
              SASH_PACKAGE_SMOKE_SHIM: path.join(installDir, `sash${extension}`),
              SASH_PACKAGE_SMOKE_ARGS: JSON.stringify(args),
            },
          },
        )
      : run(path.join(installDir, "bin", "sash"), args, { env: cliEnv });
  const version = runCli(["--version"]).trim();
  assert.equal(version, expectedVersion);
  if (process.platform === "win32")
    assert.equal(runCli(["--version"], ".cmd").trim(), expectedVersion);
  const help = runCli(["--help"]);
  assert.match(help, /Usage:\s+sash/);
  for (const command of ["start", "stop", "restart", "doctor", "status", "profile", "upgrade"]) {
    assert.match(help, new RegExp(`^\\s+${command}\\b`, "m"), `help is missing ${command}`);
  }
  const profiles = JSON.parse(runCli(["profile", "list", "--json"]));
  assert.deepEqual(profiles, { activeId: null, profiles: [] });
  assert.equal(
    fs.existsSync(homeDir),
    false,
    "Read-only commands must not initialize application data",
  );
  const upgradeHelp = runCli(["upgrade", "--help"]);
  assert.match(upgradeHelp, /Usage:\s+sash upgrade/);
  for (const option of ["--check", "--no-restart", "--json"]) {
    assert.ok(upgradeHelp.includes(option), `upgrade help is missing ${option}`);
  }

  console.log(
    `[package-smoke] installed and verified ${installSpec ?? "the freshly packed tarball"} as ${packageJson.name}@${expectedVersion} (${packedFiles.length} files)`,
  );
} finally {
  assert.equal(path.dirname(fs.realpathSync(tempRoot)), temporaryParent);
  await fs.promises.rm(tempRoot, { recursive: true, force: true });
}
