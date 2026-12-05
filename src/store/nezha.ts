import { computed, markRaw, reactive, shallowRef } from "vue";
import { fetchServerGroup, fetchSetting, wsServerUrl } from "@/api/client";
import type {
  NezhaServer,
  ServerGroup,
} from "@/api/types";
import { injectCustomCode, readRuntimeConfig, type AuroraRuntimeConfig } from "@/utils/inject";
import { isServerOnline } from "@/utils/format";
import { accessToken, clearAccessToken } from "@/utils/auth";

export type StatusFilter = "all" | "online" | "offline";
export type SortKey =
  | "default"
  | "name"
  | "cpu"
  | "mem"
  | "disk"
  | "up"
  | "down"
  | "net_in_transfer"
  | "net_out_transfer"
  | "transfer"
  | "tcp_conn"
  | "uptime";

export interface PreparedServer {
  server: NezhaServer;
  online: boolean;
}

const MAX_RECONNECT_DELAY = 15000;

/** 配置了访问令牌后，连续被拒绝的 WebSocket 连接次数 */
let tokenRejectCount = 0;

export const state = reactive({
  /* 站点信息 */
  siteName: "Nezha Aurora",
  siteDesc: "",
  siteLoaded: false,
  siteError: "" as string | null,
  version: "",
  tsdbEnabled: false,
  runtime: {
    links: [],
    forceShowMap: false,
  } as AuroraRuntimeConfig,

  /* 实时状态 */
  now: 0,
  /** 整阵替换 + markRaw，避免 WS 推送把每个 server 深度代理（P1） */
  servers: shallowRef<NezhaServer[]>([]),
  /** 注意：后端 WS 的 online 字段是在线「用户」数，不是在线节点数 */
  onlineUsers: 0,
  wsConnected: false,
  receivedOnce: false,

  /* 静态数据 */
  groups: [] as ServerGroup[],

  /* 视图状态 */
  filter: {
    group: "all" as string,
    status: "all" as StatusFilter,
    keyword: "",
    sortKey: "default" as SortKey,
    sortAsc: false,
  },
});

let started = false;
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;

async function loadSite() {
  try {
    const setting = await fetchSetting();
    state.siteName = setting?.config?.site_name || "Nezha Aurora";
    state.version = setting?.version || "";
    state.tsdbEnabled = Boolean(setting?.tsdb_enabled);
    state.siteError = null;

    if (setting?.config?.language) {
      document.documentElement.lang = setting.config.language.replace("_", "-");
    }

    const customCode = setting?.config?.custom_code || "";
    if (customCode) {
      // 自定义代码里可能写入 window.CustomLogo 等变量，需先执行再读取
      await injectCustomCode(customCode);
    }
    state.runtime = readRuntimeConfig();
    state.siteDesc = state.runtime.desc || "";
  } catch (error) {
    state.siteError = error instanceof Error ? error.message : String(error);
    console.error("[Aurora] 读取站点设置失败", error);
  } finally {
    state.siteLoaded = true;
  }
}

async function loadGroups() {
  try {
    const groups = await fetchServerGroup();
    state.groups = Array.isArray(groups) ? groups : [];
  } catch (error) {
    console.error("[Aurora] 读取分组失败", error);
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = Math.min(1000 * 2 ** reconnectAttempts, MAX_RECONNECT_DELAY);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWs();
  }, delay);
}

/** 面板的 public_note 是静态配置，但 WS 推送会裁剪字段；缓存最近一次非空值避免徽章闪没 */
const noteCache = new Map<number, string>();
const NOTE_CACHE_LIMIT = 500;

/** 写入缓存并限制容量：Map 保持插入顺序，超出时淘汰最早项 */
function rememberNote(id: number, note: string) {
  noteCache.set(id, note);
  if (noteCache.size > NOTE_CACHE_LIMIT) {
    const oldest = noteCache.keys().next().value;
    if (oldest !== undefined) noteCache.delete(oldest);
  }
}

