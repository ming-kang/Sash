import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export {
  type CoreUpdateProgress,
  type CoreUpdateProgressPrinter,
  type CoreUpdateStage,
  coreUpdateProgressText,
  updateCoreWithProgress,
  withCoreUpdateProgress,
} from "./core-update-progress.js";

import {
  assertCoreBinaryFile,
  currentCoreVersion,
  type InstallRecord,
  parseInstallRecord,
  readInstallRecord,
  resolveCoreRelease,
  type StagedCore,
  writeInstallRecord,
} from "./core.js";
import { errorMessage } from "./error-utils.js";
import {
  atomicWriteFileSync,
  durableRemoveFileSync,
  durableRename,
  durableRenameSync,
  pathEntryExists,
} from "./fs-atomic.js";
import { releaseAssetDigest, selectReleaseAsset } from "./github.js";
import type { ProxyFallbackListener } from "./http.js";
import { isPlainObject } from "./json-shape.js";
import type { SashLayout } from "./paths.js";
export interface CoreUpdateTransaction {
  previous: InstallRecord | null;
  target: InstallRecord;
  verified?: boolean;
}

export interface CoreUpdateRuntime {
  /** Whether the Core should be in service after the update, or restored there after rollback. */
  keepRunning: boolean;
  stop(): Promise<void>;
  startAndVerify(): Promise<void>;
  applySystemProxy(): Promise<void>;
}

export interface CoreUpdateOptions {
  layout: SashLayout;
  staged: StagedCore;
  runtime: CoreUpdateRuntime;
}

export interface CoreUpdateResult {
  version: string;
  alreadyCurrent?: boolean;
}

export interface CoreUpdateCheck {
  current: string | null;
  target: string;
  available: boolean;
  asset: string;
}

export function readCoreUpdateTransaction(layout: SashLayout): CoreUpdateTransaction | undefined {
  let text: string;
  try {
    text = fs.readFileSync(layout.coreUpdateTransactionFile, "utf8");
  } catch {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!isPlainObject(value)) throw new Error("Not an object");
    const previous = value.previous === null ? null : parseInstallRecord(value.previous);
    const target = parseInstallRecord(value.target);
    if (previous === undefined || !target) throw new Error("Missing install records");
    const legacyVerifiedPhase = value.phase === "verified";
    return {
      previous,
      target,
      ...(value.verified === true || legacyVerifiedPhase ? { verified: true } : {}),
    };
  } catch {
    return undefined;
  }
}

function writeCoreUpdateTransaction(layout: SashLayout, transaction: CoreUpdateTransaction): void {
  atomicWriteFileSync(
    layout.coreUpdateTransactionFile,
    `${JSON.stringify(transaction, null, 2)}\n`,
  );
}

function clearJournal(layout: SashLayout): void {
  durableRemoveFileSync(layout.coreUpdateTransactionFile);
}

function restoreTransaction(layout: SashLayout, transaction: CoreUpdateTransaction): void {
  const backup = `${layout.coreExe}.bak`;
  if (transaction.previous) {
    if (pathEntryExists(backup)) {
      if (pathEntryExists(layout.coreExe)) durableRemoveFileSync(layout.coreExe);
      durableRenameSync(backup, layout.coreExe);
    }
    writeInstallRecord(transaction.previous, layout);
  } else {
    if (pathEntryExists(backup)) throw new Error("Unexpected Core backup for a first install");
    if (pathEntryExists(layout.coreExe)) durableRemoveFileSync(layout.coreExe);
    if (pathEntryExists(layout.installFile)) {
      if (readInstallRecord(layout)?.coreVersion !== transaction.target.coreVersion)
        throw new Error("Unrecognized Core install metadata; preserved for inspection");
      durableRemoveFileSync(layout.installFile);
    }
  }
  clearJournal(layout);
}

function finishVerified(layout: SashLayout, transaction: CoreUpdateTransaction): void {
  try {
    const backup = `${layout.coreExe}.bak`;
    if (pathEntryExists(backup)) {
      if (!transaction.previous) throw new Error("Unexpected backup for a first install");
      durableRemoveFileSync(backup);
    }
    clearJournal(layout);
  } catch (error) {
    console.warn(
      `[sashd] Core update succeeded; cleanup retained for retry: ${errorMessage(error)}`,
    );
  }
}

export function recoverCoreUpdateTransaction(layout: SashLayout): void {
  const transaction = readCoreUpdateTransaction(layout);
  if (!transaction) {
    if (pathEntryExists(`${layout.coreExe}.bak`))
      throw new Error("Core backup has no ownership journal; preserved for inspection");
    return;
  }
  if (transaction.verified) finishVerified(layout, transaction);
  else restoreTransaction(layout, transaction);
}

