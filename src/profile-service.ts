import fs from "node:fs";
import path from "node:path";
import { type SashState, type SashStateStore, StateConflictError } from "./app-state.js";
import { errorDetail, errorMessage, withErrorPresentation } from "./error-utils.js";
import { atomicWriteFile, durableRemoveFile } from "./fs-atomic.js";
import {
  buildDefaultConfig,
  fetchSubscriptionProfile,
  type GeneratedConfig,
  PROFILE_DOWNLOAD_SIZE_LIMIT,
  renderConfig,
  type SubscriptionFetch,
} from "./mihomo-config.js";
import type { SashLayout } from "./paths.js";
import { pruneProfileFilesAsync } from "./profile-cleanup.js";
import {
  inspectProfileOffThread,
  type ProfileSummary,
  renderProfileOffThread,
} from "./profile-work.js";
import {
  getActiveProfile,
  MAX_PROFILE_INTERVAL_HOURS,
  type ProfileMeta,
  type ProfilesIndex,
  profileFilePath,
  profileNameFromUrl,
} from "./profiles.js";

export class ProfileInputError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "ProfileInputError";
  }
}
export class ProfileNotFoundError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "ProfileNotFoundError";
  }
}
export { StateConflictError as ProfileConflictError } from "./app-state.js";

export type ProfileCommitBoundary = <T>(action: () => T | Promise<T>) => Promise<T>;

export interface ProfileServiceOptions {
  layout: SashLayout;
  state: SashStateStore;
  commit: ProfileCommitBoundary;
  assertMutable?: () => void;
  fetchProfile?: (url: string, signal?: AbortSignal) => Promise<SubscriptionFetch>;
  canCleanTemp?: () => boolean;
  reconcileRuntime?: () => Promise<boolean>;
}

export interface ProfileActionResult {
  profile: ProfileMeta;
  activated: boolean;
  applied: boolean;
}
export interface ProfileUpdateResult {
  profile: ProfileMeta;
  applied: boolean;
}
export interface ProfileUpdateAllResult {
  updated: number;
  failed: Array<{ id: string; name: string; error: string }>;
  applied: boolean;
}

type ProfileDraft = Omit<ProfileMeta, "revision">;

async function profileInput(content: string): Promise<ProfileSummary> {
  try {
    return await inspectProfileOffThread(content);
  } catch (error) {
    throw new ProfileInputError(errorMessage(error));
  }
}

export function readProfileText(
  layout: SashLayout,
  profile: Pick<ProfileMeta, "id" | "revision">,
): string {
  const file = profileFilePath(layout, profile.id, profile.revision);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > PROFILE_DOWNLOAD_SIZE_LIMIT)
    throw new Error("Profile must be a bounded regular file");
  return fs.readFileSync(file, "utf8");
}

export async function readProfileTextAsync(
  layout: SashLayout,
  profile: Pick<ProfileMeta, "id" | "revision">,
): Promise<string> {
  const file = profileFilePath(layout, profile.id, profile.revision);
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size > PROFILE_DOWNLOAD_SIZE_LIMIT)
    throw new Error("Profile must be a bounded regular file");
  return fs.promises.readFile(file, "utf8");
}

export function allocateProfileId(index: ProfilesIndex, layout: SashLayout): string {
  let id = BigInt(Date.now());
  while (
    index.profiles.some((profile) => profile.id === String(id)) ||
    fs.existsSync(path.join(layout.profilesDir, String(id)))
  )
    id += 1n;
  return String(id);
}

export function profileDueForUpdate(profile: ProfileMeta, nowMs = Date.now()): boolean {
  if (!profile.url || profile.intervalHours <= 0) return false;
  let dueAt = Date.parse(profile.updatedAt) + profile.intervalHours * 3_600_000;
  const failures = profile.failureCount ?? 0;
  if (failures > 0 && profile.lastAttemptAt) {
    const backoff = Math.min(24 * 3_600_000, 15 * 60_000 * 2 ** Math.min(failures - 1, 7));
    dueAt = Math.max(dueAt, Date.parse(profile.lastAttemptAt) + backoff);
  }
  return nowMs >= dueAt;
}

export async function renderActiveConfig(
  state: SashState,
  layout: SashLayout,
): Promise<GeneratedConfig> {
  const active = getActiveProfile(state.profiles);
  return active
    ? renderProfileOffThread(await readProfileTextAsync(layout, active), state.settings)
    : renderConfig(buildDefaultConfig(), state.settings, "default");
}

