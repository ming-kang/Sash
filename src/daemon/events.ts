import type { IncomingMessage, ServerResponse } from "node:http";
import type { DaemonEvent } from "../sash-events.js";
import type { DaemonContext } from "./context.js";
import { sendError } from "./http.js";
import { readDaemonStatus } from "./status.js";

export function createEventObserver(context: () => DaemonContext) {
  let nextAutostartInspection = 0;
  return async () => {
    const ctx = context();
    if (Date.now() >= nextAutostartInspection) {
      nextAutostartInspection = Date.now() + 30_000;
      void ctx.autostart.inspect().catch(() => undefined);
    }
    const [tun, status] = await Promise.all([
      ctx.tun.helperStatus().catch(() => undefined),
      readDaemonStatus(ctx),
    ]);
    return { status, autostart: ctx.autostart.current(), tun };
  };
}

interface Subscriber {
  send(event: DaemonEvent, frame: string): void;
  close(): void;
  sequence: number;
}

export class DaemonEvents {
  private readonly subscribers = new Set<Subscriber>();
  private sampleTimer: ReturnType<typeof setInterval> | undefined;
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private reading = false;
  private pending = false;
  private dirty = false;
  private closed = false;
  private sequence = 0;
  private lastText = "";
  private lastEvent: DaemonEvent | undefined;
  private lastFrame = "";

  constructor(
    private readonly read: () => Promise<Pick<DaemonEvent, "status" | "autostart" | "tun">>,
    private readonly sampleMs = 5000,
  ) {}

  get size(): number {
    return this.subscribers.size;
  }

  subscribe(send: Subscriber["send"], close: Subscriber["close"]): () => void {
    if (this.closed) throw new Error("Daemon events are closed");
    const subscriber: Subscriber = { send, close, sequence: -1 };
    this.subscribers.add(subscriber);
    this.sampleTimer ??= setInterval(() => this.schedule(), this.sampleMs);
    this.sampleTimer.unref();
    this.schedule();
    return () => {
      this.subscribers.delete(subscriber);
      if (this.subscribers.size === 0) this.clearTimers();
    };
  }

  notify(): void {
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.subscribers.size === 0) return;
    this.pending = true;
    if (this.reading || this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      void this.publish();
    }, 40);
    this.notifyTimer.unref();
  }

  private async publish(): Promise<void> {
    this.reading = true;
    this.pending = false;
    const dirty = this.dirty;
    this.dirty = false;
    try {
      const snapshot = await this.read();
      if (this.closed || this.subscribers.size === 0) return;
      const text = JSON.stringify(snapshot);
      if (dirty || text !== this.lastText || !this.lastEvent) {
        this.lastText = text;
        const sequence = ++this.sequence;
        this.lastEvent = { schemaVersion: 1, sequence, ...snapshot };
        this.lastFrame = `event: status\ndata: {"schemaVersion":1,"sequence":${sequence},${text.slice(1)}\n\n`;
      }
      for (const subscriber of this.subscribers) {
        if (subscriber.sequence === this.lastEvent.sequence) continue;
        subscriber.sequence = this.lastEvent.sequence;
        try {
          subscriber.send(this.lastEvent, this.lastFrame);
        } catch {
          subscriber.close();
        }
      }
    } catch {
      for (const subscriber of this.subscribers) subscriber.close();
    } finally {
      this.reading = false;
      if (this.pending) this.schedule();
    }
  }

  private clearTimers(): void {
    clearInterval(this.sampleTimer);
    clearTimeout(this.notifyTimer);
    this.sampleTimer = undefined;
    this.notifyTimer = undefined;
    this.lastText = "";
    this.lastEvent = undefined;
    this.lastFrame = "";
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    for (const subscriber of this.subscribers) subscriber.close();
    this.subscribers.clear();
  }
}

const heartbeatClients = new Set<() => void>();
let sharedHeartbeat: ReturnType<typeof setInterval> | undefined;

function registerHeartbeat(beat: () => void): () => void {
  heartbeatClients.add(beat);
  if (!sharedHeartbeat) {
    sharedHeartbeat = setInterval(() => {
      for (const client of heartbeatClients) client();
    }, 10_000);
    sharedHeartbeat.unref();
  }
  return () => {
    heartbeatClients.delete(beat);
    if (heartbeatClients.size === 0 && sharedHeartbeat) {
      clearInterval(sharedHeartbeat);
      sharedHeartbeat = undefined;
    }
  };
}

export function streamDaemonEvents(
  ctx: DaemonContext,
  _req: IncomingMessage,
  res: ServerResponse,
): void {
  if (ctx.gate.isClosing || ctx.events.size >= 64) {
    sendError(res, 503, "shutting_down", "Sash event stream is unavailable; reconnect shortly");
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let blocked = false;
  let pending: string | undefined;
  let disposed = false;
  const send = (text: string): void => {
    if (disposed) return;
    if (blocked) {
      pending = text;
      return;
    }
    blocked = !res.write(text);
  };
  const onDrain = (): void => {
    blocked = false;
    const next = pending;
    pending = undefined;
    if (next) send(next);
  };
  res.on("drain", onDrain);
  const unsubscribe = ctx.events.subscribe(
    (_event, frame) => send(frame),
    () => res.destroy(),
  );
  const unregisterHeartbeat = registerHeartbeat(() => {
    if (!blocked) send(": heartbeat\n\n");
  });
  res.once("close", () => {
    disposed = true;
    pending = undefined;
    unregisterHeartbeat();
    res.off("drain", onDrain);
    unsubscribe();
  });
}
