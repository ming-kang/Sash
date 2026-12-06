import { once } from "node:events";
import { cliOutputSignal, commandOutput } from "../cli-output.js";
import { withErrorPresentation } from "../error-utils.js";
import { log } from "../log.js";
import { followLogFile, readLogTail } from "../log-follow.js";
import { sashLayout } from "../paths.js";

export interface LogsOptions {
  lines?: number;
  follow?: boolean;
  errors?: boolean;
  daemon?: boolean;
  startup?: boolean;
  json?: boolean;
}

type LogSource = "core" | "core-errors" | "daemon" | "daemon-errors" | "startup";

function validateLogOptions(opts: LogsOptions): void {
  if (opts.startup && (opts.daemon || opts.errors)) {
    throw withErrorPresentation(
      new Error("--startup cannot be combined with --daemon or --errors"),
      {
        message: "--startup cannot be combined with --daemon or --errors.",
        advice: "Use sash logs --startup to read login startup logs.",
      },
    );
  }
}

function logTarget(
  layout: ReturnType<typeof sashLayout>,
  opts: LogsOptions,
): { file: string; source: LogSource } {
  if (opts.startup) return { file: layout.sashLogFile, source: "startup" };
  if (opts.daemon) {
    return opts.errors
      ? { file: layout.daemonErrLogFile, source: "daemon-errors" }
      : { file: layout.daemonLogFile, source: "daemon" };
  }
  return opts.errors
    ? { file: layout.coreErrLogFile, source: "core-errors" }
    : { file: layout.coreLogFile, source: "core" };
}

export async function runLogs(opts: LogsOptions = {}): Promise<void> {
  if (opts.json) {
    await commandOutput(
      true,
      () => {
        validateLogOptions(opts);
        if (opts.follow) throw new Error("--json cannot be combined with --follow");
        const { file, source } = logTarget(sashLayout(), opts);
        const { lines } = readLogTail(file, opts.lines ?? 50);
        return { source, file, lines };
      },
      () => {},
    );
    return;
  }

  validateLogOptions(opts);
  const layout = sashLayout();
  const { file } = logTarget(layout, opts);
  const { lines, cursor } = readLogTail(file, opts.lines ?? 50);
  if (cursor.identity === null) {
    const source = opts.startup ? "login startup" : opts.daemon ? "Sash" : "Core";
    log.info(
      opts.follow
        ? `Waiting for ${source} logs. Press Ctrl+C to stop.`
        : `No ${source} log file yet.`,
    );
    log.table([["Path", file]]);
    if (!opts.follow) return;
  } else {
    if (lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
  }

  if (!opts.follow) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, cliOutputSignal]);
  const stop = (): void => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await followLogFile(file, {
      cursor,
      signal,
      onChunk: async (chunk) => {
        if (process.stdout.write(chunk)) return;
        try {
          await once(process.stdout, "drain", { signal });
        } catch (error) {
          if (!signal.aborted) throw error;
        }
      },
    });
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}
