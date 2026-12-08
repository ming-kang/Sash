import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import type { ApiErrorCode } from "../contracts.js";
import type { DaemonContext } from "./context.js";
import { type ParsedDaemonRequestTarget, sendError } from "./http.js";

const UI_SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const FINGERPRINTED_ASSET = /^assets\/.+-[A-Za-z0-9_-]{8}\.[^/\\]+$/;
const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".css", ".json", ".svg", ".wasm"]);
const MIN_COMPRESS_BYTES = 1024;
const MAX_CACHED_FILE_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

interface CachedAsset {
  raw: Buffer;
  gzip?: Buffer;
  br?: Buffer;
  etag: string;
  mime: string;
  compressible: boolean;
  size: number;
  mtimeMs: number;
  bytesStored: number;
}

const immutableAssetCache = new Map<string, CachedAsset>();
let immutableCacheBytes = 0;

function evictImmutableCache(needed: number): void {
  while (
    immutableAssetCache.size >= MAX_CACHE_ENTRIES ||
    (immutableCacheBytes + needed > MAX_CACHE_TOTAL_BYTES && immutableAssetCache.size > 0)
  ) {
    const oldestKey = immutableAssetCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = immutableAssetCache.get(oldestKey);
    immutableAssetCache.delete(oldestKey);
    if (evicted) immutableCacheBytes -= evicted.bytesStored;
  }
}

function storeImmutableAsset(key: string, entry: CachedAsset): void {
  const existing = immutableAssetCache.get(key);
  if (existing) {
    immutableCacheBytes -= existing.bytesStored;
    immutableAssetCache.delete(key);
  }
  evictImmutableCache(entry.bytesStored);
  immutableAssetCache.set(key, entry);
  immutableCacheBytes += entry.bytesStored;
}

function negotiatedEncoding(req: IncomingMessage): "br" | "gzip" | null {
  const raw = req.headers?.["accept-encoding"];
  const header = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  if (!header) return null;
  if (/\bbr\b/i.test(header)) return "br";
  if (/\bgzip\b/i.test(header)) return "gzip";
  return null;
}

function etagMatches(req: IncomingMessage, etag: string): boolean {
  const raw = req.headers?.["if-none-match"];
  if (!raw) return false;
  const header = Array.isArray(raw) ? raw.join(",") : raw;
  return (
    header === etag || header === "*" || header.split(",").some((part) => part.trim() === etag)
  );
}

