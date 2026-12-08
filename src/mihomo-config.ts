import { fetchWithRetry, readErrorSummary } from "./http.js";
import {
  PROFILE_DOWNLOAD_SIZE_LIMIT,
  parseSafeHttpUrl,
  type SubscriptionUserinfo,
} from "./profile-index.js";
import { inspectProfileOffThread } from "./profile-work.js";

export {
  asCoreConfigDocument,
  buildDefaultConfig,
  countProxies,
  ensureGlobalGroup,
  GEOX_MIRROR_SETS,
  type GeneratedConfig,
  type GeoxMirrorSet,
  overlayManagedKeys,
  renderConfig,
  stripManagedKeys,
  tunDisabledGeneratedConfig,
} from "./mihomo-yaml.js";
export {
  PROFILE_DOWNLOAD_SIZE_LIMIT,
  parseSafeHttpUrl,
  type SubscriptionUserinfo,
} from "./profile-index.js";

export interface SubscriptionFetch {
  yamlText: string;
  name?: string;
  subInfo?: SubscriptionUserinfo;
  homePage?: string;
  intervalHours?: number;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function parseSubscriptionUserinfo(
  header: string | undefined,
): SubscriptionUserinfo | undefined {
  if (!header) return undefined;
  const nums: Partial<Record<keyof SubscriptionUserinfo, number>> = {};
  const knownKeys = new Set(["upload", "download", "total", "expire"]);
  for (const pair of header.split(";")) {
    const [k, v] = pair.split("=", 2);
    const key = k?.trim() ?? "";
    if (!knownKeys.has(key)) continue;
    if (!v?.trim()) continue;
    const n = Number(v.trim());
    if (Number.isFinite(n) && n >= 0) nums[key as keyof SubscriptionUserinfo] = n;
  }
  if (nums.upload === undefined || nums.download === undefined || nums.total === undefined) {
    return undefined;
  }
  return {
    upload: nums.upload,
    download: nums.download,
    total: nums.total,
    ...(nums.expire !== undefined && nums.expire > 0 ? { expire: nums.expire } : {}),
  };
}

export function parseContentDispositionFilename(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const ext = header.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/);
  if (ext?.[1]) {
    try {
      const decoded = sanitizeFilename(decodeURIComponent(ext[1].trim()));
      if (decoded) return stripYamlExt(decoded);
    } catch {}
  }
  const plain = header.match(/filename\s*=\s*"?([^";]+)"?/);
  const value = plain?.[1] ? sanitizeFilename(plain[1]) : undefined;
  return value ? stripYamlExt(value) : undefined;
}

const C0_OR_DEL = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
  "g",
);

function sanitizeFilename(name: string): string {
  return name.replace(C0_OR_DEL, "").trim();
}

function stripYamlExt(name: string): string {
  return name.replace(/\.(ya?ml)$/i, "");
}

function parseIntervalHours(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const n = Number(header.trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

const MAX_SUBSCRIPTION_REDIRECTS = 5;
const PROFILE_FETCH_DEADLINE_MS = 30_000;

export function resolveSubscriptionRedirect(_initial: URL, current: URL, location: string): URL {
  const target = new URL(location, current);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(`Refusing subscription redirect to non-http(s) URL: ${target.href}`);
  }
  return target;
}

export async function fetchSubscriptionProfile(
  url: string,
  signal?: AbortSignal,
): Promise<SubscriptionFetch> {
  let initial: URL;
  try {
    initial = new URL(url);
  } catch {
    throw new Error(`Invalid subscription URL: ${url}`);
  }
  if (initial.protocol !== "https:" && initial.protocol !== "http:") {
    throw new Error(`Subscription URL must be http(s): ${url}`);
  }

  const deadlineAt = Date.now() + PROFILE_FETCH_DEADLINE_MS;
  let current = initial;
  let res: Awaited<ReturnType<typeof fetchWithRetry>>;
  for (let redirects = 0; ; redirects += 1) {
    const remainingDeadlineMs = deadlineAt - Date.now();
    if (remainingDeadlineMs <= 0) {
      throw new Error(`Subscription fetch deadline exceeded after ${PROFILE_FETCH_DEADLINE_MS}ms`);
    }
    res = await fetchWithRetry(current.href, {
      signal,
      attempts: 3,
      deadlineMs: remainingDeadlineMs,
      // v2board-style gateways only serve hysteria2/anytls nodes to a
      // clash-verge UA with a recent version; plainer clash UAs get a filtered set.
      headers: { "user-agent": "clash-verge/v2.5.10; mihomo; sash" },
    });
    if (res.statusCode < 300 || res.statusCode >= 400) break;
    const locationHeader = firstHeader(res.headers.location);
    await res.discard();
    if (!locationHeader) throw new Error(`Subscription fetch failed: HTTP ${res.statusCode}`);
    if (redirects >= MAX_SUBSCRIPTION_REDIRECTS) {
      throw new Error(`Too many subscription redirects (>${MAX_SUBSCRIPTION_REDIRECTS})`);
    }
    current = resolveSubscriptionRedirect(initial, current, locationHeader);
  }

  if (res.statusCode !== 200) {
    await readErrorSummary(res);
    throw new Error(`Subscription fetch failed: HTTP ${res.statusCode}`);
  }
  const text = await res.text(PROFILE_DOWNLOAD_SIZE_LIMIT);
  await inspectProfileOffThread(text);
  return {
    yamlText: text,
    name: parseContentDispositionFilename(firstHeader(res.headers["content-disposition"])),
    subInfo: parseSubscriptionUserinfo(firstHeader(res.headers["subscription-userinfo"])),
    homePage: parseSafeHttpUrl(firstHeader(res.headers["profile-web-page-url"])),
    intervalHours: parseIntervalHours(firstHeader(res.headers["profile-update-interval"])),
  };
}
