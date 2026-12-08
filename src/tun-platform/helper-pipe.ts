import net from "node:net";
import { isPlainObject } from "../json-shape.js";

export const HELPER_PIPE = "\\\\.\\pipe\\sash-tun";
/** Bumped together with protocolVersion in helper/server.go. */
export const HELPER_PROTOCOL = 2;

export interface HelperGuard {
  active: boolean;
  device?: string;
  interfaceIndex?: number;
}

export interface HelperReply {
  ok: boolean;
  protocol: number;
  home: string;
  running: boolean;
  pid?: number;
  guard?: HelperGuard;
  error?: string;
}

function parseHelperGuard(value: unknown): HelperGuard {
  if (!isPlainObject(value) || typeof value.active !== "boolean") {
    throw new Error("Invalid helper guard");
  }
  const guard: HelperGuard = { active: value.active };
  if (value.device !== undefined) {
    if (typeof value.device !== "string") throw new Error("Invalid helper guard device");
    guard.device = value.device;
  }
  if (value.interfaceIndex !== undefined) {
    if (
      typeof value.interfaceIndex !== "number" ||
      !Number.isSafeInteger(value.interfaceIndex) ||
      value.interfaceIndex < 0
    ) {
      throw new Error("Invalid helper guard interfaceIndex");
    }
    guard.interfaceIndex = value.interfaceIndex;
  }
  return guard;
}

function parseHelperReply(value: unknown): HelperReply {
  if (
    !isPlainObject(value) ||
    typeof value.ok !== "boolean" ||
    typeof value.protocol !== "number" ||
    !Number.isSafeInteger(value.protocol) ||
    typeof value.home !== "string" ||
    typeof value.running !== "boolean"
  ) {
    throw new Error("Invalid helper reply");
  }
  const reply: HelperReply = {
    ok: value.ok,
    protocol: value.protocol,
    home: value.home,
    running: value.running,
  };
  if (value.pid !== undefined) {
    if (typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 0) {
      throw new Error("Invalid helper pid");
    }
    reply.pid = value.pid;
  }
  if (value.guard !== undefined) reply.guard = parseHelperGuard(value.guard);
  if (value.error !== undefined) {
    if (typeof value.error !== "string") throw new Error("Invalid helper error");
    reply.error = value.error;
  }
  return reply;
}

export function helperGuardUnsupportedWarning(reply: HelperReply): string | null {
  if (reply.protocol >= HELPER_PROTOCOL) return null;
  return `the TUN service speaks protocol ${reply.protocol} and cannot run the TUN kill switch; reinstall it: sash tun helper install`;
}

export type HelperOp = "status" | "start" | "stop" | "unguard";
export interface HelperStartOptions {
  guard?: boolean;
  device?: string;
}
export type HelperRequest = (
  op: HelperOp,
  timeoutMs: number,
  start?: HelperStartOptions,
) => Promise<HelperReply>;

/** One request line per connection, answered by one reply line. */
export function requestHelper(
  op: HelperOp,
  timeoutMs: number,
  options: { pipe?: string; start?: HelperStartOptions } = {},
): Promise<HelperReply> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: options.pipe ?? HELPER_PIPE });
    let buffer = "";
    const timer = setTimeout(
      () => socket.destroy(new Error(`TUN helper did not answer ${op} within ${timeoutMs}ms`)),
      timeoutMs,
    );
    socket.setEncoding("utf8");
    socket.once("connect", () => {
      const request: Record<string, unknown> = { op };
      if (op === "start" && options.start) {
        if (options.start.guard) request.guard = true;
        if (options.start.device) request.device = options.start.device;
      }
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) {
        if (buffer.length > 64 * 1024) socket.destroy(new Error("TUN helper reply is too large"));
        return;
      }
      clearTimeout(timer);
      socket.end();
      try {
        resolve(parseHelperReply(JSON.parse(buffer.slice(0, newline))));
      } catch {
        reject(new Error("TUN helper sent an invalid reply"));
      }
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("TUN helper closed the connection without replying"));
    });
  });
}
