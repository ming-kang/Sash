import { locale, t } from "../i18n/index.js";

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const scale = 1024;
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(scale)), units.length - 1);
  const value = bytes / scale ** unitIndex;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

/** Groups thousands for counts such as "1,234 rules"; ports and versions stay unformatted. */
export function formatCount(count: number): string {
  return count.toLocaleString(locale.value === "zh" ? "zh-CN" : "en-US");
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

/** Uptime as HH:MM:SS, day-prefixed past 24 hours. */
export function formatUptime(startIso: string | undefined, now = Date.now()): string {
  const start = startIso ? new Date(startIso).getTime() : Number.NaN;
  if (!Number.isFinite(start)) return "--:--:--";
  const secs = Math.max(0, Math.floor((now - start) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(Math.floor(secs / 3600) % 24)}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}`;
  const days = Math.floor(secs / 86400);
  return days > 0 ? `${days}d ${time}` : time;
}

export function formatTime(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatAgo(iso: string): string {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return "-";
  const mins = Math.floor(Math.max(0, Date.now() - ms) / 60000);
  if (mins < 1) return t("format.justNow");
  if (mins < 60) return t("format.minutesAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("format.hoursAgo", { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("format.daysAgo", { n: days });
  const months = Math.floor(days / 30);
  if (months < 12) return t("format.monthsAgo", { n: months });
  const years = Math.floor(months / 12);
  return t("format.yearsAgo", { n: years });
}

export function formatDate(epochSec: number): string {
  const date = new Date(epochSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const LEADING_FLAG = /^\s*([\u{1F1E6}-\u{1F1FF}]{2})\s*/u;
const REGION_FLAG_CACHE_MAX = 1024;
const regionFlagCache = new Map<string, { region: string; label: string }>();

/**
 * Splits a leading flag emoji into its region code. Windows Chromium has no flag glyphs and
 * draws bare letters, so cards render the code themselves for the same look in every engine.
 */
export function splitRegionFlag(name: string): { region: string; label: string } {
  const cached = regionFlagCache.get(name);
  if (cached) return cached;
  const match = LEADING_FLAG.exec(name);
  const label = match ? name.slice(match[0].length) : "";
  const parsed =
    !match?.[1] || !label
      ? { region: "", label: name }
      : {
          region: Array.from(match[1], (symbol) =>
            String.fromCharCode((symbol.codePointAt(0) ?? 0x1f1e6) - 0x1f1e6 + 65),
          ).join(""),
          label,
        };
  if (regionFlagCache.size >= REGION_FLAG_CACHE_MAX) regionFlagCache.clear();
  regionFlagCache.set(name, parsed);
  return parsed;
}

export function delayLevel(delay: number): "good" | "mid" | "bad" {
  if (delay <= 0) return "bad";
  if (delay < 300) return "good";
  if (delay < 800) return "mid";
  return "bad";
}
