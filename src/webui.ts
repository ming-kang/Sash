import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_RUNTIME_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_UI = path.join(DEFAULT_RUNTIME_DIR, "ui");
const DEFAULT_DIST_INDEX = path.join(DEFAULT_DIST_UI, "index.html");
const DEFAULT_DEV_UI = path.join(path.dirname(DEFAULT_RUNTIME_DIR), "dist", "ui");
const DEFAULT_DEV_INDEX = path.join(DEFAULT_DEV_UI, "index.html");

export function resolveUiDir(runtimeDir?: string): string | null {
  if (runtimeDir === undefined) {
    if (fs.existsSync(DEFAULT_DIST_INDEX)) return DEFAULT_DIST_UI;
    if (fs.existsSync(DEFAULT_DEV_INDEX)) return DEFAULT_DEV_UI;
    return null;
  }

  const distUi = path.join(runtimeDir, "ui");
  if (fs.existsSync(path.join(distUi, "index.html"))) {
    return distUi;
  }

  const devUi = path.join(path.dirname(runtimeDir), "dist", "ui");
  if (fs.existsSync(path.join(devUi, "index.html"))) {
    return devUi;
  }

  return null;
}

export function uiInstalled(runtimeDir?: string): boolean {
  return resolveUiDir(runtimeDir) !== null;
}
