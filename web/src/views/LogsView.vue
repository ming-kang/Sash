<template>
  <div class="logs-view">
    <PageHeader :title="t('page.logs')">
      <div class="search-box logs-search">
        <Icon name="search" :size="13" />
        <input
          v-model="searchQuery"
          type="search"
          :aria-label="t('logs.searchPlaceholder')"
          :placeholder="t('logs.searchPlaceholder')"
        />
      </div>

      <div class="select-box level-select">
        <select v-model="selectedLevel" :aria-label="t('logs.levelLabel')">
          <option v-for="level in levels" :key="level" :value="level">
            {{ level === 'all' ? t('logs.levelAll') : level.toUpperCase() }}
          </option>
        </select>
        <Icon name="chevron-down" :size="14" />
      </div>

      <button
        type="button"
        class="btn btn-sm btn-secondary log-clear"
        :disabled="activeLogs.length === 0 && store.logs.length === 0"
        @click="handleClearLogs"
      >
        {{ t('common.clear') }}
      </button>
      <button
        type="button"
        class="btn btn-sm btn-secondary log-pause"
        :class="{ active: paused }"
        :aria-pressed="paused"
        @click="togglePaused"
      >
        <Icon :name="paused ? 'play' : 'pause'" :size="13" />
        {{ paused ? t('logs.resume') : t('logs.pause') }}
      </button>
    </PageHeader>

    <div
      ref="paneRef"
      class="log-pane"
      role="log"
      tabindex="0"
      aria-live="off"
      aria-atomic="false"
      :aria-label="t('page.logs')"
      @scroll="onScroll"
    >
      <div
        v-if="filteredLogs.length === 0"
        class="log-empty text-muted"
        :class="{ 'shiny-text': isCoreRunning && store.logs.length === 0 }"
      >
        {{ !isCoreRunning ? t('logs.coreStopped') : store.logs.length === 0 ? t('logs.listening') : t('logs.empty') }}
      </div>
      <div
        v-for="log in filteredLogs"
        :key="log.id"
        v-memo="[log.id]"
        class="log-line"
        :class="`log-${log.type.toLowerCase()}`"
      >
        <span v-if="log.time" class="log-time mono">{{ log.time }}</span>
        <component
          :is="levelIconComponent(log.type)"
          size="13px"
          color="currentColor"
          class-name="sash-icon log-icon"
          aria-hidden="true"
          focusable="false"
        />
        <span class="log-payload">{{ log.payload }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { type Component, computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import Icon from "../components/Icon.vue";
import { iconComponents } from "../components/icons.js";
import PageHeader from "../components/PageHeader.vue";
import { useDebouncedString } from "../composables/useDebouncedRef.js";
import { t } from "../i18n/index.js";
import { clearLogs, isCoreRunning, type StoredLogMessage, store } from "../stores/index.js";

const levels = ["all", "info", "warning", "error", "debug"];
const selectedLevel = ref("all");
const searchQuery = ref("");
const debouncedSearch = useDebouncedString(searchQuery, 100);
const paused = ref(false);
const pausedSnapshot = shallowRef<StoredLogMessage[]>([]);
const paneRef = ref<HTMLElement | null>(null);
const stickToBottom = ref(true);
let scrollFrame: number | null = null;
let disposed = false;

const activeLogs = computed(() => (paused.value ? pausedSnapshot.value : store.logs));

const filteredLogs = computed(() => {
  const query = debouncedSearch.value.trim().toLowerCase();
  const level = selectedLevel.value;
  if (level === "all" && !query) return activeLogs.value;
  return activeLogs.value.filter((log) => {
    const levelMatches = level === "all" || log.type.toLowerCase() === level;
    return levelMatches && (!query || log.payload.toLowerCase().includes(query));
  });
});

function levelIconComponent(type: string): Component {
  const level = type.toLowerCase();
  if (level === "error") return iconComponents.alert;
  if (level === "warning") return iconComponents.warning;
  if (level === "debug") return iconComponents.terminal;
  return iconComponents["check-circle"];
}

function handleClearLogs(): void {
  pausedSnapshot.value = [];
  clearLogs();
}

function onScroll(): void {
  const el = paneRef.value;
  if (!el) return;
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

async function scrollToBottom(): Promise<void> {
  await nextTick();
  if (disposed || paused.value || !stickToBottom.value) return;
  if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    const el = paneRef.value;
    if (el && !disposed && !paused.value && stickToBottom.value) el.scrollTop = el.scrollHeight;
  });
}

function togglePaused(): void {
  if (!paused.value) {
    pausedSnapshot.value = [...store.logs];
  } else {
    pausedSnapshot.value = [];
  }
  paused.value = !paused.value;
  if (!paused.value) void scrollToBottom();
}

watch(
  () => store.logs.at(-1)?.id,
  () => {
    if (!paused.value && stickToBottom.value) void scrollToBottom();
  },
);

onMounted(() => {
  void scrollToBottom();
});

onBeforeUnmount(() => {
  disposed = true;
  if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
});
</script>

<style scoped>
.logs-view {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}
.logs-view > .page-head {
  margin-bottom: 0;
}
.logs-search {
  min-width: 0;
  flex: 1;
}
.level-select {
  width: 112px;
  flex-shrink: 0;
}
.log-clear,
.log-pause {
  min-width: 70px;
}
.log-pause.active,
.log-pause.active:hover:not(:disabled) {
  background: var(--warning-soft);
  border-color: var(--warning-border);
  color: var(--warning);
}
.log-pane {
  min-width: 0;
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  contain: layout paint;
  background: var(--bg-card);
  font-size: 14px;
}
.log-pane:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--accent);
}
.log-empty {
  display: flex;
  min-height: 180px;
  align-items: center;
  justify-content: center;
  padding: 20px;
  font-size: 14px;
  text-align: center;
}
.log-line {
  display: grid;
  min-height: 27px;
  grid-template-columns: max-content 14px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
  padding: 4px var(--page-inset, 30px);
  border-bottom: 1px solid var(--border);
  contain: layout paint style;
  content-visibility: auto;
  contain-intrinsic-size: auto 27px;
}
.log-line:hover {
  background: var(--general-row-hover);
}
.log-time {
  grid-column: 1;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}
.log-icon {
  grid-column: 2;
  align-self: center;
}
.log-payload {
  grid-column: 3;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
}
.log-info .log-icon {
  color: var(--success);
}
.log-warning .log-icon,
.log-warning .log-payload {
  color: var(--warning);
}
.log-error .log-icon,
.log-error .log-payload {
  color: var(--danger);
}
.log-debug .log-icon,
.log-debug .log-payload {
  color: var(--log-debug);
}

@media (max-width: 899px) {
  .logs-view {
    height: calc(100dvh - 78px - var(--dock-h, 0px) - env(safe-area-inset-bottom, 0px));
    min-height: 360px;
  }
  .logs-view > .page-head {
    margin-bottom: 14px;
  }
  .log-pane {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .logs-search,
  .level-select select,
  .log-clear,
  .log-pause {
    min-height: 40px;
  }
  .log-line {
    padding-right: 10px;
    padding-left: 10px;
  }
}

@media (max-width: 480px) {
  .logs-search {
    flex-basis: 100%;
  }
  .log-line {
    display: block;
  }
  .log-time,
  .log-icon {
    display: inline-block;
    margin-right: 6px;
    vertical-align: -2px;
  }
  .log-time {
    vertical-align: baseline;
  }
}
</style>