function applyPayload(payload: { now: number; online?: number; servers?: NezhaServer[] }) {
  if (typeof payload.now === "number") state.now = payload.now;
  if (Array.isArray(payload.servers)) {
    const next = payload.servers.map((server) => {
      const hasNoteField = Object.prototype.hasOwnProperty.call(server, "public_note");
      if (server.public_note) {
        rememberNote(server.id, server.public_note);
        return server;
      }
      // public_note 字段完全不存在＝WS 对无权限观众的裁剪，保留缓存避免徽章闪没；
      // 字段明确存在且为空＝面板真的清空，才失效缓存。
      if (hasNoteField) {
        noteCache.delete(server.id);
        return server;
      }
      const cached = noteCache.get(server.id);
      return cached === undefined ? server : { ...server, public_note: cached };
    });
    state.servers = markRaw(next);
  }
  if (typeof payload.online === "number") state.onlineUsers = payload.online;
  state.receivedOnce = true;
}

function connectWs() {
  // CLOSING 也算“活跃”：此时旧 socket 尚未触发 onclose，若允许新建会短暂出现两条连接。
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING ||
      socket.readyState === WebSocket.CLOSING)
  ) {
    return;
  }

  try {
    socket = new WebSocket(wsServerUrl());
  } catch (error) {
    console.error("[Aurora] WebSocket 创建失败", error);
    scheduleReconnect();
    return;
  }

  socket.onopen = () => {
    state.wsConnected = true;
    reconnectAttempts = 0;
    tokenRejectCount = 0;
  };

  socket.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    try {
      applyPayload(JSON.parse(event.data));
    } catch (error) {
      console.error("[Aurora] 解析实时数据失败", error);
    }
  };

  socket.onclose = (event) => {
    // 只处理当前 socket 的关闭事件：旧连接迟到的回调不能清掉新连接。
    if (event.target !== socket) return;
    state.wsConnected = false;
    socket = null;

    // 令牌失效（过期或被吊销）时后端会持续拒绝连接，这里自动退回访客模式，
    // 避免一个失效令牌导致整站拿不到数据；访客模式仍能正常展示实时状态。
    if (accessToken.value && ++tokenRejectCount >= 3) {
      console.warn("[Aurora] 访问令牌疑似失效，已回退为访客模式");
      clearAccessToken();
      tokenRejectCount = 0;
    }

    scheduleReconnect();
  };

  socket.onerror = (event) => {
    if (event.target !== socket) return;
    state.wsConnected = false;
  };
}

/** 惰性启动：多次调用只会初始化一次 */
export function initStore() {
  if (started) return;
  started = true;

  void loadSite();
  void loadGroups();

  connectWs();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (!socket || socket.readyState === WebSocket.CLOSED) {
        reconnectAttempts = 0;
        connectWs();
      }
    }
  });
}

/* ---------------- 派生数据 ---------------- */

/** 在线判定只算一次，供 onlineServers / preparedServers 共用（F） */
const onlineFlags = computed(() => {
  const flags = new Map<number, boolean>();
  for (const server of state.servers) flags.set(server.id, isServerOnline(state.now, server));
  return flags;
});

/** 在线节点数：必须按 last_active 自行判定（后端 online 字段是在线用户数） */
export const onlineServers = computed(() => {
  let count = 0;
  for (const online of onlineFlags.value.values()) if (online) count += 1;
  return count;
});

/** 分组列表：按后端 id 索引，避免同名分组互相覆盖 */
export const groupOptions = computed<{ id: number; name: string; count: number }[]>(() => {
  const list: { id: number; name: string; count: number }[] = [];
  for (const item of state.groups) {
    const id = item.group?.id;
    const name = (item.group?.name || "").trim();
    if (typeof id !== "number" || !name) continue;
    list.push({ id, name, count: Array.isArray(item.servers) ? item.servers.length : 0 });
  }
  return list;
});

const groupIdMap = computed(() => {
  const map = new Map<number, Set<number>>();
  for (const item of state.groups) {
    const id = item.group?.id;
    if (typeof id !== "number") continue;
    map.set(id, new Set(Array.isArray(item.servers) ? item.servers : []));
  }
  return map;
});

