export type TunStack = "mixed" | "system" | "gvisor";

export interface TunSettings {
  enable: boolean;
  stack: TunStack;
  autoRoute: boolean;
  strictRoute: boolean;
  dnsHijack: string[];
  device?: string;
  routeExcludeAddress: string[];
}

export interface TunSettingsPatch {
  enable?: boolean;
  stack?: TunStack;
  autoRoute?: boolean;
  strictRoute?: boolean;
  dnsHijack?: string[];
  device?: string | null;
  routeExcludeAddress?: string[];
}

export function defaultTunSettings(): TunSettings {
  return {
    enable: false,
    stack: "mixed",
    autoRoute: true,
    strictRoute: false,
    dnsHijack: ["any:53", "tcp://any:53"],
    routeExcludeAddress: [],
  };
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export function sameTunSettings(left: TunSettings, right: TunSettings): boolean {
  return (
    left.enable === right.enable &&
    left.stack === right.stack &&
    left.autoRoute === right.autoRoute &&
    left.strictRoute === right.strictRoute &&
    left.device === right.device &&
    sameStringArray(left.dnsHijack, right.dnsHijack) &&
    sameStringArray(left.routeExcludeAddress, right.routeExcludeAddress)
  );
}

export function disabledTun(tun: TunSettings): TunSettings {
  return { ...tun, enable: false };
}

// Disabled TUN fields never reach the generated configuration, so they cannot
// require a restart; both sides project to the canonical disabled shape.
export function effectiveTunSettings(tun: TunSettings): TunSettings {
  return tun.enable ? tun : defaultTunSettings();
}

export function sameEffectiveTunSettings(left: TunSettings, right: TunSettings): boolean {
  return sameTunSettings(effectiveTunSettings(left), effectiveTunSettings(right));
}

export function applyTunPatch(base: TunSettings, patch: TunSettingsPatch): TunSettings {
  const hasDevicePatch = Object.hasOwn(patch, "device");
  const { device, ...fields } = patch;
  const merged: TunSettings = { ...base, ...fields };
  if (device === null) delete merged.device;
  else if (hasDevicePatch) merged.device = device;
  return merged;
}