function buildEtag(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

function compressCached(entry: CachedAsset, encoding: "br" | "gzip"): Buffer {
  if (encoding === "br") {
    if (!entry.br) {
      entry.br = zlib.brotliCompressSync(entry.raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      entry.bytesStored += entry.br.length;
      immutableCacheBytes += entry.br.length;
    }
    return entry.br;
  }
  if (!entry.gzip) {
    entry.gzip = zlib.gzipSync(entry.raw, { level: 6 });
    entry.bytesStored += entry.gzip.length;
    immutableCacheBytes += entry.gzip.length;
  }
  return entry.gzip;
}

function sendCachedBuffer(
  req: IncomingMessage,
  res: ServerResponse,
  entry: CachedAsset,
  cacheControl: string,
  allowNotModified: boolean,
): void {
  const headers: Record<string, string> = {
    ...UI_SECURITY_HEADERS,
    "Content-Type": entry.mime,
    "Cache-Control": cacheControl,
    ETag: entry.etag,
  };
  if (entry.compressible) headers.Vary = "Accept-Encoding";
  if (allowNotModified && etagMatches(req, entry.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const encoding = entry.compressible ? negotiatedEncoding(req) : null;
  let body = entry.raw;
  if (encoding) {
    body = compressCached(entry, encoding);
    headers["Content-Encoding"] = encoding;
  }
  headers["Content-Length"] = String(body.length);
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendUiError(
  res: ServerResponse,
  statusCode: number,
  code: ApiErrorCode,
  message: string,
): void {
  for (const [name, value] of Object.entries(UI_SECURITY_HEADERS)) res.setHeader(name, value);
  sendError(res, statusCode, code, message);
}

export function serveUiIndexOrRedirect(
  ctx: DaemonContext,
  req: IncomingMessage,
  res: ServerResponse,
  target: ParsedDaemonRequestTarget,
): void {
  if (target.originalPathname === "/ui") {
    res.writeHead(302, { Location: `/ui/${target.search}` });
    res.end();
    return;
  }
  serveStaticUiOr404(ctx, req, res, target);
}

export function serveUiAsset(
  ctx: DaemonContext,
  req: IncomingMessage,
  res: ServerResponse,
  target: ParsedDaemonRequestTarget,
): void {
  serveStaticUiOr404(ctx, req, res, target);
}

function serveStaticUiOr404(
  ctx: DaemonContext,
  req: IncomingMessage,
  res: ServerResponse,
  target: ParsedDaemonRequestTarget,
): void {
  if (!serveStaticUi(req, res, target.originalPathname, ctx.uiDir())) {
    sendError(res, 404, "not_found", `Not found: ${req.method} ${target.routePathname}`);
  }
}

export function serveStaticUi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  uiRoot: string | null,
): boolean {
  if (pathname !== "/ui" && !pathname.startsWith("/ui/")) {
    return false;
  }

  if (!uiRoot) {
    sendUiError(
      res,
      404,
      "not_found",
      "Dashboard assets are missing. Reinstall Sash, or run npm run build in a source checkout.",
    );
    return true;
  }

  let relative = pathname.startsWith("/ui/") ? pathname.slice("/ui/".length) : "";
  if (!relative || relative === "ui") relative = "index.html";

  const root = path.resolve(uiRoot);
  const candidate = path.resolve(path.join(root, relative));
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    sendUiError(res, 403, "unauthorized", "Forbidden");
    return true;
  }

  const fingerprinted = FINGERPRINTED_ASSET.test(relative);
  if (fingerprinted) {
    const cached = immutableAssetCache.get(candidate);
    if (cached) {
      sendCachedBuffer(req, res, cached, "public, max-age=31536000, immutable", true);
      return true;
    }
  }

  const hasExt = Boolean(path.extname(relative));

  const openFile = (file: string): { fd: number; stats: fs.Stats } | null => {
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, "r");
      const stats = fs.fstatSync(fd);
      if (stats.isFile()) return { fd, stats };
    } catch {}
    if (fd !== undefined) fs.closeSync(fd);
    return null;
  };

  let targetFile = candidate;
  let opened = openFile(targetFile);
  if (!opened && !hasExt) {
    targetFile = path.join(root, "index.html");
    opened = openFile(targetFile);
  }

  if (!opened) return false;

  const ext = path.extname(targetFile);
  const mime = MIME_TYPES[ext] ?? "application/octet-stream";
  const isHtml = ext === ".html";
  const compressible =
    COMPRESSIBLE_EXTS.has(ext) &&
    opened.stats.size >= MIN_COMPRESS_BYTES &&
    opened.stats.size <= MAX_CACHED_FILE_BYTES;
  const etag = buildEtag(opened.stats.size, opened.stats.mtimeMs);

  if (fingerprinted && opened.stats.size <= MAX_CACHED_FILE_BYTES) {
    let raw: Buffer;
    try {
      raw = fs.readFileSync(opened.fd);
    } finally {
      fs.closeSync(opened.fd);
    }
    const entry: CachedAsset = {
      raw,
      etag,
      mime,
      compressible,
      size: raw.length,
      mtimeMs: opened.stats.mtimeMs,
      bytesStored: raw.length,
    };
    storeImmutableAsset(targetFile, entry);
    sendCachedBuffer(req, res, entry, "public, max-age=31536000, immutable", true);
    return true;
  }

  const headers: Record<string, string> = {
    ...UI_SECURITY_HEADERS,
    "Content-Type": mime,
  };
  if (isHtml) {
    headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
    headers.Pragma = "no-cache";
    headers.Expires = "0";
  } else if (fingerprinted) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
    headers.ETag = etag;
  } else {
    headers["Cache-Control"] = "public, max-age=3600";
    headers.ETag = etag;
  }
  if (compressible) headers.Vary = "Accept-Encoding";

  if (!isHtml && etagMatches(req, etag)) {
    fs.closeSync(opened.fd);
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  const encoding = compressible ? negotiatedEncoding(req) : null;
  if (encoding) {
    let raw: Buffer;
    try {
      raw = fs.readFileSync(opened.fd);
    } finally {
      fs.closeSync(opened.fd);
    }
    const compressed =
      encoding === "br"
        ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : zlib.gzipSync(raw, { level: 6 });
    headers["Content-Encoding"] = encoding;
    headers["Content-Length"] = String(compressed.length);
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : compressed);
    return true;
  }

  headers["Content-Length"] = String(opened.stats.size);
  if (req.method === "HEAD") {
    try {
      res.writeHead(200, headers);
      res.end();
    } finally {
      fs.closeSync(opened.fd);
    }
    return true;
  }

  let stream: fs.ReadStream;
  try {
    stream = fs.createReadStream(targetFile, { fd: opened.fd, autoClose: true });
  } catch (error) {
    fs.closeSync(opened.fd);
    throw error;
  }
  const disconnected = (): void => {
    stream.destroy();
  };
  res.once("close", disconnected);
  stream.once("close", () => res.off("close", disconnected));
  stream.once("error", () => {
    if (!res.headersSent) {
      sendUiError(res, 500, "internal", "Failed to read dashboard asset");
    } else {
      res.destroy();
    }
  });
  res.writeHead(200, headers);
  stream.pipe(res);
  return true;
}
