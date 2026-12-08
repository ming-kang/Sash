import { z } from "zod";
import { defaultTunSettings, type TunSettings } from "./tun-model.js";
import { isCidr } from "./tun-parse.js";

export {
  applyTunPatch,
  defaultTunSettings,
  disabledTun,
  effectiveTunSettings,
  sameEffectiveTunSettings,
  sameTunSettings,
  type TunSettings,
  type TunSettingsPatch,
  type TunStack,
} from "./tun-model.js";
export { parseStoredTunSettings, validateTunSettings } from "./tun-parse.js";

const tunFields = z.strictObject({
  enable: z.boolean(),
  stack: z.enum(["mixed", "system", "gvisor"]),
  autoRoute: z.boolean(),
  strictRoute: z.boolean(),
  dnsHijack: z.array(z.string().min(1).max(256).regex(/^\S+$/)).max(32),
  device: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w.-]+$/)
    .refine((name) => process.platform !== "darwin" || /^utun\d+$/.test(name), "Use utunN on macOS")
    .optional(),
  routeExcludeAddress: z.array(z.string().refine(isCidr, "Expected an IP CIDR")).max(256),
});

export const tunSettingsPatchSchema = tunFields.partial().extend({
  // null removes a previously configured interface name.
  device: tunFields.shape.device.nullable(),
});

export const tunSettingsSchema = tunFields.partial().transform((value): TunSettings => {
  const { device, ...rest } = value;
  return { ...defaultTunSettings(), ...rest, ...(typeof device === "string" ? { device } : {}) };
});
