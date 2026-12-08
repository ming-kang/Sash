<template>
  <div>
    <PageHeader :title="t('page.rules')">
      <div class="search-box rule-search">
        <Icon name="search" :size="13" />
        <input
          v-model="searchQuery"
          type="search"
          :aria-label="t('rules.searchPlaceholder')"
          :placeholder="t('rules.searchPlaceholder')"
        />
      </div>
      <span class="badge badge-neutral">{{ t('common.rulesCount', { n: formatCount(matchedCount) }) }}</span>
    </PageHeader>

    <div class="table-wrap rule-list">
      <table class="data-table">
        <thead>
          <tr>
            <th class="idx">{{ t('rules.colIndex') }}</th>
            <th>{{ t('rules.colType') }}</th>
            <th>{{ t('rules.colPayload') }}</th>
            <th class="rule-target">{{ t('rules.colTarget') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in pagedRules" :key="entry.key">
            <td class="cell-mono text-muted idx">{{ entry.originalIndex + 1 }}</td>
            <td class="rule-type">
              <span class="badge badge-neutral">{{ entry.rule.type }}</span>
            </td>
            <td class="cell-mono rule-payload">
              <MiddleTruncate :text="entry.rule.payload || '-'" :tail="16" />
            </td>
            <td class="rule-target">
              <span class="badge" :class="targetBadge(entry.rule.proxy)">{{ entry.rule.proxy }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="!isCoreRunning"
        icon="list-filter"
        :title="t('rules.coreStopped')"
      />
      <div
        v-else-if="!store.resourceLoaded.rules"
        class="skeleton-rows"
        aria-busy="true"
        role="status"
      >
        <span
          v-for="w in [72, 58, 80, 64, 48]"
          :key="w"
          class="skeleton"
          :style="{ width: `${w}%` }"
          aria-hidden="true"
        />
        <span class="sr-only">{{ t('common.loading') }}</span>
      </div>
      <EmptyState
        v-else-if="matchedCount === 0"
        icon="list-filter"
        :title="debouncedSearch.trim() ? t('rules.emptyMatch') : t('rules.empty')"
      />
    </div>

    <PaginationFooter v-model:page="currentPage" :pages="totalPages" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import MiddleTruncate from "../components/MiddleTruncate.vue";
import PageHeader from "../components/PageHeader.vue";
import PaginationFooter from "../components/PaginationFooter.vue";
import { useDebouncedString } from "../composables/useDebouncedRef.js";
import { t } from "../i18n/index.js";
import { isCoreRunning, store } from "../stores/index.js";
import type { RuleItem } from "../types/index.js";
import { formatCount } from "../utils/format.js";

const PAGE_SIZE = 80;
const searchKeyCache = new WeakMap<readonly RuleItem[], string[]>();

function searchKeysFor(rules: readonly RuleItem[]): string[] {
  let keys = searchKeyCache.get(rules);
  if (!keys) {
    keys = new Array<string>(rules.length);
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i]!;
      keys[i] = `${rule.type ?? ""}\u0000${rule.payload ?? ""}\u0000${rule.proxy ?? ""}`.toLowerCase();
    }
    searchKeyCache.set(rules, keys);
  }
  return keys;
}

function targetBadge(proxy: string): string {
  if (proxy.startsWith("REJECT")) return "badge-danger";
  if (proxy === "DIRECT") return "badge-neutral";
  return "badge-accent";
}

const searchQuery = ref("");
const debouncedSearch = useDebouncedString(searchQuery, 100);
const currentPage = ref(1);

const matchedIndices = computed<number[] | null>(() => {
  const query = debouncedSearch.value.trim().toLowerCase();
  if (!query) return null;
  const keys = searchKeysFor(store.rules);
  const matches: number[] = [];
  for (let i = 0; i < keys.length; i++) {
    if (keys[i]!.includes(query)) matches.push(i);
  }
  return matches;
});

const matchedCount = computed(() =>
  matchedIndices.value ? matchedIndices.value.length : store.rules.length,
);
const totalPages = computed(() => Math.max(1, Math.ceil(matchedCount.value / PAGE_SIZE)));
const pagedRules = computed(() => {
  const rules = store.rules;
  const start = (currentPage.value - 1) * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, matchedCount.value);
  const indices = matchedIndices.value;
  const entries = [];
  for (let i = start; i < end; i++) {
    const originalIndex = indices ? indices[i]! : i;
    const rule = rules[originalIndex]!;
    entries.push({
      rule,
      originalIndex,
      key: `${rule.type}\u0000${rule.payload}\u0000${rule.proxy}\u0000${originalIndex}`,
    });
  }
  return entries;
});

watch(debouncedSearch, () => {
  currentPage.value = 1;
});
watch(
  () => store.rules,
  () => {
    currentPage.value = 1;
  },
);
watch(
  totalPages,
  (pages) => {
    currentPage.value = Math.min(currentPage.value, pages);
  },
  { immediate: true },
);
</script>

<style scoped>
.rule-search {
  width: 280px;
}
.rule-list {
  border-radius: var(--radius-lg);
}
.data-table th,
.data-table td {
  padding-top: 9px;
  padding-bottom: 9px;
}
.idx {
  width: 64px;
}
.rule-type {
  width: 180px;
}
.rule-payload {
  max-width: 0;
  white-space: nowrap;
}
.skeleton-rows {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 16px;
}
.rule-target {
  width: 1%;
  text-align: right;
  white-space: nowrap;
}
.rule-target .badge {
  display: inline-block;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
}

@media (max-width: 760px) {
  :deep(.page-head-actions) {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .rule-search {
    width: min(260px, 100%);
    min-height: 40px;
  }
  .data-table thead {
    display: none;
  }
  .data-table,
  .data-table tbody {
    display: block;
  }
  .data-table tbody tr {
    display: grid;
    grid-template-areas:
      "type idx"
      "payload target";
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px 12px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
  }
  .data-table tbody tr:last-child {
    border-bottom: 0;
  }
  .data-table td {
    width: auto;
    max-width: none;
    padding: 0;
    border: 0;
  }
  .idx {
    grid-area: idx;
    font-size: 12px;
    text-align: right;
  }
  .rule-type {
    grid-area: type;
  }
  .rule-payload {
    grid-area: payload;
    font-size: 13px;
  }
  .rule-target {
    grid-area: target;
    justify-self: end;
  }
  .rule-target .badge {
    max-width: 55vw;
  }
}

@media (max-width: 480px) {
  :deep(.page-head) {
    flex-direction: column;
  }
  :deep(.page-head-actions) {
    width: 100%;
    justify-content: flex-start;
  }
  .rule-search {
    width: 100%;
    flex-basis: 100%;
  }
}
</style>
