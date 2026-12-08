import http from "node:http";
import {
  ERROR_BODY_LIMIT,
  positiveTimeout,
  RequestDeadlineError,
  USER_AGENT,
} from "./http-errors.js";
import type { SashEventFetch } from "./sash-client.js";
import { SashClient, type SashClientFetch } from "./sash-client.js";

const DAEMON_SUCCESS_BODY_LIMIT = 2 * 1024 * 1024;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const loopbackAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 16,
  maxFreeSockets: 4,
});

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error("HTTP request aborted"),
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason instanceof Error ? signal.reason : new Error("HTTP request aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function sendLoopbackRequest(
  url: string,
  opts: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    headersTimeoutMs: number;
    bodyTimeoutMs: number;
    signal?: AbortSignal;
  },
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(
        opts.signal.reason instanceof Error
          ? opts.signal.reason
          : new Error("HTTP request aborted"),
      );
      return;
    }

    let settled = false;
    const req = http.request(url, {
      agent: loopbackAgent,
      method: opts.method,
      headers: {
        "user-agent": USER_AGENT,
        ...opts.headers,
        ...(opts.body !== undefined ? { "content-length": Buffer.byteLength(opts.body) } : {}),
      },
    });

    const headersTimer = setTimeout(() => {
      req.destroy(new Error(`HTTP headers timeout after ${opts.headersTimeoutMs}ms`));
    }, opts.headersTimeoutMs);

    const onAbort = (): void => {
      const reason =
        opts.signal?.reason instanceof Error
          ? opts.signal.reason
          : new Error("HTTP request aborted");
      req.destroy(reason);
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(headersTimer);
      opts.signal?.removeEventListener("abort", onAbort);
    };

    req.once("response", (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(headersTimer);
      if (opts.bodyTimeoutMs > 0) {
        res.setTimeout(opts.bodyTimeoutMs, () => {
          res.destroy(new Error(`HTTP body timeout after ${opts.bodyTimeoutMs}ms`));
        });
      }
      const onResAbort = (): void => {
        const reason =
          opts.signal?.reason instanceof Error
            ? opts.signal.reason
            : new Error("HTTP request aborted");
        res.destroy(reason);
      };
      opts.signal?.removeEventListener("abort", onAbort);
      opts.signal?.addEventListener("abort", onResAbort, { once: true });
      const detachResAbort = (): void => {
        opts.signal?.removeEventListener("abort", onResAbort);
      };
      res.once("end", detachResAbort);
      res.once("close", detachResAbort);
      resolve(res);
    });

    req.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    if (opts.body !== undefined) req.end(opts.body);
    else req.end();
  });
}

async function consumeResponseText(
  res: http.IncomingMessage,
  maxBytes: number,
  clearDeadline: () => void,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += data.length;
      if (total > maxBytes) {
        res.destroy();
        throw new Error(`Response body exceeds ${maxBytes} byte limit`);
      }
      chunks.push(data);
    }
    if (total === 0) return "";
    const buffer = chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, total);
    return buffer.toString("utf8");
  } finally {
    clearDeadline();
  }
}

const daemonFetch: SashClientFetch = async (url, init) => {
  const method = (init.method ?? "GET").toUpperCase();
  const attempts = init.attempts ?? 1;
  const deadlineMs = positiveTimeout(init.timeoutMs, 60_000, "deadlineMs");
  const headersTimeoutMs = positiveTimeout(init.timeoutMs, 30_000, "headersTimeoutMs");
  const deadline = new AbortController();
  const signal = init.signal ? AbortSignal.any([deadline.signal, init.signal]) : deadline.signal;
  const deadlineTimer = setTimeout(() => {
    deadline.abort(new RequestDeadlineError(deadlineMs));
  }, deadlineMs);
  let settled = false;
  let responseReturned = false;
  const clearDeadline = (): void => {
    if (!settled) {
      settled = true;
      clearTimeout(deadlineTimer);
    }
  };

  let lastErr: unknown;
  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const res = await sendLoopbackRequest(url, {
          method,
          headers: init.headers ?? {},
          ...(init.body !== undefined ? { body: init.body } : {}),
          headersTimeoutMs,
          bodyTimeoutMs: 30_000,
          signal,
        });
        const status = res.statusCode ?? 0;
        if (RETRYABLE_STATUS.has(status) && attempt < attempts) {
          res.resume();
          throw new Error(`HTTP ${status}`);
        }
        responseReturned = true;
        return {
          status,
          text: () =>
            consumeResponseText(
              res,
              status >= 200 && status < 300 ? DAEMON_SUCCESS_BODY_LIMIT : ERROR_BODY_LIMIT,
              clearDeadline,
            ),
        };
      } catch (err) {
        lastErr = err;
        if (signal.aborted || attempt === attempts) break;
        await sleepWithSignal(
          Math.min(4_000, 300 * 2 ** (attempt - 1)) + Math.random() * 200,
          signal,
        );
        if (signal.aborted) break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  } finally {
    if (!responseReturned) clearDeadline();
  }
};

const rawDaemonEventFetch: SashEventFetch = async (url, init) => {
  const res = await sendLoopbackRequest(url, {
    method: "GET",
    headers: init.headers ?? {},
    headersTimeoutMs: 8000,
    bodyTimeoutMs: 25_000,
    signal: init.signal,
  });
  res.on("error", () => undefined);
  return {
    status: res.statusCode ?? 0,
    contentType: String(res.headers["content-type"] ?? ""),
    body: res as AsyncIterable<Uint8Array>,
  };
};

export type SashDaemonClient = SashClient;

export function createDaemonClient(port: number, secret: string): SashDaemonClient {
  const trimmed = (secret || "").trim();
  return new SashClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token: () => trimmed,
    fetchFn: daemonFetch,
    eventFetchFn: rawDaemonEventFetch,
  });
}
