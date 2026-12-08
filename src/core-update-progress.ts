import { setTimeout as delay } from "node:timers/promises";
import type { CoreUpdateResponse } from "./contracts.js";
import type { SashDaemonClient } from "./sash-client-node.js";

export type CoreUpdateStage =
  | "checking"
  | "resolving"
  | "downloading"
  | "extracting"
  | "validating"
  | "waiting"
  | "installing";

export interface CoreUpdateProgress {
  stage: CoreUpdateStage;
  startedAt: string;
  target: string | null;
  downloading: boolean;
  downloaded: number;
  total: number | null;
  note?: string;
}

export interface CoreUpdateProgressPrinter {
  onProgress(progress: CoreUpdateProgress): void;
  settle(): void;
}

const STAGE_TEXT: Record<CoreUpdateStage, string> = {
  checking: "Checking Installation",
  resolving: "Checking Release",
  downloading: "Downloading",
  extracting: "Extracting",
  validating: "Checking Configuration",
  waiting: "Waiting for Other Operations",
  installing: "Installing and Checking Core",
};

export function coreUpdateProgressText(progress: CoreUpdateProgress): string {
  const target = progress.target ? ` · ${progress.target}` : "";
  const bytes = progress.downloading
    ? ` · ${(progress.downloaded / 1048576).toFixed(1)}${progress.total ? ` / ${(progress.total / 1048576).toFixed(1)}` : ""} MiB`
    : "";
  const note = progress.note ? ` · ${progress.note}` : "";
  return `${STAGE_TEXT[progress.stage]}${target}${bytes}${note}`;
}

export async function withCoreUpdateProgress<T>(
  client: Pick<SashDaemonClient, "coreUpdateProgress">,
  operation: Promise<T>,
  onProgress: (progress: CoreUpdateProgress) => void,
): Promise<T> {
  const controller = new AbortController();
  const watching = (async () => {
    while (!controller.signal.aborted) {
      try {
        await delay(500, undefined, { signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) return;
        throw error;
      }
      try {
        const progress = await client.coreUpdateProgress();
        if (!controller.signal.aborted && progress) onProgress(progress);
      } catch {}
    }
  })();
  try {
    return await operation;
  } finally {
    controller.abort();
    await watching;
  }
}

export async function updateCoreWithProgress(
  client: Pick<SashDaemonClient, "updateCore" | "coreUpdateProgress">,
  version?: string,
  printer?: CoreUpdateProgressPrinter,
  signal?: AbortSignal,
): Promise<CoreUpdateResponse> {
  const operation = client.updateCore(version, { ...(signal ? { signal } : {}) });
  if (!printer) return operation;
  return withCoreUpdateProgress(client, operation, printer.onProgress);
}
