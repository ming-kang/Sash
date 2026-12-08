import fs from "node:fs";
import path from "node:path";
import { errnoCode } from "./error-utils.js";

const TAIL_FILE_CHUNK_BYTES = 64 * 1024;
const MAX_TAIL_LINE_BYTES = 64 * 1024;
export interface LogFileCursor {
  identity: string | null;
  offset: number;
}

export function fileIdentity(stat: fs.Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
}

export function readLogTail(
  file: string,
  lineCount: number,
): { lines: string[]; cursor: LogFileCursor } {
  if (!Number.isSafeInteger(lineCount) || lineCount <= 0) throw new Error("Invalid log line count");
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Log path is not a regular file: ${file}`);
    const cursor = { identity: fileIdentity(stat), offset: stat.size };
    let position = stat.size;
    let pending = "";
    const lines: string[] = [];
    while (position > 0 && lines.length < lineCount) {
      const bytesToRead = Math.min(TAIL_FILE_CHUNK_BYTES, position);
      position -= bytesToRead;
      const chunk = Buffer.allocUnsafe(bytesToRead);
      const bytesRead = fs.readSync(fd, chunk, 0, bytesToRead, position);
      const parts = (chunk.subarray(0, bytesRead).toString("utf8") + pending).split(/\r?\n/);
      pending = parts.shift() ?? "";
      if (Buffer.byteLength(pending) > MAX_TAIL_LINE_BYTES)
        pending = pending.slice(-MAX_TAIL_LINE_BYTES);
      for (let i = parts.length - 1; i >= 0 && lines.length < lineCount; i--) {
        const line = parts[i];
        if (line?.trim()) lines.push(line);
      }
    }
    if (lines.length < lineCount && pending.trim()) lines.push(pending);
    return { lines: lines.reverse(), cursor };
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return { lines: [], cursor: { identity: null, offset: 0 } };
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export const LOG_FOLLOW_CHUNK_BYTES = 64 * 1024;

export interface LogGrowth {
  chunks: Buffer[];
  cursor: LogFileCursor;
  hasMore: boolean;
  missing: boolean;
}

export interface FollowLogOptions {
  cursor?: LogFileCursor;
  chunkBytes?: number;
  pollMs?: number;
  signal: AbortSignal;
  onChunk: (chunk: Buffer) => void | Promise<void>;
}

export function parseLogLineCount(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error("must be a positive integer");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error("must be a positive safe integer");
  return parsed;
}

function validateChunkBytes(chunkBytes: number): void {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) {
    throw new Error("chunkBytes must be a positive safe integer");
  }
}

function missingGrowth(): LogGrowth {
  return {
    chunks: [],
    cursor: { identity: null, offset: 0 },
    hasMore: false,
    missing: true,
  };
}

export function logCursorAtEnd(file: string): LogFileCursor {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Log path is not a regular file: ${file}`);
    return { identity: fileIdentity(stat), offset: stat.size };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { identity: null, offset: 0 };
    }
    throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readLogGrowthBatch(
  file: string,
  cursor: LogFileCursor,
  chunkBytes: number,
  maxChunks: number,
): LogGrowth {
  validateChunkBytes(chunkBytes);
  const safeOffset = Number.isSafeInteger(cursor.offset) && cursor.offset >= 0 ? cursor.offset : 0;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Log path is not a regular file: ${file}`);
    const identity = fileIdentity(stat);
    let position = cursor.identity === identity && stat.size >= safeOffset ? safeOffset : 0;
    if (position >= stat.size) {
      return {
        chunks: [],
        cursor: { identity, offset: position },
        hasMore: false,
        missing: false,
      };
    }

    const chunks: Buffer[] = [];
    for (let i = 0; i < maxChunks && position < stat.size; i += 1) {
      const length = Math.min(chunkBytes, stat.size - position);
      const chunk = Buffer.allocUnsafe(length);
      const bytesRead = fs.readSync(fd, chunk, 0, length, position);
      if (bytesRead <= 0) break;
      chunks.push(bytesRead === length ? chunk : chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    return {
      chunks,
      cursor: { identity, offset: position },
      hasMore: position < stat.size,
      missing: false,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return missingGrowth();
    throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function readLogGrowth(
  file: string,
  cursor: LogFileCursor,
  chunkBytes = LOG_FOLLOW_CHUNK_BYTES,
): LogGrowth {
  return readLogGrowthBatch(file, cursor, chunkBytes, 1);
}

export function logTailCursor(file: string): LogFileCursor {
  try {
    return logCursorAtEnd(file);
  } catch {
    return { identity: "unreadable", offset: 0 };
  }
}

export interface BoundedLogTailOptions {
  maxBytes?: number;
  maxLines?: number;
}

export function boundedLogTailSince(
  file: string,
  cursor: LogFileCursor,
  options: BoundedLogTailOptions = {},
): string {
  const maxBytes = options.maxBytes ?? LOG_FOLLOW_CHUNK_BYTES;
  const maxLines = options.maxLines ?? 20;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    !Number.isSafeInteger(maxLines) ||
    maxLines <= 0
  ) {
    return "";
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return "";
    const identity = fileIdentity(stat);
    const offset = Number.isSafeInteger(cursor.offset) && cursor.offset >= 0 ? cursor.offset : 0;
    if (cursor.identity !== null && cursor.identity !== identity) return "";
    if (stat.size < offset || stat.size === offset) return "";

    const position = Math.max(offset, stat.size - maxBytes);
    const length = stat.size - position;
    const buffer = Buffer.allocUnsafe(length);
    const bytesRead = fs.readSync(fd, buffer, 0, length, position);
    let start = 0;
    // If the bounded window begins inside a UTF-8 code point, skip only its continuation bytes.
    while (start < bytesRead && ((buffer[start] ?? 0) & 0xc0) === 0x80) start++;
    const lines = buffer
      .subarray(start, bytesRead)
      .toString("utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    return lines.slice(-maxLines).join("\n");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

export function followLogFile(file: string, options: FollowLogOptions): Promise<void> {
  const chunkBytes = options.chunkBytes ?? LOG_FOLLOW_CHUNK_BYTES;
  const pollMs = options.pollMs ?? 500;
  validateChunkBytes(chunkBytes);
  if (!Number.isSafeInteger(pollMs) || pollMs <= 0) {
    throw new Error("pollMs must be a positive safe integer");
  }

  return new Promise<void>((resolve, reject) => {
    let cursor = options.cursor ?? { identity: null, offset: 0 };
    let watcher: fs.FSWatcher | undefined;
    let timer: NodeJS.Timeout | undefined;
    let draining = false;
    let queued = false;
    let stopped = false;

    const closeWatcher = (): void => {
      try {
        watcher?.close();
      } catch {}
      watcher = undefined;
    };

    const cleanup = (): void => {
      if (timer) clearInterval(timer);
      timer = undefined;
      closeWatcher();
      options.signal.removeEventListener("abort", onAbort);
    };

    const finish = (err?: unknown): void => {
      if (stopped) return;
      stopped = true;
      cleanup();
      if (err === undefined) resolve();
      else reject(err);
    };

    const installWatcher = (): void => {
      if (watcher || stopped) return;
      try {
        // libuv can abort on Windows when an 8.3 directory prefix differs from
        // the long path returned for an event (libuv/libuv#5010).
        const directory = fs.realpathSync.native(path.dirname(file));
        const watched = fs.watch(directory, (_event, filename) => {
          if (filename === null || filename.toString() === path.basename(file)) scheduleDrain();
        });
        watched.on("error", () => {
          if (watcher === watched) watcher = undefined;
          try {
            watched.close();
          } catch {}
        });
        watched.on("close", () => {
          if (watcher === watched) watcher = undefined;
        });
        watcher = watched;
      } catch {}
    };

    const drain = async (): Promise<void> => {
      if (stopped || draining) {
        queued = !stopped;
        return;
      }
      draining = true;
      try {
        queued = false;
        let growth: LogGrowth;
        try {
          growth = readLogGrowthBatch(file, cursor, chunkBytes, 16);
        } catch {
          return;
        }
        cursor = growth.cursor;
        if (stopped) return;
        for (const chunk of growth.chunks) {
          await options.onChunk(chunk);
          if (stopped) return;
        }
        if (growth.hasMore) queued = true;
      } catch (err) {
        finish(err);
      } finally {
        draining = false;
        if (queued && !stopped) setImmediate(scheduleDrain);
      }
    };

    const scheduleDrain = (): void => {
      if (stopped) return;
      if (draining) {
        queued = true;
        return;
      }
      void drain();
    };

    const onAbort = (): void => finish();

    if (options.signal.aborted) {
      finish();
      return;
    }
    options.signal.addEventListener("abort", onAbort, { once: true });
    installWatcher();
    timer = setInterval(() => {
      installWatcher();
      scheduleDrain();
    }, pollMs);
    scheduleDrain();
  });
}
