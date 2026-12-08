<template>
  <div class="app-frame" :class="{ 'apply-pending': applyPending }">
    <div class="app-shell">
      <AppSidebar />

      <main class="app-main">
        <Transition name="fade">
          <div
            v-if="runtimeNotice"
            class="runtime-banner"
            :class="runtimeNotice"
            role="status"
            aria-live="polite"
          >
            <Icon name="alert" :size="13" />
            <span>
              {{ t(`status.${runtimeNotice}`) }}
              <span v-if="coreSnapshotError" class="snapshot-error">{{ coreSnapshotError }}</span>
            </span>
          </div>
        </Transition>

        <div
          ref="pageContainer"
          class="page-container"
          :class="`page-${isConnected ? currentRoute : 'connect'}`"
        >
          <RouterView v-if="isConnected" />
          <ConnectionView
            v-else-if="store.connection !== 'connecting'"
            :refused="store.connection === 'refused'"
          />
        </div>
      </main>

      <ConfirmDialog />
    </div>
    <ToastHost />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { api } from "./api/index.js";
import AppSidebar from "./components/AppSidebar.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import Icon from "./components/Icon.vue";
import ToastHost from "./components/ToastHost.vue";
import { applyPending } from "./composables/core-runtime.js";
import { t } from "./i18n/index.js";
import { currentRoute } from "./router.js";
import {
  addLog,
  coreSnapshotError,
  isConnected,
  isCoreReady,
  runtimeNotice,
  startRuntimeEvents,
  startTrafficEvents,
  store,
} from "./stores/index.js";
import ConnectionView from "./views/ConnectionView.vue";

let stopRuntime: (() => void) | null = null;
let stopTraffic: (() => void) | null = null;
let unsubLogs: (() => void) | null = null;
const visible = ref(!document.hidden);
const pageContainer = ref<HTMLElement | null>(null);
const updateVisibility = () => { visible.value = !document.hidden; };

watch(currentRoute, () => {
  if (pageContainer.value) pageContainer.value.scrollTop = 0;
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
});

const scrollIdleTimers = new Map<HTMLElement, number>();

function handleScrollCapture(event: Event): void {
  const target = event.target instanceof Document ? document.documentElement : event.target;
  if (!(target instanceof HTMLElement)) return;
  target.classList.add("is-scrolling");
  const previous = scrollIdleTimers.get(target);
  if (previous !== undefined) window.clearTimeout(previous);
  scrollIdleTimers.set(
    target,
    window.setTimeout(() => {
      target.classList.remove("is-scrolling");
      scrollIdleTimers.delete(target);
    }, 700),
  );
}

function stopLogs(): void {
  unsubLogs?.();
  unsubLogs = null;
}

watch(
  () =>
    visible.value && isConnected.value && isCoreReady.value && currentRoute.value === "logs"
      ? store.runtimeGeneration
      : null,
  (generation) => {
    unsubLogs?.();
    unsubLogs = null;
    if (generation === null) return;
    unsubLogs = api.connectLogs((message) => addLog(message, generation));
  },
);

onMounted(() => {
  document.addEventListener("visibilitychange", updateVisibility);
  stopTraffic = startTrafficEvents();
  stopRuntime = startRuntimeEvents();
  window.addEventListener("scroll", handleScrollCapture, { capture: true, passive: true });
});

onUnmounted(() => {
  document.removeEventListener("visibilitychange", updateVisibility);
  stopRuntime?.();
  stopTraffic?.();
  stopLogs();
  window.removeEventListener("scroll", handleScrollCapture, { capture: true });
  for (const [target, timer] of scrollIdleTimers) {
    window.clearTimeout(timer);
    target.classList.remove("is-scrolling");
  }
  scrollIdleTimers.clear();
});
</script>

<style scoped>
.app-frame {
  /* Height of the phone Apply dock above the bottom navigation; zero elsewhere. */
  --dock-h: 0px;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg-app);
}
.app-shell {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-app);
}
.app-main {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  background: var(--bg-app);
}
.runtime-banner {
  position: relative;
  z-index: var(--z-banner);
  display: flex;
  flex-shrink: 0;
  min-height: 32px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 18px;
  background: var(--danger-soft);
  border-bottom: 1px solid var(--danger-border);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.45;
  text-align: center;
}
.runtime-banner > .sash-icon {
  flex-shrink: 0;
  color: var(--danger);
}
.runtime-banner.coreDegraded,
.runtime-banner.coreUnavailable {
  background: var(--warning-soft);
  border-bottom-color: var(--warning-border);
}
.runtime-banner.coreDegraded > .sash-icon,
.runtime-banner.coreUnavailable > .sash-icon {
  color: var(--warning);
}
.snapshot-error {
  display: block;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  font-weight: 400;
}
.page-container {
  /* Gutter pads the scroller; inset is where text starts, so full-bleed pages still align. */
  --page-gutter: 30px;
  --page-inset: 30px;
  width: 100%;
  min-height: 0;
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0 var(--page-gutter) 40px;
}
.page-container.page-overview {
  --page-gutter: 30px;
}
@media (min-width: 821px) {
  .page-container.page-overview {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
}
.page-container.page-logs,
.page-container.page-connections {
  --page-gutter: 0px;
  padding-right: 0;
  padding-bottom: 0;
  padding-left: 0;
}

@media (max-width: 899px) {
  .app-frame.apply-pending {
    --dock-h: 48px;
  }
  .app-frame {
    height: auto;
    min-height: 100vh;
    min-height: 100dvh;
    overflow: visible;
  }
  .app-shell {
    height: auto;
    min-height: 100dvh;
    overflow: visible;
    flex-direction: column;
  }
  .app-main {
    min-height: 100dvh;
    overflow: visible;
  }
  .runtime-banner {
    position: sticky;
    top: 0;
  }
  .page-container,
  .page-container.page-overview,
  .page-container.page-profiles,
  .page-container.page-logs,
  .page-container.page-connections {
    --page-gutter: 16px;
    overflow: visible;
    padding: 0 var(--page-gutter) calc(78px + var(--dock-h) + env(safe-area-inset-bottom));
  }
  .page-container.page-logs {
    padding-bottom: 8px;
  }
}

@media (max-width: 480px) {
  .page-container,
  .page-container.page-overview,
  .page-container.page-profiles,
  .page-container.page-logs,
  .page-container.page-connections {
    --page-gutter: 12px;
    padding-right: var(--page-gutter);
    padding-left: var(--page-gutter);
  }
}
</style>