/** 当前分组内的服务器 + 在线状态；分组被删除（id 找不到）时回落到全部 */
export const preparedServers = computed<PreparedServer[]>(() => {
  const activeId = Number(state.filter.group);
  const groupIds =
    state.filter.group === "all" || !groupIdMap.value.has(activeId)
      ? null
      : groupIdMap.value.get(activeId)!;
  return state.servers
    .filter((server) => (groupIds ? groupIds.has(server.id) : true))
    .map((server) => ({ server, online: onlineFlags.value.get(server.id) ?? false }));
});

/** 概览统计（基于当前分组） */
export const summary = computed(() => {
  let online = 0;
  let offline = 0;
  let upSpeed = 0;
  let downSpeed = 0;
  let upTotal = 0;
  let downTotal = 0;

  for (const item of preparedServers.value) {
    if (!item.online) {
      offline += 1;
      continue;
    }
    online += 1;
    upSpeed += item.server.state?.net_out_speed || 0;
    downSpeed += item.server.state?.net_in_speed || 0;
    upTotal += item.server.state?.net_out_transfer || 0;
    downTotal += item.server.state?.net_in_transfer || 0;
  }

  return { online, offline, total: preparedServers.value.length, upSpeed, downSpeed, upTotal, downTotal };
});

/** 过滤 + 排序后的服务器列表 */
export const visibleServers = computed<PreparedServer[]>(() => {
  const { status, keyword, sortKey, sortAsc } = state.filter;
  const kw = keyword.trim().toLowerCase();

  let list = preparedServers.value;

  if (status !== "all") {
    list = list.filter((item) => (status === "online" ? item.online : !item.online));
  }

  if (kw) {
    list = list.filter((item) => {
      const s = item.server;
      return (
        s.name.toLowerCase().includes(kw) ||
        (s.host?.platform || "").toLowerCase().includes(kw) ||
        (s.public_note || "").toLowerCase().includes(kw)
      );
    });
  }

  if (sortKey === "default") {
    return [...list].sort((a, b) => Number(b.online) - Number(a.online));
  }

  const metric = (item: PreparedServer): number | string => {
    const { server, online } = item;
    switch (sortKey) {
      case "name":
        return server.name || "";
      case "cpu":
        return server.state?.cpu || 0;
      case "mem":
        return (server.state?.mem_used || 0) / (server.host?.mem_total || 1);
      case "disk":
        return (server.state?.disk_used || 0) / (server.host?.disk_total || 1);
      case "up":
        return server.state?.net_out_speed || 0;
      case "down":
        return server.state?.net_in_speed || 0;
      case "net_in_transfer":
        return server.state?.net_in_transfer || 0;
      case "net_out_transfer":
        return server.state?.net_out_transfer || 0;
      case "transfer":
        return (server.state?.net_in_transfer || 0) + (server.state?.net_out_transfer || 0);
      case "tcp_conn":
        return server.state?.tcp_conn_count || 0;
      case "uptime":
        return online ? server.state?.uptime || 0 : -1;
      default:
        return 0;
    }
  };

  // Schwartzian：每个节点的 metric key 只算一次，避免 sort 回调里 O(n log n) 次 switch（P3）
  return [...list]
    .map((item) => ({ item, key: metric(item) }))
    .sort((a, b) => {
      // 离线服务器始终排在后面（名称排序时除外）
      if (sortKey !== "name") {
        if (a.item.online !== b.item.online) return a.item.online ? -1 : 1;
      }
      let result: number;
      if (typeof a.key === "string" || typeof b.key === "string") {
        result = String(a.key).localeCompare(String(b.key), "zh-CN");
      } else {
        result = Number(a.key) - Number(b.key);
      }
      return sortAsc ? result : -result;
    })
    .map((entry) => entry.item);
});


export const serverById = computed(() => {
  const map = new Map<number, NezhaServer>();
  for (const server of state.servers) map.set(server.id, server);
  return map;
});
