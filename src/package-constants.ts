import fs from "node:fs";
import path from "node:path";

export const SASH_PACKAGE_NAME = "@astralyn/sash";
export const SASH_CLI_ENTRY = "dist/cli.js";

export function currentPackageRoot(): string {
  return path.resolve(import.meta.dirname, "..");
}

export function readSashPackageVersion(root = currentPackageRoot()): string {
  try {
    const raw = fs.readFileSync(path.join(root, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}
