import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { errnoCode } from "./error-utils.js";
import { atomicWriteFileSync } from "./fs-atomic.js";

export interface PidRecord {
  pid: number;
  exe: string;
  startedAt: string;
}

export type ProcessIdentity = "match" | "mismatch" | "unknown";
export type ProcessIdentityVerifier = (
  pid: number,
  expectedExe: string,
) => ProcessIdentity | Promise<ProcessIdentity>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM") return true;
    return false;
  }
}

function normalizePath(filePath: string): string {
  const cleaned = filePath.replace(/\s+\(deleted\)$/i, "").trim();
  try {
    return fs.realpathSync.native(cleaned);
  } catch {
    return path.resolve(cleaned);
  }
}

function exePathsMatch(observedPath: string, expectedPath: string): boolean {
  try {
    const a = normalizePath(observedPath);
    const b = normalizePath(expectedPath);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

function basenameLower(filePath: string): string {
  return path.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
}

function stripExeSuffix(name: string): string {
  return name.toLowerCase().replace(/\.exe$/, "");
}

function imageMatchesExpectedExe(imageOrComm: string, expectedExe: string): boolean {
  const expected = stripExeSuffix(basenameLower(expectedExe));
  if (!expected) return false;
  const observed = stripExeSuffix(basenameLower(imageOrComm.trim()));
  if (!observed) return false;
  if (observed === expected) return true;
  // Linux /proc/pid/comm is truncated to 15 characters
  if (observed.length === 15 && expected.startsWith(observed) && expected.length > 15) {
    return true;
  }
  return false;
}

function classifyDarwinComm(commOutput: string, expectedExe: string): ProcessIdentity {
  const out = commOutput.trim();
  if (!out) return "mismatch";
  if (path.isAbsolute(out)) {
    if (exePathsMatch(out, expectedExe)) return "match";
    if (expectedExe.startsWith(out) && out.length < expectedExe.length) return "unknown";
    return "mismatch";
  }
  return imageMatchesExpectedExe(out, expectedExe) ? "unknown" : "mismatch";
}

type ObservedPathMatcher = (observedPath: string, expectedExe: string) => boolean;

type CommClassifier = (commOutput: string, expectedExe: string) => ProcessIdentity;

async function classifyProcessAsync(
  pid: number,
  expectedExe: string,
  matchObservedPath: ObservedPathMatcher,
  classifyComm: CommClassifier,
): Promise<ProcessIdentity> {
  if (!isProcessAlive(pid)) return "mismatch";
  if (!expectedExe) return "unknown";
  if (pid === process.pid)
    return matchObservedPath(process.execPath, expectedExe) ? "match" : "mismatch";
  try {
    if (process.platform === "linux")
      return await classifyLinuxProcess(pid, expectedExe, matchObservedPath);
    if (process.platform === "darwin")
      return classifyComm(
        await runSanitizedCommandAsync("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], {
          timeoutMs: 3000,
        }),
        expectedExe,
      );
    if (process.platform === "win32") {
      const observed = await windowsProcessImageAsync(pid);
      return observed
        ? matchObservedPath(observed, expectedExe)
          ? "match"
          : "mismatch"
        : "unknown";
    }
  } catch {
    return isProcessAlive(pid) ? "unknown" : "mismatch";
  }
  return "unknown";
}

export async function classifyProcessIdentityAsync(
  pid: number,
  expectedExe: string,
): Promise<ProcessIdentity> {
  return classifyProcessAsync(pid, expectedExe, exePathsMatch, classifyDarwinComm);
}

/**
 * Loose identity check for records written before the owning exe was stored:
 * matches when the process image's basename equals the expected exe's basename
 * ("node" vs "chrome"), so an upgrade-era record is not cleared just because
 * the CLI now runs under a different node install.
 */
export async function classifyProcessNameAsync(
  pid: number,
  expectedExe: string,
): Promise<ProcessIdentity> {
  return classifyProcessAsync(pid, expectedExe, imageMatchesExpectedExe, (commOutput, expected) =>
    imageMatchesExpectedExe(commOutput, expected) ? "match" : "mismatch",
  );
}

/**
 * A Core granted file capabilities for TUN is not dumpable, so its
 * /proc/<pid>/exe link is unreadable even to the user who started it. Its
 * cmdline stays world-readable; argv[0] is the path Sash spawned.
 */
async function classifyLinuxProcess(
  pid: number,
  expectedExe: string,
  matchObservedPath: ObservedPathMatcher,
): Promise<ProcessIdentity> {
  let observed: string;
  try {
    observed = await fs.promises.readlink(`/proc/${pid}/exe`);
  } catch (error) {
    if (errnoCode(error) !== "EACCES" && errnoCode(error) !== "EPERM") throw error;
    const argv0 = (await fs.promises.readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0")[0];
    if (!argv0) return "unknown";
    observed = argv0;
  }
  return matchObservedPath(observed, expectedExe) ? "match" : "mismatch";
}

// Launching PowerShell takes ~10s on a saturated machine. A timeout makes the
// identity "unknown", which callers must treat as a live foreign process.
const WINDOWS_IMAGE_LOOKUP_TIMEOUT_MS = 20_000;

async function windowsProcessImageAsync(pid: number): Promise<string> {
  const shell = windowsSystemExecutable(path.join("WindowsPowerShell", "v1.0", "powershell.exe"));
  const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $p = Get-Process -Id ${pid} -ErrorAction Stop; if ($p.Path) { [Console]::Out.Write($p.Path) } else { [Console]::Out.Write($p.ProcessName) }`;
  return (
    await runSanitizedCommandAsync(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { timeoutMs: WINDOWS_IMAGE_LOOKUP_TIMEOUT_MS },
    )
  ).trim();
}

export type ProcessIdentityCache = Map<string, ProcessIdentity>;

export async function classifyCached(
  cache: ProcessIdentityCache,
  classify: ProcessIdentityVerifier,
  pid: number,
  exe: string,
): Promise<ProcessIdentity> {
  const key = `${pid} ${exe}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let identity: ProcessIdentity;
  try {
    identity = await classify(pid, exe);
  } catch {
    identity = "unknown";
  }
  cache.set(key, identity);
  return identity;
}

/** A live pid is a real owner only while its image matches the recorded exe;
 * a pid recycled by an unrelated process means the owner is gone. Records
 * written before `exe` was stored fall back to an image-name check against
 * this process, so a recycled pid still loses to a foreign image. */
export async function pidOwnershipGone(
  cache: ProcessIdentityCache,
  classifyIdentity: ProcessIdentityVerifier,
  classifyName: ProcessIdentityVerifier,
  pid: number,
  exe?: string,
): Promise<boolean> {
  if (!isProcessAlive(pid)) return true;
  if (exe) return (await classifyCached(cache, classifyIdentity, pid, exe)) === "mismatch";
  return (await classifyCached(cache, classifyName, pid, process.execPath)) === "mismatch";
}

export const CREDENTIAL_ENV_KEYS: readonly string[] = [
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
];

const STRIPPED_ENV_KEYS = new Set(CREDENTIAL_ENV_KEYS);

/** Only the daemon may carry a GitHub token; every other child gets a scrubbed environment. */
export function githubTokenEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = source[key];
    if (value) env[key] = value;
  }
  return env;
}

