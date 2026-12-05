<script setup lang="ts">
import { computed, ref, watch } from "vue";
import FilterBar from "@/components/FilterBar.vue";
import OverviewStats from "@/components/OverviewStats.vue";
import ServerCard from "@/components/ServerCard.vue";
import ServerRow from "@/components/ServerRow.vue";
import WorldMap from "@/components/WorldMap.vue";
import { groupOptions, state, visibleServers } from "@/store/nezha";

type ViewMode = "grid" | "list" | "map";

const VIEW_KEY = "aurora-view";

function detectView(): ViewMode {
  if (state.runtime.forceShowMap) return "map";
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    if (stored === "map" || stored === "grid" || stored === "list") return stored;
  } catch {
    /* ignore */
  }
  return "grid";
}

const view = ref<ViewMode>(detectView());

// ForceShowMap 由面板自定义代码注入，写入 state.runtime 晚于本组件 setup，
// 因此这里持续跟随运行时配置，而不是只在 setup 时读一次。
watch(
  () => state.runtime.forceShowMap,
  (forced) => {
    if (forced) view.value = "map";
  },
);

function setView(next: ViewMode) {
  view.value = next;
  try {
    localStorage.setItem(VIEW_KEY, next);
  } catch {
    /* ignore */
  }
}

const loading = computed(() => !state.receivedOnce && !state.siteError);

function setGroup(id: string) {
  state.filter.group = id;
}

// 当前分组在后端被删掉时回落「全部」，否则列表恒空
watch(groupOptions, (list) => {
  if (state.filter.group === "all") return;
  const exists = list.some((group) => String(group.id) === state.filter.group);
  if (!exists) state.filter.group = "all";
});
</script>

<template>
  <div>
    <div v-if="loading" class="state-block">
      <span class="spinner" />
      <p>正在连接哪吒后端…</p>
      <p style="font-size: 12px; color: var(--text-faint)">
        如果长时间没有响应，请确认反向代理已把 <code>/api/v1</code> 转发到面板。
      </p>
    </div>

    <div v-else-if="state.siteError && !state.receivedOnce" class="state-block">
      <p style="font-weight: 600; color: var(--danger)">无法读取站点信息</p>
      <p style="font-size: 12.5px">{{ state.siteError }}</p>
      <p style="font-size: 12px; color: var(--text-faint)">
        请检查反向代理、面板是否开启了强制登录（force_auth）。
      </p>
    </div>

    <template v-else>
      <OverviewStats />

      <FilterBar />

      <section class="home-toolbar">
        <div class="seg">
          <button
            type="button"
            :class="{ 'is-active': view === 'grid' }"
            @click="setView('grid')"
          >
            卡片视图
          </button>
          <button
            type="button"
            :class="{ 'is-active': view === 'list' }"
            @click="setView('list')"
          >
            列表视图
          </button>
          <button
            type="button"
            :class="{ 'is-active': view === 'map' }"
            @click="setView('map')"
          >
            世界地图
          </button>
        </div>

        <!-- 分组读取显示：与左侧视图切换同排、同款 seg，靠右对齐 -->
        <div v-if="groupOptions.length" class="seg seg--group">
          <button
            type="button"
            :class="{ 'is-active': state.filter.group === 'all' }"
            @click="setGroup('all')"
          >
            全部分组
          </button>
          <button
            v-for="group in groupOptions"
            :key="group.id"
            type="button"
            :class="{ 'is-active': state.filter.group === String(group.id) }"
            @click="setGroup(String(group.id))"
          >
            {{ group.name }}
          </button>
        </div>
      </section>

      <section v-if="view === 'map'" class="extra-body">
        <WorldMap :items="visibleServers" />
      </section>

      <!-- 列表视图：表头 + 行共用同一套列宽，中屏逐级丢列，手机摊平折行 -->
      <section v-else-if="view === 'list'" class="server-list panel">
        <div class="server-list__head">
          <span class="col-node">节点</span>
          <span class="col-os">系统</span>
          <span class="col-cpu">CPU</span>
          <span class="col-mem">内存</span>
          <span class="col-disk">磁盘</span>
          <span class="col-up">上行</span>
          <span class="col-down">下行</span>
          <span class="col-flow">流量</span>
          <span class="col-uptime">运行</span>
        </div>
        <ServerRow
          v-for="item in visibleServers"
          :key="item.server.id"
          :server="item.server"
          :online="item.online"
        />
      </section>

      <section v-else class="server-grid">
        <ServerCard
          v-for="item in visibleServers"
          :key="item.server.id"
          :server="item.server"
          :online="item.online"
        />
      </section>

      <div v-if="!visibleServers.length" class="state-block" style="min-height: 200px">
        <p>没有匹配的节点</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.home-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}

.extra-body {
  margin-top: 12px;
}
</style>