export function binaryUnlockProbePath(target: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.unlock-probe`);
}

function regularFileStat(file: string): fs.BigIntStats | undefined {
  try {
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile()) throw new Error(`Binary path is not a regular file: ${file}`);
    return stat;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

export function recoverBinaryUnlockProbe(target: string): void {
  const probe = binaryUnlockProbePath(target);
  const probeStat = regularFileStat(probe);
  if (!probeStat) return;
  const targetStat = regularFileStat(target);
  if (!targetStat) {
    durableRenameSync(probe, target);
    return;
  }
  if (
    probeStat.ino !== 0n &&
    probeStat.dev === targetStat.dev &&
    probeStat.ino === targetStat.ino
  ) {
    durableRemoveFileSync(probe);
    return;
  }
  throw new Error(
    `Core binary and unlock probe are separate files; preserved ${target} and ${probe}`,
  );
}

async function recoverUnlockProbeWithRetry(target: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      recoverBinaryUnlockProbe(target);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < 3) await delay(100);
    }
  }
  throw lastError;
}

/**
 * Wait until a binary file is unlocked by Windows file handles/antivirus.
 * On POSIX platforms, returns immediately.
 */
export async function waitForBinaryUnlocked(target: string, timeoutMs = 30_000): Promise<void> {
  await recoverUnlockProbeWithRetry(target);
  if (process.platform !== "win32" || !fs.existsSync(target)) return;

  const probe = binaryUnlockProbePath(target);
  const deadline = Date.now() + timeoutMs;
  let waitMs = 150;

  while (Date.now() < deadline) {
    try {
      await durableRename(target, probe);
    } catch {
      await delay(waitMs);
      waitMs = Math.min(1000, Math.floor(waitMs * 1.5));
      continue;
    }

    try {
      await durableRename(probe, target);
      return;
    } catch (secondError) {
      try {
        await recoverUnlockProbeWithRetry(target);
        return;
      } catch (recoveryError) {
        throw new Error(
          `Failed to restore the binary after the lock probe; preserved state near ${probe}: ${(secondError as Error).message}; recovery failed: ${(recoveryError as Error).message}`,
        );
      }
    }
  }

  await recoverUnlockProbeWithRetry(target);
  throw new Error(
    `Binary is still locked after ${timeoutMs}ms: ${target}. Close programs using it and retry.`,
  );
}

export async function commitCoreUpdate(options: CoreUpdateOptions): Promise<CoreUpdateResult> {
  const { layout, staged, runtime } = options;
  if (readCoreUpdateTransaction(layout)) recoverCoreUpdateTransaction(layout);
  if (readCoreUpdateTransaction(layout) || pathEntryExists(`${layout.coreExe}.bak`)) {
    throw new Error("An unfinished Core update requires recovery before another update");
  }
  const previous = readInstallRecord(layout) ?? null;
  if (
    pathEntryExists(layout.coreExe) !== Boolean(previous) ||
    pathEntryExists(layout.installFile) !== Boolean(previous)
  ) {
    throw new Error(
      "Core installation is inconsistent; preserve its files and reinstall into a clean data directory",
    );
  }
  if (previous) assertCoreBinaryFile(layout.coreExe);
  assertCoreBinaryFile(staged.exe);
  fs.mkdirSync(layout.binDir, { recursive: true });
  await runtime.stop();
  const transaction: CoreUpdateTransaction = {
    previous,
    target: { coreVersion: staged.version },
  };
  try {
    writeCoreUpdateTransaction(layout, transaction);
    await waitForBinaryUnlocked(layout.coreExe);
    if (previous) await durableRename(layout.coreExe, `${layout.coreExe}.bak`);
    await durableRename(staged.exe, layout.coreExe);
    writeInstallRecord(transaction.target, layout);
    await runtime.startAndVerify();
    if (runtime.keepRunning) await runtime.applySystemProxy();
    else await runtime.stop();
    writeCoreUpdateTransaction(layout, { ...transaction, verified: true });
    finishVerified(layout, transaction);
    return { version: staged.version };
  } catch (error) {
    try {
      await rollbackTransaction(layout, transaction, runtime, previous);
    } catch (rollback) {
      throw new Error(`${errorMessage(error)}; Core rollback failed: ${errorMessage(rollback)}`, {
        cause: error,
      });
    }
    throw error;
  }
}

async function rollbackTransaction(
  layout: SashLayout,
  transaction: CoreUpdateTransaction,
  runtime: CoreUpdateRuntime,
  previous: InstallRecord | null,
): Promise<void> {
  await runtime.stop();
  restoreTransaction(layout, transaction);
  if (runtime.keepRunning && previous) {
    await runtime.startAndVerify();
    await runtime.applySystemProxy();
  }
}

export async function checkCoreUpdate(
  layout: SashLayout,
  options: {
    version?: string;
    signal?: AbortSignal;
    proxyUri?: string;
    onProxyFallback?: ProxyFallbackListener;
  } = {},
): Promise<CoreUpdateCheck> {
  const current = currentCoreVersion(layout) || null;
  const { tag, assets, candidates } = await resolveCoreRelease({
    ...(options.version !== undefined ? { tag: options.version } : {}),
    ...(current ? { installed: current } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.proxyUri !== undefined ? { proxyUri: options.proxyUri } : {}),
    ...(options.onProxyFallback !== undefined ? { onProxyFallback: options.onProxyFallback } : {}),
  });
  const asset = selectReleaseAsset(assets, candidates);
  if (!asset)
    throw new Error(
      `No compatible Core artifact is available for ${process.platform}/${process.arch} at ${tag}`,
    );
  releaseAssetDigest(asset);
  return { current, target: tag, available: current !== tag, asset: asset.name };
}