export function buildSanitizedEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...sourceEnv };
  for (const key of Object.keys(childEnv)) {
    const upper = key.toUpperCase();
    const lower = key.toLowerCase();
    const isNpmAuthConfig =
      lower.startsWith("npm_config_") &&
      (lower.includes("authtoken") ||
        lower.includes("auth_token") ||
        lower.endsWith("_auth") ||
        lower.includes("password") ||
        lower.includes("username") ||
        lower === "npm_config_userconfig" ||
        lower === "npm_config_globalconfig");
    if (STRIPPED_ENV_KEYS.has(upper) || isNpmAuthConfig) {
      delete childEnv[key];
    }
  }
  return childEnv;
}

export interface SanitizedCommandOptions {
  timeoutMs?: number;
  stdio?: "ignore" | ["ignore", "pipe", "pipe"];
  maxBuffer?: number;
  sourceEnv?: NodeJS.ProcessEnv;
  input?: string;
  stderrInError?: boolean;
}

export function runSanitizedCommand(
  command: string,
  args: string[],
  options: SanitizedCommandOptions = {},
): string {
  const output = execFileSync(command, args, {
    encoding: "utf8",
    env: buildSanitizedEnv(options.sourceEnv),
    maxBuffer: options.maxBuffer,
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs ?? 5000,
    windowsHide: true,
  });
  return output ?? "";
}

export function runSanitizedCommandAsync(
  command: string,
  args: string[],
  options: SanitizedCommandOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        encoding: "utf8",
        env: buildSanitizedEnv(options.sourceEnv),
        maxBuffer: options.maxBuffer,
        shell: false,
        timeout: options.timeoutMs ?? 5000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = options.stderrInError ? `${stderr ?? ""}`.trim().slice(0, 400) : "";
          reject(detail ? new Error(`${error.message}: ${detail}`) : error);
          return;
        }
        resolve(options.stdio === "ignore" ? "" : (stdout ?? ""));
      },
    );
    child.stdin?.end(options.input);
  });
}

export function windowsSystemExecutable(relativePath: string): string {
  const root = process.env.SystemRoot?.trim() || process.env.WINDIR?.trim();
  return root && path.isAbsolute(root)
    ? path.join(root, "System32", relativePath)
    : path.basename(relativePath);
}

const executablePathCache = new Map<string, string>();

