<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import type { NezhaServer } from "@/api/types";
import OsIcon from "./OsIcon.vue";
import {
  countryFlag,
  formatBytes,
  formatSpeed,
  formatUptimeShort,
  getOsName,
  percent,
  usageLevel,
} from "@/utils/format";

const props = defineProps<{
  server: NezhaServer;
  online: boolean;
}>();

const router = useRouter();

const clamp = (value: number) => Math.min(100, Math.max(0, value || 0));

const cpu = computed(() => clamp(Number(props.server.state?.cpu) || 0));
const mem = computed(() => clamp(percent(props.server.state?.mem_used, props.server.host?.mem_total)));
const disk = computed(() => clamp(percent(props.server.state?.disk_used, props.server.host?.disk_total)));

const flagCode = computed(() => {
  const code = (props.server.country_code || "").trim().toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : "";
});
const flag = computed(() => countryFlag(props.server.country_code));
const osName = computed(() => getOsName(props.server.host?.platform));
const arch = computed(() => props.server.host?.arch || "");

/** 离线时所有实时指标统一显示 "-"，与卡片视图保持一致 */
function live<T>(value: T, fallback: T): T {
  return props.online ? value : fallback;
}

const cpuText = computed(() => live(`${cpu.value.toFixed(1)}%`, "-"));
const memText = computed(() => live(`${mem.value.toFixed(1)}%`, "-"));
const diskText = computed(() => live(`${disk.value.toFixed(1)}%`, "-"));

const upText = computed(() => live(formatSpeed(props.server.state?.net_out_speed), "-"));
const downText = computed(() => live(formatSpeed(props.server.state?.net_in_speed), "-"));

const flowText = computed(() =>
  live(
    `${formatBytes(props.server.state?.net_out_transfer, 1)}↑ ${formatBytes(props.server.state?.net_in_transfer, 1)}↓`,
    "-",
  ),
);

const uptimeText = computed(() => live(formatUptimeShort(props.server.state?.uptime), "失联"));

function open() {
  router.push(`/server/${props.server.id}`);
}
</script>

<template>
  <div
    class="server-row"
    :class="{ 'server-row--offline': !online }"
    role="link"
    tabindex="0"
    @click="open"
    @keydown.enter="open"
    @keydown.space.prevent="open"
  >
    <div class="server-row__main col-node">
      <i class="dot" :class="online ? 'dot--online' : 'dot--offline'" />
      <span v-if="flagCode" class="server-row__flag fi" :class="`fi-${flagCode}`" :title="flag" />
      <span v-else-if="flag" class="server-row__flag">{{ flag }}</span>
      <span class="server-row__name">{{ server.name }}</span>
      <span class="badge" :class="online ? 'badge--online' : 'badge--offline'">
        {{ online ? "在线" : "离线" }}
      </span>
    </div>

    <div class="server-row__os col-os">
      <OsIcon :platform="server.host?.platform" />
      <span class="server-row__os-text">{{ osName }}</span>
      <span v-if="arch" class="server-row__arch">{{ arch }}</span>
    </div>

    <div class="server-row__metric col-cpu">
      <span class="server-row__value num">{{ cpuText }}</span>
      <span class="server-row__bar">
        <i class="bar__fill" :class="`bar__fill--${usageLevel(cpu)}`" :style="{ width: `${cpu}%` }" />
      </span>
    </div>

    <div class="server-row__metric col-mem">
      <span class="server-row__value num">{{ memText }}</span>
      <span class="server-row__bar">
        <i class="bar__fill" :class="`bar__fill--${usageLevel(mem)}`" :style="{ width: `${mem}%` }" />
      </span>
    </div>

    <div class="server-row__metric col-disk">
      <span class="server-row__value num">{{ diskText }}</span>
      <span class="server-row__bar">
        <i class="bar__fill" :class="`bar__fill--${usageLevel(disk)}`" :style="{ width: `${disk}%` }" />
      </span>
    </div>

    <div class="server-row__net col-up" :class="online ? 'server-row__net--up' : 'server-row__net--idle'">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
      <span class="num">{{ upText }}</span>
    </div>

    <div class="server-row__net col-down" :class="online ? 'server-row__net--down' : 'server-row__net--idle'">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 5v14M19 12l-7 7-7-7" />
      </svg>
      <span class="num">{{ downText }}</span>
    </div>

    <div class="server-row__flow num col-flow">{{ flowText }}</div>

    <div class="server-row__uptime num col-uptime">{{ uptimeText }}</div>
  </div>
</template>