function validName(name: string): string {
  const result = name.trim();
  if (!result || result.length > 120)
    throw new ProfileInputError("Profile name must contain 1 to 120 characters");
  return result;
}

export class ProfileService {
  private readonly downloads = new Set<AbortController>();
  private readonly updates = new Map<string, Promise<ProfileUpdateResult>>();
  private downloadGeneration = 0;
  constructor(private readonly options: ProfileServiceOptions) {}

  list(): ProfilesIndex {
    return this.options.state.snapshot().profiles;
  }
  active(): ProfileMeta | null {
    return getActiveProfile(this.list());
  }

  cancelDownloads(): void {
    this.downloadGeneration += 1;
    for (const download of this.downloads)
      download.abort(new StateConflictError("Profile download cancelled"));
  }

  private async fetch(url: string): Promise<SubscriptionFetch> {
    this.options.assertMutable?.();
    const controller = new AbortController();
    this.downloads.add(controller);
    try {
      const fetched = await (this.options.fetchProfile ?? fetchSubscriptionProfile)(
        url,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      return fetched;
    } catch (error) {
      controller.signal.throwIfAborted();
      throw error;
    } finally {
      this.downloads.delete(controller);
    }
  }

  private requireProfile(index: ProfilesIndex, id: string): ProfileMeta {
    const profile = index.profiles.find((item) => item.id === id);
    if (!profile) throw new ProfileNotFoundError(`Profile not found: ${id}`);
    return profile;
  }

  private recheck(index: ProfilesIndex, before: ProfileMeta): ProfileMeta {
    const current = this.requireProfile(index, before.id);
    if (current.revision !== before.revision || current.url !== before.url) {
      throw new StateConflictError(
        "Profile changed while downloading or editing; refresh and retry",
      );
    }
    return current;
  }

  private async reconcileRuntime(): Promise<boolean> {
    return (await this.options.reconcileRuntime?.()) ?? false;
  }

  private async commitProfile<T extends { profile: ProfileMeta }>(
    action: () => Promise<T>,
  ): Promise<T & { applied: boolean }> {
    const result = await this.options.commit(action);
    const active = this.active();
    const applied =
      active?.id === result.profile.id && active.revision === result.profile.revision
        ? await this.reconcileRuntime()
        : false;
    return { ...result, applied };
  }

  private async publishSource(
    index: ProfilesIndex,
    profile: ProfileDraft,
    text: string,
    select: boolean,
  ): Promise<ProfileMeta> {
    const state = this.options.state.snapshot();
    const previous = index.profiles.find((item) => item.id === profile.id);
    let unchanged = false;
    if (previous) {
      try {
        unchanged = (await readProfileTextAsync(this.options.layout, previous)) === text;
      } catch {}
    }
    let revision = previous?.revision ?? 0;
    if (!unchanged) {
      do {
        revision += 1;
      } while (fs.existsSync(profileFilePath(this.options.layout, profile.id, revision)));
    }
    const next = { ...profile, revision };
    const file = profileFilePath(this.options.layout, next.id, next.revision);
    if (!unchanged) await atomicWriteFile(file, text);
    const profiles = previous
      ? index.profiles.map((item) => (item.id === next.id ? next : item))
      : [...index.profiles, next];
    await this.options.state.commitAsync({
      ...state,
      profiles: { activeId: select ? next.id : index.activeId, profiles },
    });
    if (previous && previous.revision !== next.revision) {
      try {
        await durableRemoveFile(
          profileFilePath(this.options.layout, previous.id, previous.revision),
        );
      } catch {}
    }
    return next;
  }

  private fetchedMeta(
    profile: ProfileDraft,
    fetched: SubscriptionFetch,
    attemptedAt: string,
  ): ProfileDraft {
    const interval = fetched.intervalHours;
    return {
      ...profile,
      updatedAt: new Date().toISOString(),
      ...(fetched.subInfo ? { subInfo: fetched.subInfo } : {}),
      ...(fetched.homePage ? { homePage: fetched.homePage } : {}),
      intervalHours:
        interval !== undefined &&
        Number.isSafeInteger(interval) &&
        interval > 0 &&
        interval <= MAX_PROFILE_INTERVAL_HOURS
          ? interval
          : profile.intervalHours,
      lastError: undefined,
      lastAttemptAt: attemptedAt,
      failureCount: 0,
    };
  }

  async addRemote(
    url: string,
    opts: { name?: string; activate?: boolean } = {},
  ): Promise<ProfileActionResult> {
    const normalized = url.trim();
    if (!normalized) throw new ProfileInputError("Missing required profile URL");
    const known = this.list().profiles.find((profile) => profile.url === normalized);
    const attemptedAt = new Date().toISOString();
    const fetched = await this.fetch(normalized);
    return this.commitProfile(async () => {
      const index = this.list();
      const now = new Date().toISOString();
      const existing = known ? this.recheck(index, known) : undefined;
      if (!known && index.profiles.some((profile) => profile.url === normalized))
        throw new StateConflictError("Profile was added during download");
      const base: ProfileDraft = existing ?? {
        id: allocateProfileId(index, this.options.layout),
        name: validName(opts.name ?? fetched.name?.slice(0, 120) ?? profileNameFromUrl(normalized)),
        url: normalized,
        intervalHours: 24,
        createdAt: now,
        updatedAt: now,
      };
      const activated = opts.activate === true || index.activeId === null;
      const profile = await this.publishSource(
        index,
        this.fetchedMeta(base, fetched, attemptedAt),
        fetched.yamlText,
        activated,
      );
      return { profile, activated };
    });
  }

  async importLocal(name: string, content: string): Promise<ProfileActionResult> {
    await profileInput(content);
    const displayName = validName(name);
    return this.commitProfile(async () => {
      const index = this.list();
      const now = new Date().toISOString();
      const activated = index.activeId === null;
      const profile = await this.publishSource(
        index,
        {
          id: allocateProfileId(index, this.options.layout),
          name: displayName,
          url: "",
          intervalHours: 0,
          createdAt: now,
          updatedAt: now,
        },
        content,
        activated,
      );
      return { profile, activated };
    });
  }

  readContent(id: string): { name: string; content: string; revision: number } {
    const profile = this.requireProfile(this.list(), id);
    return {
      name: profile.name,
      content: readProfileText(this.options.layout, profile),
      revision: profile.revision,
    };
  }

  async readContentAsync(id: string): Promise<{ name: string; content: string; revision: number }> {
    const profile = this.requireProfile(this.list(), id);
    return {
      name: profile.name,
      content: await readProfileTextAsync(this.options.layout, profile),
      revision: profile.revision,
    };
  }

  async writeContent(id: string, content: string, revision: number): Promise<ProfileUpdateResult> {
    await profileInput(content);
    return this.commitProfile(async () => {
      const index = this.list();
      const before = this.requireProfile(index, id);
      if (before.revision !== revision)
        throw withErrorPresentation(
          new StateConflictError("Profile changed since the editor opened; reload before saving"),
          {
            message: "The profile changed while you were editing it.",
            advice: "Reload the profile and try again.",
          },
        );
      const profile = await this.publishSource(
        index,
        {
          ...before,
          updatedAt: new Date().toISOString(),
          lastError: undefined,
          failureCount: 0,
        },
        content,
        false,
      );
      return { profile };
    });
  }

  async activate(
    id: string | null,
  ): Promise<{ activeId: string | null; proxyCount: number; applied: boolean }> {
    const before = id === null ? null : this.requireProfile(this.list(), id);
    const summary = before
      ? await profileInput(await readProfileTextAsync(this.options.layout, before))
      : null;
    await this.options.commit(async () => {
      const state = this.options.state.snapshot();
      if (before) this.recheck(state.profiles, before);
      if (state.profiles.activeId !== id)
        await this.options.state.commitAsync({
          ...state,
          profiles: { ...state.profiles, activeId: id },
        });
    });
    return {
      activeId: id,
      proxyCount: summary?.proxyCount ?? 0,
      applied: await this.reconcileRuntime(),
    };
  }

  update(id: string): Promise<ProfileUpdateResult> {
    const existing = this.updates.get(id);
    if (existing) return existing;
    const pending = this.updateOnce(id).finally(() => {
      if (this.updates.get(id) === pending) this.updates.delete(id);
    });
    this.updates.set(id, pending);
    return pending;
  }

  private async updateOnce(id: string): Promise<ProfileUpdateResult> {
    const before = this.requireProfile(this.list(), id);
    if (!before.url)
      throw withErrorPresentation(
        new ProfileInputError("Local profile has no URL to update from"),
        {
          message: "Local profiles have no subscription URL to update from.",
          advice: "Edit the profile in WebUI or add a remote subscription.",
        },
      );
    const attemptedAt = new Date().toISOString();
    try {
      const fetched = await this.fetch(before.url);
      return await this.commitProfile(async () => {
        const index = this.list();
        const current = this.recheck(index, before);
        const profile = await this.publishSource(
          index,
          this.fetchedMeta(current, fetched, attemptedAt),
          fetched.yamlText,
          false,
        );
        return { profile };
      });
    } catch (error) {
      if (error instanceof StateConflictError) throw error;
      await this.options
        .commit(async () => {
          const state = this.options.state.snapshot();
          const current = state.profiles.profiles.find((profile) => profile.id === id);
          if (!current || current.revision !== before.revision || current.url !== before.url)
            return;
          const message = errorDetail(error);
          await this.options.state.commitAsync({
            ...state,
            profiles: {
              ...state.profiles,
              profiles: state.profiles.profiles.map((profile) =>
                profile.id === id
                  ? {
                      ...profile,
                      lastError: message,
                      lastAttemptAt: attemptedAt,
                      failureCount: Math.min((profile.failureCount ?? 0) + 1, 31),
                    }
                  : profile,
              ),
            },
          });
        })
        .catch(() => undefined);
      throw error;
    }
  }

  private async updateProfiles(profiles: ProfileMeta[]): Promise<ProfileUpdateAllResult> {
    const result: ProfileUpdateAllResult = { updated: 0, failed: [], applied: false };
    const generation = this.downloadGeneration;
    for (let start = 0; start < profiles.length; start += 4) {
      if (generation !== this.downloadGeneration) {
        result.failed.push(
          ...profiles.slice(start).map((profile) => ({
            id: profile.id,
            name: profile.name,
            error: "Profile update cancelled",
          })),
        );
        break;
      }
      await Promise.all(
        profiles.slice(start, start + 4).map(async (profile) => {
          try {
            const updated = await this.update(profile.id);
            result.updated += 1;
            result.applied = result.applied || updated.applied;
          } catch (error) {
            result.failed.push({
              id: profile.id,
              name: profile.name,
              error: errorMessage(error),
            });
          }
        }),
      );
    }
    return result;
  }

  updateAll(): Promise<ProfileUpdateAllResult> {
    return this.updateProfiles(this.list().profiles.filter((profile) => profile.url));
  }

  async updateDue(nowMs = Date.now()): Promise<ProfileUpdateAllResult> {
    return this.updateProfiles(
      this.list().profiles.filter((profile) => profileDueForUpdate(profile, nowMs)),
    );
  }

  async cleanup(nowMs = Date.now()): Promise<number> {
    this.options.assertMutable?.();
    const state = this.options.state.snapshot();
    const removed = await pruneProfileFilesAsync(this.options.layout, state.profiles, {
      nowMs,
      cleanTemp: this.options.canCleanTemp?.() ?? true,
    });
    if (removed === 0) return 0;
    return this.options.commit(() => removed);
  }

  async remove(id: string): Promise<{ wasActive: boolean; applied: boolean }> {
    const result = await this.options.commit(async () => {
      const state = this.options.state.snapshot();
      const profile = this.requireProfile(state.profiles, id);
      const wasActive = state.profiles.activeId === id;
      await this.options.state.commitAsync({
        ...state,
        profiles: {
          activeId: wasActive ? null : state.profiles.activeId,
          profiles: state.profiles.profiles.filter((item) => item.id !== id),
        },
      });
      try {
        await durableRemoveFile(profileFilePath(this.options.layout, profile.id, profile.revision));
      } catch {}
      return { wasActive };
    });
    return { ...result, applied: result.wasActive ? await this.reconcileRuntime() : false };
  }

  async reorder(ids: readonly string[]): Promise<ProfilesIndex> {
    return this.options.commit(async () => {
      const state = this.options.state.snapshot();
      if (ids.length !== state.profiles.profiles.length || new Set(ids).size !== ids.length)
        throw new ProfileInputError("Profile order must contain every profile exactly once");
      const profiles = ids.map((id) => this.requireProfile(state.profiles, id));
      if (profiles.every((profile, i) => profile.id === state.profiles.profiles[i]?.id))
        return state.profiles;
      return (
        await this.options.state.commitAsync({
          ...state,
          profiles: { ...state.profiles, profiles },
        })
      ).profiles;
    });
  }

  async rename(id: string, name: string): Promise<{ profile: ProfileMeta }> {
    const displayName = validName(name);
    return this.options.commit(async () => {
      const state = this.options.state.snapshot();
      const profile = { ...this.requireProfile(state.profiles, id), name: displayName };
      await this.options.state.commitAsync({
        ...state,
        profiles: {
          ...state.profiles,
          profiles: state.profiles.profiles.map((item) => (item.id === id ? profile : item)),
        },
      });
      return { profile };
    });
  }
}
