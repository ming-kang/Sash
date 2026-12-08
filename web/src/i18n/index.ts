import { computed } from "vue";
import { createI18n } from "vue-i18n";
import { type Messages, zh } from "./zh.js";

export type Locale = "zh" | "en";

const STORAGE_KEY = "sash.locale";

const hasDOM = typeof window !== "undefined" && typeof document !== "undefined";

function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh") return saved;
  } catch {}
  return "zh";
}

export const initialLocale: Locale = detectLocale();
const loadedLocales = new Set<Locale>(["zh"]);
let localeRequest = 0;

export const i18n = createI18n<[Messages], Locale, false>({
  legacy: false,
  locale: "zh",
  fallbackLocale: "zh",
  missingWarn: false,
  fallbackWarn: false,
  messages: { zh } as Record<Locale, Messages>,
});

export const locale = computed<Locale>({
  get: () => i18n.global.locale.value as Locale,
  set: (value) => {
    i18n.global.locale.value = value;
  },
});

async function ensureLocaleMessages(target: Locale): Promise<void> {
  if (loadedLocales.has(target)) return;
  if (target === "en") {
    const { en } = await import("./en.js");
    i18n.global.setLocaleMessage("en", en);
    loadedLocales.add("en");
  }
}

function applyLocale(next: Locale): void {
  locale.value = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  if (hasDOM) {
    document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
  }
}

export async function setLocale(next: Locale): Promise<void> {
  const request = ++localeRequest;
  if (loadedLocales.has(next)) {
    applyLocale(next);
    return;
  }
  await ensureLocaleMessages(next);
  if (request !== localeRequest) return;
  applyLocale(next);
}

if (hasDOM) {
  document.documentElement.lang = initialLocale === "zh" ? "zh-CN" : "en";
}

// Single-brace `{name}` interpolation is vue-i18n's default format, so the
// existing dictionaries and all `t(path, params)` call sites keep working.
export function t(path: string, params?: Record<string, string | number>): string {
  return params === undefined
    ? i18n.global.t(path)
    : i18n.global.t(path, params as Record<string, unknown>);
}
