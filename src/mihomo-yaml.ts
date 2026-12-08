import YAML from "yaml";
import { mapping } from "./json-shape.js";
import { PROFILE_DOWNLOAD_SIZE_LIMIT } from "./profile-index.js";
import type { SashSettings } from "./settings.js";
import { enforceTunConfiguration, tunDisabledDocument } from "./tun-config.js";

export interface GeneratedConfig {
  yaml: string;
  proxyCount: number;
  source: "subscription" | "default";
  warnings?: string[];
}

export interface GeoxMirrorSet {
  geoip: string;
  geosite: string;
  mmdb: string;
  asn: string;
}

function geoxMirrorSet(mirror: string): GeoxMirrorSet {
  const asset = (name: string): string =>
    `${mirror}https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/${name}`;
  return {
    geoip: asset("geoip.dat"),
    geosite: asset("geosite.dat"),
    mmdb: asset("country.mmdb"),
    asn: asset("GeoLite2-ASN.mmdb"),
  };
}

const GHFAST_TOP = geoxMirrorSet("https://ghfast.top/");
const GH_PROXY = geoxMirrorSet("https://gh-proxy.com/");
export const GEOX_MIRROR_SETS = [GHFAST_TOP, GH_PROXY] as const;

export function buildDefaultConfig(): Record<string, unknown> {
  return {
    mode: "rule",
    "log-level": "info",
    ipv6: true,
    proxies: [],
    "proxy-groups": [{ name: "PROXY", type: "select", proxies: ["DIRECT"] }],
    rules: ["MATCH,PROXY"],
  };
}

export function asCoreConfigDocument(doc: unknown): Record<string, unknown> {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new Error(
      "Subscription content is not a core configuration document; " +
        "request a core-format YAML subscription from the provider.",
    );
  }
  return doc as Record<string, unknown>;
}

export function parseProfileText(text: string): Record<string, unknown> {
  if (!text.trim() || Buffer.byteLength(text) > PROFILE_DOWNLOAD_SIZE_LIMIT) {
    throw new Error("Profile content must be non-empty and no larger than 8 MiB");
  }
  return asCoreConfigDocument(YAML.parse(text));
}

export function tunDisabledGeneratedConfig(generated: GeneratedConfig): GeneratedConfig {
  const document = asCoreConfigDocument(YAML.parse(generated.yaml));
  return {
    ...generated,
    yaml: YAML.stringify(tunDisabledDocument(document), { indent: 2 }),
  };
}

const MANAGED_KEYS = new Set([
  "mixed-port",
  "port",
  "socks-port",
  "redir-port",
  "tproxy-port",
  "authentication",
  "external-controller",
  "external-controller-tls",
  "external-controller-unix",
  "external-controller-pipe",
  "external-ui",
  "external-ui-url",
  "external-ui-name",
  "secret",
  "tun",
  "tunnels",
  "allow-lan",
]);

export function stripManagedKeys(base: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(base).filter(([key]) => !MANAGED_KEYS.has(key)));
}

function groupNames(groups: Array<Record<string, unknown>>): string[] {
  return groups.flatMap((group) => (typeof group.name === "string" ? [group.name] : []));
}

function preferredGlobalTarget(
  config: Record<string, unknown>,
  groups: Array<Record<string, unknown>>,
): string | undefined {
  const names = groupNames(groups);
  const rules = Array.isArray(config.rules) ? config.rules : [];
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index];
    if (typeof rule !== "string") continue;
    const match = /^\s*MATCH\s*,\s*([^,\s]+)/i.exec(rule);
    if (match?.[1] && names.includes(match[1])) return match[1];
  }
  const selector = groups.find(
    (group) => typeof group.name === "string" && String(group.type).toLowerCase() === "select",
  )?.name;
  return typeof selector === "string" ? selector : names[0];
}

export function ensureGlobalGroup(config: Record<string, unknown>): void {
  if (config["proxy-groups"] === undefined) config["proxy-groups"] = [];
  const value = config["proxy-groups"];
  if (!Array.isArray(value)) return;
  const groups = value.filter(mapping);
  if (groups.some((group) => group.name === "GLOBAL")) return;
  const names = groupNames(groups);
  const preferred = preferredGlobalTarget(config, groups);
  const ordered = preferred ? [preferred, ...names.filter((name) => name !== preferred)] : names;
  value.push({
    name: "GLOBAL",
    type: "select",
    proxies: ordered,
    "include-all": true,
    ...(preferred ? { "default-selected": preferred } : {}),
  });
}

export function overlayManagedKeys(
  base: Record<string, unknown>,
  settings: SashSettings,
  warnings: string[] = [],
): Record<string, unknown> {
  const out = stripManagedKeys(base);
  if (Array.isArray(out["proxy-groups"])) {
    out["proxy-groups"] = out["proxy-groups"].map((group) =>
      mapping(group) ? { ...group } : group,
    );
  }
  out["mixed-port"] = settings.mixedPort;
  out["allow-lan"] = settings.allowLan;
  out["external-controller"] = settings.controller;
  out.secret = settings.secret;
  out.tun = base.tun;
  ensureGlobalGroup(out);
  enforceTunConfiguration(out, settings.tun, warnings);
  return out;
}

export function countProxies(document: Record<string, unknown>): number {
  const proxies = document.proxies;
  return Array.isArray(proxies) ? proxies.length : 0;
}

export function renderConfigWithDocument(
  base: Record<string, unknown>,
  settings: SashSettings,
  source: GeneratedConfig["source"],
): { generated: GeneratedConfig; merged: Record<string, unknown> } {
  const warnings: string[] = [];
  const merged = overlayManagedKeys(base, settings, warnings);
  const generated: GeneratedConfig = {
    yaml: YAML.stringify(merged, { indent: 2 }),
    proxyCount: countProxies(merged),
    source,
    ...(warnings.length ? { warnings } : {}),
  };
  return { generated, merged };
}

export function renderConfig(
  base: Record<string, unknown>,
  settings: SashSettings,
  source: GeneratedConfig["source"],
): GeneratedConfig {
  return renderConfigWithDocument(base, settings, source).generated;
}
