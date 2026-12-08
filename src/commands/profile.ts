import { loadProfiles } from "../app-state.js";
import { commandOutput } from "../cli-output.js";
import {
  ensureDaemonSession,
  type RuntimeContext,
  resolveDaemonSession,
} from "../daemon-session.js";
import { withErrorPresentation } from "../error-utils.js";
import { log } from "../log.js";
import { getActiveProfile, type ProfileMeta, type ProfilesIndex } from "../profile-index.js";
import { runtimeContext } from "./shared.js";

function updateTargetConflictError(): Error {
  return withErrorPresentation(new Error("Use a profile ID/name or --all, not both"), {
    message: "Specify a profile or --all, not both.",
    advice: "Run sash profile update --help for examples.",
  });
}

export function resolveProfileReference(index: ProfilesIndex, reference?: string): ProfileMeta {
  if (reference === undefined) {
    const active = getActiveProfile(index);
    if (!active)
      throw withErrorPresentation(
        new Error("No profile is selected — name one from sash profile list or pass --all"),
        { message: "No profile is selected.", advice: "Specify a profile or use --all." },
      );
    return active;
  }
  const id = index.profiles.find((profile) => profile.id === reference);
  if (id) return id;
  const matches = index.profiles.filter((profile) => profile.name === reference);
  if (matches.length > 1)
    throw withErrorPresentation(
      new Error(
        `Profile name ${JSON.stringify(reference)} is ambiguous — use its ID from sash profile list`,
      ),
      {
        message: `More than one profile is named ${JSON.stringify(reference)}.`,
        advice: "Use an ID from sash profile list.",
      },
    );
  if (!matches[0])
    throw withErrorPresentation(
      new Error(`Profile ${JSON.stringify(reference)} was not found — run sash profile list`),
      {
        message: `Profile ${JSON.stringify(reference)} was not found.`,
        advice: "Run sash profile list to see saved profiles.",
      },
    );
  return matches[0];
}

export class CliProfiles {
  constructor(private readonly context: RuntimeContext) {}

  async list(): Promise<ProfilesIndex> {
    const owner = await resolveDaemonSession(this.context);
    if (owner.kind === "unhealthy")
      throw withErrorPresentation(
        new Error("Cannot verify the running Sash — run sash doctor to diagnose"),
        {
          message: "Sash is not responding or its ownership could not be verified.",
          advice: "Run sash logs --daemon --errors, then sash doctor.",
        },
      );
    return owner.kind === "daemon"
      ? owner.client.listProfiles()
      : loadProfiles(this.context.layout);
  }

  async use(reference?: string, useDefault = false) {
    if (useDefault ? reference !== undefined : reference === undefined)
      throw withErrorPresentation(new Error("Specify one profile ID/name or --default"), {
        message: "Specify a profile or --default.",
        advice: "Run sash profile use --help for examples.",
      });
    const { client } = await ensureDaemonSession(this.context);
    const profile = useDefault
      ? null
      : resolveProfileReference(await client.listProfiles(), reference);
    return { ...(await client.activateProfile(profile?.id ?? null)), name: profile?.name ?? null };
  }

  async add(url: string, options: { name?: string; use?: boolean }) {
    const { client } = await ensureDaemonSession(this.context);
    return client.addProfile(url, { name: options.name, activate: options.use });
  }

  async update(reference?: string, all = false) {
    if (all && reference !== undefined) throw updateTargetConflictError();
    const { client } = await ensureDaemonSession(this.context);
    if (all) return client.updateAllProfiles();
    const profile = resolveProfileReference(await client.listProfiles(), reference);
    return client.updateProfile(profile.id);
  }

  async rename(reference: string, name: string) {
    const { client } = await ensureDaemonSession(this.context);
    const profile = resolveProfileReference(await client.listProfiles(), reference);
    return client.renameProfile(profile.id, name);
  }

  async remove(reference: string) {
    const { client } = await ensureDaemonSession(this.context);
    const profile = resolveProfileReference(await client.listProfiles(), reference);
    return { ...(await client.removeProfile(profile.id)), id: profile.id, name: profile.name };
  }
}

