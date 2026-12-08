import { shallowRef } from "vue";
import { api } from "../api/index.js";
import { t } from "../i18n/index.js";
import {
  errorText,
  proxyChain,
  store,
  toast,
  updateProxyDelay,
  updateProxyDelays,
} from "../stores/index.js";
import type { ProxyDelay } from "../types/index.js";

const GROUP_CONCURRENCY = 8;

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      /\b(timeout|timed out|deadline exceeded)\b/i.test(error.message))
  );
}

/** Group cards show their routed node's delay, so measuring that node keeps both cards in step. */
function measuredTarget(name: string): string {
  return proxyChain(name).at(-1) ?? name;
}

export function useProxyLatency() {
  const testingGroups = shallowRef(new Set<string>());
  const testingNodes = shallowRef(new Set<string>());

  function clearTestingNodes(names: Iterable<string>): void {
    const next = new Set(testingNodes.value);
    for (const name of names) next.delete(name);
    testingNodes.value = next;
  }

  async function probe(name: string): Promise<{ delay: ProxyDelay; error?: unknown }> {
    try {
      const { delay } = await api.testProxyDelay(name);
      if (!Number.isFinite(delay) || delay < 0) throw new Error(t("errors.latencyInvalid"));
      return { delay };
    } catch (error) {
      return { delay: isTimeout(error) ? 0 : "failed", error };
    }
  }

  async function testGroup(group: string): Promise<void> {
    if (testingGroups.value.has(group)) return;
    const members = [...new Set(store.proxies[group]?.all ?? [])];
    const membersByTarget = new Map<string, string[]>();
    const targets: string[] = [];
    for (const member of members) {
      const target = measuredTarget(member);
      let list = membersByTarget.get(target);
      if (!list) {
        list = [target];
        membersByTarget.set(target, list);
        targets.push(target);
      }
      if (member !== target) list.push(member);
    }
    const busy = [...new Set([...members, ...targets])];
    if (members.length === 0 || busy.some((name) => testingNodes.value.has(name))) return;
    testingGroups.value = new Set(testingGroups.value).add(group);
    testingNodes.value = new Set([...testingNodes.value, ...busy]);
    const generation = store.runtimeGeneration;
    const results: ProxyDelay[] = Array(targets.length);
    let cursor = 0;

    let pendingDelays: Record<string, ProxyDelay> = {};
    let hasPendingDelays = false;
    const pendingClears = new Set<string>();
    let flushScheduled = false;

    function flushBatch(): void {
      flushScheduled = false;
      if (hasPendingDelays) {
        const batch = pendingDelays;
        pendingDelays = {};
        hasPendingDelays = false;
        updateProxyDelays(batch, generation);
      }
      if (pendingClears.size > 0) {
        clearTestingNodes(pendingClears);
        pendingClears.clear();
      }
    }

    function scheduleFlush(): void {
      if (flushScheduled) return;
      flushScheduled = true;
      queueMicrotask(flushBatch);
    }

    async function worker(): Promise<void> {
      while (cursor < targets.length) {
        const index = cursor++;
        const name = targets[index];
        if (!name) continue;
        const result = await probe(name);
        results[index] = result.delay;
        pendingDelays[name] = result.delay;
        hasPendingDelays = true;
        for (const related of membersByTarget.get(name) ?? [name]) pendingClears.add(related);
        scheduleFlush();
      }
    }

    try {
      await Promise.all(
        Array.from({ length: Math.min(GROUP_CONCURRENCY, targets.length) }, () => worker()),
      );
      flushBatch();
      if (generation !== store.runtimeGeneration) return;
      const timeouts = results.filter((delay) => delay === 0).length;
      const failures = results.filter((delay) => delay === "failed").length;
      if (failures) {
        toast.warning(
          t("toast.testGroupPartial", {
            name: group,
            n: results.length - timeouts - failures,
            timeouts,
            failures,
          }),
        );
      }
    } finally {
      flushBatch();
      clearTestingNodes(busy);
      const nextGroups = new Set(testingGroups.value);
      nextGroups.delete(group);
      testingGroups.value = nextGroups;
    }
  }

  async function testSingle(name: string): Promise<void> {
    const target = measuredTarget(name);
    const busy = [...new Set([name, target])];
    if (
      busy.some((node) => testingNodes.value.has(node)) ||
      [...testingGroups.value].some((group) =>
        busy.some((node) => store.proxies[group]?.all?.includes(node)),
      )
    )
      return;
    testingNodes.value = new Set([...testingNodes.value, ...busy]);
    const generation = store.runtimeGeneration;
    try {
      const result = await probe(target);
      updateProxyDelay(target, result.delay, generation);
      if (generation !== store.runtimeGeneration) return;
      if (result.delay === "failed")
        toast.error(t("toast.testFailed", { name, msg: errorText(result.error) }));
    } finally {
      clearTestingNodes(busy);
    }
  }

  return { testingGroups, testingNodes, testGroup, testSingle };
}
