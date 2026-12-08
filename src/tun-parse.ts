import { isIP } from "node:net";
import { isPlainObject } from "./json-shape.js";
import { defaultTunSettings, type TunSettings, type TunStack } from "./tun-model.js";

const TUN_KEYS = new Set([
  "enable",
  "stack",
  "autoRoute",
  "strictRoute",
  "dnsHijack",
  "device",
  "routeExcludeAddress",
]);

const TUN_STACKS = new Set<TunStack>(["mixed", "system", "gvisor"]);

export function isCidr(value: string): boolean {
  const match = /^([^/]+)\/(\d{1,3})$/.exec(value);
  if (!match?.[1] || !match[2]) return false;
  const family = isIP(match[1]);
  return family !== 0 && Number(match[2]) <= (family === 4 ? 32 : 128);
}

export function validateTunSettings(value: unknown): TunSettings {
  if (!isPlainObject(value)) throw new Error("TUN settings must be a plain object");
  for (const key of Object.keys(value)) {
    if (!TUN_KEYS.has(key)) throw new Error(`Unknown TUN setting: ${key}`);
  }
  const defaults = defaultTunSettings();
  let enable = defaults.enable;
  if (value.enable !== undefined) {
    if (typeof value.enable !== "boolean") throw new Error("tun.enable must be a boolean");
    enable = value.enable;
  }
  let stack = defaults.stack;
  if (value.stack !== undefined) {
    if (typeof value.stack !== "string" || !TUN_STACKS.has(value.stack as TunStack)) {
      throw new Error("tun.stack must be mixed, system or gvisor");
    }
    stack = value.stack as TunStack;
  }
  let autoRoute = defaults.autoRoute;
  if (value.autoRoute !== undefined) {
    if (typeof value.autoRoute !== "boolean") throw new Error("tun.autoRoute must be a boolean");
    autoRoute = value.autoRoute;
  }
  let strictRoute = defaults.strictRoute;
  if (value.strictRoute !== undefined) {
    if (typeof value.strictRoute !== "boolean")
      throw new Error("tun.strictRoute must be a boolean");
    strictRoute = value.strictRoute;
  }
  let dnsHijack = defaults.dnsHijack;
  if (value.dnsHijack !== undefined) {
    if (
      !Array.isArray(value.dnsHijack) ||
      value.dnsHijack.length > 32 ||
      value.dnsHijack.some(
        (entry) =>
          typeof entry !== "string" ||
          entry.length < 1 ||
          entry.length > 256 ||
          !/^\S+$/.test(entry),
      )
    ) {
      throw new Error("tun.dnsHijack contains an invalid entry");
    }
    dnsHijack = [...value.dnsHijack];
  }
  let device: string | undefined;
  if (value.device !== undefined) {
    if (
      typeof value.device !== "string" ||
      value.device.length < 1 ||
      value.device.length > 64 ||
      !/^[\w.-]+$/.test(value.device)
    ) {
      throw new Error("tun.device is invalid");
    }
    if (process.platform === "darwin" && !/^utun\d+$/.test(value.device)) {
      throw new Error("Use utunN on macOS");
    }
    device = value.device;
  }
  let routeExcludeAddress = defaults.routeExcludeAddress;
  if (value.routeExcludeAddress !== undefined) {
    if (
      !Array.isArray(value.routeExcludeAddress) ||
      value.routeExcludeAddress.length > 256 ||
      value.routeExcludeAddress.some((entry) => typeof entry !== "string" || !isCidr(entry))
    ) {
      throw new Error("Expected an IP CIDR");
    }
    routeExcludeAddress = [...value.routeExcludeAddress];
  }
  return {
    enable,
    stack,
    autoRoute,
    strictRoute,
    dnsHijack,
    ...(device !== undefined ? { device } : {}),
    routeExcludeAddress,
  };
}

export function parseStoredTunSettings(value: unknown): TunSettings {
  try {
    return validateTunSettings(value);
  } catch {
    return defaultTunSettings();
  }
}
