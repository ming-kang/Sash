import { computed, onScopeDispose, ref, watch } from "vue";
import { isCoreRunning, store } from "../stores/index.js";
import { formatUptime } from "../utils/format.js";

const sharedNow = ref(Date.now());
let activeSubscribers = 0;
let sharedClock: ReturnType<typeof setInterval> | undefined;
let visibilityBound = false;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && Boolean(document.hidden);
}

function stopSharedClock(): void {
  if (sharedClock !== undefined) clearInterval(sharedClock);
  sharedClock = undefined;
}

function syncSharedClock(): void {
  if (activeSubscribers <= 0 || isDocumentHidden()) {
    stopSharedClock();
    return;
  }
  sharedNow.value = Date.now();
  if (sharedClock === undefined) {
    sharedClock = setInterval(() => {
      sharedNow.value = Date.now();
    }, 1000);
  }
}

function onVisibilityChange(): void {
  syncSharedClock();
}

function bindVisibility(): void {
  if (
    visibilityBound ||
    typeof document === "undefined" ||
    typeof document.addEventListener !== "function"
  ) {
    return;
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  visibilityBound = true;
}

function unbindVisibility(): void {
  if (
    !visibilityBound ||
    typeof document === "undefined" ||
    typeof document.removeEventListener !== "function"
  ) {
    return;
  }
  document.removeEventListener("visibilitychange", onVisibilityChange);
  visibilityBound = false;
}

export function useCoreUptime() {
  let subscribed = false;

  function subscribe(): void {
    if (subscribed) return;
    subscribed = true;
    activeSubscribers += 1;
    bindVisibility();
    syncSharedClock();
  }

  function unsubscribe(): void {
    if (!subscribed) return;
    subscribed = false;
    activeSubscribers = Math.max(0, activeSubscribers - 1);
    if (activeSubscribers === 0) {
      stopSharedClock();
      unbindVisibility();
    }
  }

  const stopWatching = watch(
    isCoreRunning,
    (running) => {
      if (running) subscribe();
      else unsubscribe();
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    stopWatching();
    unsubscribe();
  });

  return computed(() =>
    isCoreRunning.value ? formatUptime(store.status?.core.startedAt, sharedNow.value) : "--:--:--",
  );
}