function executableFile(file: string): boolean {
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutableOnPath(
  command: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const pathEnv = sourceEnv.PATH ?? sourceEnv.Path ?? "";
  const cacheKey = `${command}\0${pathEnv}`;
  const cached = executablePathCache.get(cacheKey);
  if (cached !== undefined) {
    if (executableFile(cached)) return cached;
    executablePathCache.delete(cacheKey);
  }
  for (const directory of pathEnv.split(path.delimiter)) {
    if (!directory || !path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, command);
    if (!executableFile(candidate)) continue;
    if (executablePathCache.size >= 64) executablePathCache.clear();
    executablePathCache.set(cacheKey, candidate);
    return candidate;
  }
  return undefined;
}

export interface AppendLogFds {
  stdoutFd: number;
  stderrFd: number;
}

function openPrivateAppendLogFd(filePath: string): number {
  try {
    if (!fs.lstatSync(filePath).isFile()) {
      throw new Error(`Refusing to append to non-regular log file: ${filePath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const noFollow = process.platform === "win32" ? 0 : fs.constants.O_NOFOLLOW;
  const fd = fs.openSync(
    filePath,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | noFollow,
    0o600,
  );
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error(`Refusing to append to non-regular log file: ${filePath}`);
    }
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    return fd;
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {}
    throw err;
  }
}

export function withPrivateAppendLogFds<T>(
  stdoutPath: string,
  stderrPath: string,
  use: (fds: AppendLogFds) => T,
): T {
  const stdoutFd = openPrivateAppendLogFd(stdoutPath);
  let stderrFd: number;
  try {
    stderrFd = openPrivateAppendLogFd(stderrPath);
  } catch (err) {
    try {
      fs.closeSync(stdoutFd);
    } catch {}
    throw err;
  }
  try {
    return use({ stdoutFd, stderrFd });
  } finally {
    for (const fd of [stdoutFd, stderrFd]) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

async function runTaskkill(pid: number, force: boolean): Promise<boolean> {
  const args = force ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/T"];
  return new Promise<boolean>((resolve) => {
    const killer = spawn(windowsSystemExecutable("taskkill.exe"), args, {
      env: buildSanitizedEnv(),
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("close", (code) => resolve(code === 0));
    killer.on("error", () => resolve(false));
  });
}

export interface KillProcessOptions {
  timeoutMs?: number;
  verify: () => ProcessIdentity | Promise<ProcessIdentity>;
  /** Ask the process to exit before forcing it. Off by default on Windows:
   * taskkill without /F cannot end the windowless processes Sash manages. */
  graceful?: boolean;
  isAliveFn?: (pid: number) => boolean;
  signalFn?: (pid: number, force: boolean) => Promise<boolean>;
  sleepFn?: (ms: number) => Promise<void>;
}

async function processIdentityMatches(verify: KillProcessOptions["verify"]): Promise<boolean> {
  try {
    return (await verify()) === "match";
  } catch {
    return false;
  }
}

async function sendTerminationSignal(pid: number, force: boolean): Promise<boolean> {
  if (process.platform === "win32") return runTaskkill(pid, force);
  try {
    process.kill(pid, force ? "SIGKILL" : "SIGTERM");
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw err;
  }
}

export async function killProcessGracefully(
  pid: number,
  opts: KillProcessOptions,
): Promise<boolean> {
  const isAlive = opts.isAliveFn ?? isProcessAlive;
  const signal = opts.signalFn ?? sendTerminationSignal;
  const wait = opts.sleepFn ?? sleep;
  if (!isAlive(pid)) return true;
  if (!(await processIdentityMatches(opts.verify))) return false;

  const totalTimeout = opts.timeoutMs ?? 10_000;
  let forceMs = Math.max(1000, totalTimeout);
  if (opts.graceful ?? process.platform !== "win32") {
    const graceMs = Math.min(5000, Math.floor(totalTimeout / 2));
    forceMs = Math.max(1000, totalTimeout - graceMs);
    if (await signal(pid, false)) {
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline && isAlive(pid)) await wait(200);
    }
    if (!isAlive(pid)) return true;
    if (!(await processIdentityMatches(opts.verify))) return false;
  }

  await signal(pid, true);
  const hardDeadline = Date.now() + forceMs;
  while (Date.now() < hardDeadline && isAlive(pid)) await wait(100);
  return !isAlive(pid);
}

export function readPidRecord(pidFile: string): PidRecord | undefined {
  try {
    if (!fs.existsSync(pidFile)) return undefined;
    const raw = fs.readFileSync(pidFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<PidRecord>;
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.exe === "string" &&
      typeof parsed.startedAt === "string"
    ) {
      return {
        pid: parsed.pid,
        exe: parsed.exe,
        startedAt: parsed.startedAt,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function writePidRecord(pidFile: string, record: PidRecord): void {
  atomicWriteFileSync(pidFile, `${JSON.stringify(record, null, 2)}\n`);
}

export function clearPidRecord(pidFile: string): void {
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {}
}
