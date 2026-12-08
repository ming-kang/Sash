import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";

function firstHeader(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function secretsEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const LOOPBACK_HOST_FAST = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "[::1]";
}

export function parseLoopbackHost(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = LOOPBACK_HOST_FAST.exec(value);
  if (match?.[1]) {
    const host = match[1].toLowerCase();
    const rawPort = match[2];
    if (rawPort === undefined) return host;
    const port = Number(rawPort);
    if (port < 1 || port > 65_535) return undefined;
    return port === 80 ? host : `${host}:${port}`;
  }
  try {
    const parsed = new URL(`http://${value}`);
    return isLoopbackHostname(parsed.hostname) ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

export function isLoopbackHostHeader(value: string | undefined): boolean {
  return parseLoopbackHost(value) !== undefined;
}

export function isLoopbackOriginHeader(value: string | undefined): boolean {
  // Missing Origin passes this boundary because same-origin GETs and CLI calls omit it;
  // control routes still require a bearer or same-origin evidence.
  if (!value) return true;
  if (value.startsWith("http://") && !value.includes("/", 7)) {
    const hostPart = value.slice(7);
    if (LOOPBACK_HOST_FAST.test(hostPart)) return parseLoopbackHost(hostPart) !== undefined;
  }
  try {
    return isLoopbackHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function isControlMutation(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

export function isSameOriginBrowserRequest(req: IncomingMessage, canonicalHost?: string): boolean {
  const resolvedHost = canonicalHost ?? parseLoopbackHost(firstHeader(req.headers.host));
  if (!resolvedHost) return false;
  const origin = firstHeader(req.headers.origin);
  if (origin) {
    if (origin === `http://${resolvedHost}`) return true;
    try {
      const url = new URL(origin);
      return url.protocol === "http:" && url.host === resolvedHost;
    } catch {
      return false;
    }
  }
  return firstHeader(req.headers["sec-fetch-site"]).trim().toLowerCase() === "same-origin";
}

export function isControlRequestAuthorized(
  req: IncomingMessage,
  daemonSecret: string,
  canonicalHost?: string,
): boolean {
  const authorization = firstHeader(req.headers.authorization);
  if (authorization.length > 7 && authorization.slice(0, 6).toLowerCase() === "bearer") {
    const rest = authorization.slice(6);
    if (rest[0] === " " || rest[0] === "\t") {
      const bearer = rest.trim();
      if (bearer) return Boolean(daemonSecret) && secretsEqual(bearer, daemonSecret);
    }
  }
  return isSameOriginBrowserRequest(req, canonicalHost);
}
