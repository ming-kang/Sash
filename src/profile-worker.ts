import { parentPort } from "node:worker_threads";
import YAML from "yaml";
import {
  countProxies,
  type GeneratedConfig,
  type GeoxMirrorSet,
  parseProfileText,
  renderConfigWithDocument,
} from "./mihomo-yaml.js";
import type { ProfileSummary, ProfileWork, ProfileWorkReply } from "./profile-work.js";

let cachedText: string | undefined;
let cachedDocument: Record<string, unknown> | undefined;
let cachedRenderedYaml: string | undefined;
let cachedRenderedMerged: Record<string, unknown> | undefined;

function applyGeoxUrls(generated: GeneratedConfig, mirrors: GeoxMirrorSet): GeneratedConfig {
  const prepared =
    cachedRenderedMerged && cachedRenderedYaml === generated.yaml
      ? cachedRenderedMerged
      : (YAML.parse(generated.yaml) as Record<string, unknown>);
  return {
    ...generated,
    yaml: YAML.stringify({ ...prepared, "geox-url": { ...mirrors } }, { indent: 2 }),
  };
}

parentPort?.on("message", (work: ProfileWork) => {
  try {
    let value: ProfileSummary | GeneratedConfig;
    if (work.kind === "mirrors") {
      value = applyGeoxUrls(work.generated, work.mirrors);
    } else {
      if (work.text !== cachedText || !cachedDocument) {
        cachedDocument = parseProfileText(work.text);
        cachedText = work.text;
      }
      if (work.kind === "render") {
        const rendered = renderConfigWithDocument(cachedDocument, work.settings, "subscription");
        cachedRenderedYaml = rendered.generated.yaml;
        cachedRenderedMerged = rendered.merged;
        value = rendered.generated;
      } else {
        value = { proxyCount: countProxies(cachedDocument) };
      }
    }
    parentPort?.postMessage({ id: work.id, value } satisfies ProfileWorkReply);
  } catch (error) {
    parentPort?.postMessage({
      id: work.id,
      error: error instanceof Error ? error.message : String(error),
    } satisfies ProfileWorkReply);
  }
});