const profiles = () => new CliProfiles(runtimeContext());
type OutputOptions = { json?: boolean };

function printProfileResult(message: string, applied?: boolean): void {
  log.info(
    `${message}${applied === undefined ? "" : applied ? " · Applied to Core" : " · Not Applied to Core"}`,
  );
  if (applied === false) log.info("Run sash restart to apply it.");
}

export async function runProfileList(options: OutputOptions = {}): Promise<void> {
  await commandOutput(
    options.json,
    () => profiles().list(),
    (index) => {
      if (!index.profiles.length) {
        log.info(
          "No saved profiles.\nThe built-in configuration is selected.\n\nRun sash profile add <url> to add a subscription.",
        );
        return;
      }
      log.table([
        ["State", "ID", "Name", "Source"],
        ...index.profiles.map((profile) => [
          profile.id === index.activeId ? "Selected" : "",
          profile.id,
          profile.name,
          profile.url ? "Subscription" : "Local File",
        ]),
      ]);
      for (const profile of index.profiles)
        if (profile.lastError) log.warn(`${JSON.stringify(profile.name)}: ${profile.lastError}`);
    },
  );
}

export async function runProfileUse(
  reference?: string,
  options: OutputOptions & { default?: boolean } = {},
): Promise<void> {
  await commandOutput(
    options.json,
    () => profiles().use(reference, options.default),
    (result) => {
      const selected =
        result.name === null ? "Built-in Configuration" : `Profile ${JSON.stringify(result.name)}`;
      printProfileResult(`${selected} Selected`, result.applied);
    },
  );
}

export async function runProfileAdd(
  url: string,
  options: OutputOptions & { name?: string; use?: boolean } = {},
): Promise<void> {
  await commandOutput(
    options.json,
    () => profiles().add(url, options),
    (result) => {
      printProfileResult(
        `Profile ${JSON.stringify(result.profile.name)} Saved${result.activated ? " & Selected" : ""}`,
        result.activated ? result.applied : undefined,
      );
    },
  );
}

export async function runProfileUpdate(
  reference?: string,
  options: OutputOptions & { all?: boolean } = {},
): Promise<void> {
  await commandOutput(
    options.json,
    async () => {
      if (options.all && reference !== undefined) throw updateTargetConflictError();
      const { client } = await ensureDaemonSession(runtimeContext());
      if (options.all) {
        const result = await client.updateAllProfiles();
        if (result.failed.length) process.exitCode = 1;
        return { result, selected: false };
      }
      const index = await client.listProfiles();
      const target = resolveProfileReference(index, reference);
      const result = await client.updateProfile(target.id);
      return { result, selected: target.id === index.activeId };
    },
    ({ result, selected }) => {
      if ("profile" in result) {
        printProfileResult(
          `Profile ${JSON.stringify(result.profile.name)} Refreshed`,
          selected ? result.applied : undefined,
        );
        return;
      }
      log.table([
        ["Profiles Updated", String(result.updated)],
        ["Failed", String(result.failed.length)],
      ]);
      if (result.applied) log.info("Applied to Core");
      for (const failure of result.failed)
        log.warn(`${JSON.stringify(failure.name)}: ${failure.error}`);
    },
  );
}

export async function runProfileRename(
  reference: string,
  name: string,
  options: OutputOptions = {},
): Promise<void> {
  await commandOutput(
    options.json,
    () => profiles().rename(reference, name),
    ({ profile }) => {
      log.info(`Profile Renamed to ${JSON.stringify(profile.name)}`);
    },
  );
}

export async function runProfileRemove(
  reference: string,
  options: OutputOptions = {},
): Promise<void> {
  await commandOutput(
    options.json,
    () => profiles().remove(reference),
    (result) => {
      log.info(`Profile ${JSON.stringify(result.name)} Removed`);
      if (result.wasActive) printProfileResult("Built-in Configuration Selected", result.applied);
    },
  );
}
