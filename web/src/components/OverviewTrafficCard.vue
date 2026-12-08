<template>
  <section class="traffic-compact" :aria-label="t('overview.trafficTitle')">
    <div class="traffic-metrics">
      <div class="traffic-metric">
        <span>{{ t('overview.download') }}</span>
        <strong class="mono down-value">{{ formatSpeed(store.traffic.down) }}</strong>
      </div>
      <div class="traffic-metric">
        <span>{{ t('overview.upload') }}</span>
        <strong class="mono up-value">{{ formatSpeed(store.traffic.up) }}</strong>
      </div>
    </div>
    <TrafficChart
      :down="store.traffic.historyDown"
      :up="store.traffic.historyUp"
      :height="104"
      :label="t('overview.trafficTitle')"
    />
    <div class="traffic-totals">
      <span>
        {{ t('overview.totalDown') }}
        <strong class="mono">{{ formatBytes(store.connectionsDownloadTotal) }}</strong>
      </span>
      <span>
        {{ t('overview.totalUp') }}
        <strong class="mono">{{ formatBytes(store.connectionsUploadTotal) }}</strong>
      </span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { t } from "../i18n/index.js";
import { store } from "../stores/index.js";
import { formatBytes, formatSpeed } from "../utils/format.js";
import TrafficChart from "./TrafficChart.vue";
</script>

<style scoped>
.traffic-compact {
  padding: 18px;
}
.traffic-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin: 2px 0 8px;
}
.traffic-metric {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
  padding: 4px 0 8px;
  color: var(--text-muted);
  font-size: 12px;
}
.traffic-metric + .traffic-metric {
  padding-left: 16px;
  border-left: 1px solid var(--border);
}
.traffic-metric > span {
  display: flex;
  align-items: center;
  gap: 6px;
}
.traffic-metric > span::before {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  border-radius: var(--radius-full);
  background: var(--chart-down);
  content: "";
}
.traffic-metric + .traffic-metric > span::before {
  background: var(--chart-up);
}
.traffic-metric strong {
  overflow: hidden;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.025em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.down-value {
  color: var(--chart-down);
}
.up-value {
  color: var(--chart-up);
}
.traffic-totals {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 3px 10px;
  margin-top: 8px;
  color: var(--text-muted);
  font-size: 11px;
}
.traffic-totals strong {
  color: var(--text-secondary);
  font-weight: 500;
}
</style>
