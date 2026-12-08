import { watch } from "vue";
import { api } from "../api/index.js";
import { currentRoute } from "../router.js";
import { resetTraffic } from "./core-actions.js";
import { HISTORY_LEN, isConnected, isCoreReady, store } from "./state.js";
import { addTraffic } from "./telemetry.js";

const STALE_HISTORY_MS = 5000;

export function startTrafficEvents(intervalMs = 100): () => void {
  let unsubscribe: (() => void) | null = null;
  let staleTimer: number | null = null;
  let flushTimer: number | null = null;
  let pending: { message: Parameters<typeof addTraffic>[0]; generation: number } | null = null;
  let bufferedUp: number[] = [];
  let bufferedDown: number[] = [];
  let bufferedGeneration: number | null = null;

  const isDeferred = (): boolean => intervalMs > 0 && currentRoute.value !== "overview";

  const clearBuffered = (): void => {
    bufferedUp = [];
    bufferedDown = [];
    bufferedGeneration = null;
  };

  const flushBuffered = (): void => {
    if (bufferedUp.length === 0 || bufferedGeneration !== store.runtimeGeneration) {
      clearBuffered();
      return;
    }
    const count = bufferedUp.length;
    const keep = HISTORY_LEN - count;
    const historyUp =
      keep > 0
        ? [...store.traffic.historyUp.slice(-keep), ...bufferedUp]
        : bufferedUp.slice(-HISTORY_LEN);
    const historyDown =
      keep > 0
        ? [...store.traffic.historyDown.slice(-keep), ...bufferedDown]
        : bufferedDown.slice(-HISTORY_LEN);
    store.traffic = {
      up: bufferedUp.at(-1) ?? 0,
      down: bufferedDown.at(-1) ?? 0,
      historyUp,
      historyDown,
    };
    clearBuffered();
  };

  const clearPending = (): void => {
    pending = null;
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    flushTimer = null;
  };
  const flush = (): void => {
    flushTimer = null;
    const next = pending;
    pending = null;
    if (!next) return;
    if (bufferedUp.length > 0) flushBuffered();
    addTraffic(next.message, next.generation);
  };
  const stopStream = (): void => {
    unsubscribe?.();
    unsubscribe = null;
    clearPending();
    clearBuffered();
    if (staleTimer !== null) window.clearTimeout(staleTimer);
    staleTimer = null;
  };

  const onResume = (): void => {
    if (!isDeferred() && bufferedUp.length > 0) flushBuffered();
  };

  const stopWatch = watch(
    () => (isConnected.value && isCoreReady.value ? store.runtimeGeneration : null),
    (generation) => {
      stopStream();
      if (generation === null) {
        resetTraffic();
        return;
      }
      unsubscribe = api.connectTraffic(
        (message) => {
          if (generation !== store.runtimeGeneration) return;
          if (staleTimer !== null) window.clearTimeout(staleTimer);
          staleTimer = null;
          if (isDeferred()) {
            clearPending();
            if (bufferedGeneration !== generation) clearBuffered();
            bufferedGeneration = generation;
            bufferedUp.push(message.up);
            bufferedDown.push(message.down);
            if (bufferedUp.length > HISTORY_LEN) {
              bufferedUp.shift();
              bufferedDown.shift();
            }
            return;
          }
          pending = { message, generation };
          if (intervalMs <= 0 || document.hidden) flush();
          else if (flushTimer === null) flushTimer = window.setTimeout(flush, intervalMs);
        },
        () => {
          if (generation !== store.runtimeGeneration || staleTimer !== null) return;
          clearPending();
          if (bufferedUp.length > 0) flushBuffered();
          store.traffic = { ...store.traffic, up: 0, down: 0 };
          staleTimer = window.setTimeout(() => {
            staleTimer = null;
            if (generation === store.runtimeGeneration) resetTraffic();
          }, STALE_HISTORY_MS);
        },
      );
    },
    { immediate: true },
  );

  const stopRouteWatch = watch(currentRoute, onResume);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onResume);
  }

  return () => {
    stopWatch();
    stopRouteWatch();
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onResume);
    }
    stopStream();
  };
}
