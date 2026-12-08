import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type TsdownPlugin } from "tsdown";

const REQUIRE_BANNER =
  'import { createRequire as __sashCreateRequire } from "node:module"; const require = __sashCreateRequire(import.meta.url);';

// A bundle cannot enable the V8 compile cache for itself: the module graph
// compiles before any module body runs. Best-effort; the CLI must start without it.
const launchers: Record<string, string> = {
  "cli.bundle": "cli.js",
  "daemon-entry.bundle": "daemon-entry.js",
  "autostart-entry.bundle": "autostart-entry.js",
};

interface BundledPackage {
  name: string;
  version: string;
  license: string;
  text: string;
}

function bundledPackages(moduleIds: readonly string[]): BundledPackage[] {
  const seen = new Set<string>();
  const packages: BundledPackage[] = [];
  for (const raw of moduleIds) {
    const id = raw.startsWith("file:") ? fileURLToPath(raw) : raw.split("?")[0];
    const matches = [...id.matchAll(/node_modules[/\\]((?:@[^/\\]+[/\\])?[^/\\]+)/g)];
    const last = matches.at(-1);
    const name = last?.[1];
    if (!last || name === undefined || name.startsWith(".") || !fs.existsSync(id)) continue;
    const dir = id.slice(0, last.index) + `node_modules/${name}`;
    if (seen.has(dir)) continue;
    seen.add(dir);
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
        license?: string;
      };
      const licenseFile = fs
        .readdirSync(dir)
        .find((file) => /^licen[cs]e[.-]/i.test(file) || /^licen[cs]e$/i.test(file));
      const text = licenseFile
        ? fs.readFileSync(path.join(dir, licenseFile), "utf8").trim()
        : "";
      packages.push({
        name: manifest.name ?? name,
        version: manifest.version ?? "",
        license: manifest.license ?? "",
        text,
      });
    } catch {
      continue;
    }
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

function licenseDocument(packages: BundledPackage[]): string {
  const sections = packages.map(
    (pkg) => `## ${pkg.name} - ${pkg.version} (${pkg.license})${pkg.text ? `\n\n${pkg.text}` : ""}`,
  );
  return `# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n${sections.join("\n\n")}\n`;
}

function sashDist(): TsdownPlugin {
  return {
    name: "sash-dist",
    generateBundle(_options, bundle) {
      const allModuleIds = Object.values(bundle).flatMap((file) =>
        file.type === "chunk" ? Object.keys(file.modules) : [],
      );
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk" || !file.isEntry || !file.fileName.endsWith(".js"))
          continue;
        const base = file.fileName.replace(/\.js$/, "");
        const notices = licenseDocument(bundledPackages(allModuleIds));
        this.emitFile({
          type: "asset",
          fileName: `${base}.LICENSE.md`,
          source: notices,
        });
        file.code += `\n/*\n${notices.replaceAll("*/", "* /")}\n*/\n`;
        const launcher = launchers[base];
        if (launcher) {
          this.emitFile({
            type: "asset",
            fileName: launcher,
            source: `#!/usr/bin/env node\nimport { enableCompileCache } from "node:module";\ntry {\n  enableCompileCache();\n} catch {}\nawait import("./${file.fileName}");\n`,
          });
        }
      }
    },
  };
}

const entries: Array<{ name: string; source: string; onlyBundle: string[] }> = [
  {
    name: "cli.bundle",
    source: "src/cli.ts",
    onlyBundle: ["commander", "pend", "semver", "undici", "yauzl"],
  },
  {
    name: "daemon-entry.bundle",
    source: "src/daemon/entry.ts",
    onlyBundle: ["pend", "semver", "undici", "yaml", "yauzl", "zod"],
  },
  { name: "autostart-entry.bundle", source: "src/autostart/entry.ts", onlyBundle: [] },
  { name: "webui", source: "src/webui.ts", onlyBundle: [] },
  { name: "profile-worker", source: "src/profile-worker.ts", onlyBundle: ["yaml"] },
  { name: "sash-installation", source: "src/sash-installation.ts", onlyBundle: [] },
];

// Each entry is a self-contained single-input build so per-entry license files
// reflect that entry's dependency graph; cli.bundle splits lazy command chunks
// in dist/ so fast commands never parse doctor/update/profile dependencies.
export default entries.map(({ name, source, onlyBundle }) => {
  const splitCli = name === "cli.bundle";
  return defineConfig({
    entry: { [name]: source },
    platform: "node",
    format: "es",
    target: "node24",
    outDir: "dist",
    minify: true,
    sourcemap: false,
    clean: false,
    bin: false,
    dts: false,
    checks: { bundlerTimings: false },
    deps: {
      onlyBundle,
    },
    banner: { js: REQUIRE_BANNER },
    outExtensions: () => ({ js: ".js" }),
    outputOptions: splitCli
      ? { codeSplitting: true, chunkFileNames: "cli-[name]-[hash].js" }
      : { codeSplitting: false },
    plugins: [sashDist()],
  });
});
