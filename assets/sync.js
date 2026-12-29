// 同步引擎：本机优先，按空间 revision 游标增量同步。
// 服务器对并发修改会保留原笔记并另建“冲突副本”，客户端永远不会静默覆盖。

import {
  getNotes,
  getMeta,
  setMeta,
  normalizeNote,
  bulkPutNotes,
  bulkDeleteNotes,
  markAllNotesDirty,
} from "./db.js";
import { formatTime } from "./util.js";

const DEFAULT_ROOM = "默认笔记";
const CONFIG_KEY = "syncConfig";
const STATE_KEY = "syncState";
const PENDING_KEY = "pendingDeletes";

export function defaultServerUrl() {
  if (location.protocol === "http:" || location.protocol === "https:") {
    return location.origin;
  }
  return "";
}

export function defaultSyncConfig() {
  return {
    enabled: false,
    server: defaultServerUrl(),
    room: DEFAULT_ROOM,
    key: "",
    auto: true,
  };
}

export function normalizeServerUrl(value) {
  let url = String(value || "").trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "http://" + url;
  return url.replace(/\/+$/, "");
}

export function syncTag(config) {
  return `${normalizeServerUrl(config.server)}|${String(config.room || "").trim()}|${String(config.key || "")}`;
}

export async function getPendingDeletes() {
  const value = await getMeta(PENDING_KEY, []);
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item.id === "string")
    .map((item) => ({
      ...normalizeNote({ ...item, deleted: true, dirty: true }),
      deleted: true,
      dirty: true,
    }));
}

export async function savePendingDeletes(list) {
  await setMeta(
    PENDING_KEY,
    (list || []).map((item) => ({
      id: item.id,
      module: item.module,
      type: item.type,
      subcategory: item.subcategory || "",
      title: item.title || "",
      content: item.content || "",
      tags: item.tags || [],
      pinned: Boolean(item.pinned),
      createdAt: item.createdAt || Date.now(),
      updatedAt: item.updatedAt || Date.now(),
      srs: item.srs || { enabled: false },
      sample: Boolean(item.sample),
      deleted: true,
      rev: Math.max(0, Number(item.rev) || 0),
      baseRevision: Math.max(0, Number(item.baseRevision) || 0),
      dirty: true,
    }))
  );
}

function sameContent(a, b) {
  return (
    (a.content || "") === (b.content || "") &&
    (a.title || "") === (b.title || "") &&
    (a.module || "") === (b.module || "") &&
    (a.type || "") === (b.type || "") &&
    (a.subcategory || "") === (b.subcategory || "") &&
    Boolean(a.pinned) === Boolean(b.pinned) &&
    JSON.stringify(a.tags || []) === JSON.stringify(b.tags || []) &&
    JSON.stringify(a.srs || {}) === JSON.stringify(b.srs || {})
  );
}

export class SyncEngine {
  constructor(options = {}) {
    this.onStatus = options.onStatus || (() => {});
    this.onBeforeSync = options.onBeforeSync || (async () => {});
    this.onAfterSync = options.onAfterSync || (async () => {});
    this.onConflict = options.onConflict || (() => {});
    this.config = defaultSyncConfig();
    this.state = { tag: "", cursor: 0, lastSync: 0 };
    this.running = false;
    this.queued = false;
    this.timer = null;
    this.retryTimer = null;
    this.initialized = false;
  }

  async init() {
    const stored = await getMeta(CONFIG_KEY, null);
    this.config = { ...defaultSyncConfig(), ...(stored && typeof stored === "object" ? stored : {}) };
    this.config.server = normalizeServerUrl(this.config.server);
    const state = await getMeta(STATE_KEY, null);
    if (state && typeof state === "object") {
      this.state = {
        tag: String(state.tag || ""),
        cursor: Math.max(0, Number(state.cursor) || 0),
        lastSync: Number(state.lastSync) || 0,
      };
    }
    this.initialized = true;
    this.emitStatus();
    window.addEventListener("online", () => {
      if (this.isEnabled()) this.schedule(1200);
    });
    window.addEventListener("offline", () => {
      if (this.isEnabled()) {
        this.onStatus({ state: "offline", text: "当前离线，恢复网络后会自动同步", lastSync: this.state.lastSync });
      }
    });
  }

  isEnabled() {
    return Boolean(this.config.enabled && this.config.key && this.config.server);
  }

  emitStatus() {
    if (!this.isEnabled()) {
      this.onStatus({ state: "off", text: "仅保存在本机", lastSync: this.state.lastSync });
    } else if (this.running) {
      this.onStatus({ state: "syncing", text: "正在同步…", lastSync: this.state.lastSync });
    } else if (this.state.lastSync) {
      this.onStatus({
        state: "success",
        text: `已同步 · ${formatTime(this.state.lastSync)}`,
        lastSync: this.state.lastSync,
      });
    } else {
      this.onStatus({ state: "idle", text: "等待首次同步", lastSync: 0 });
    }
  }

  async persistState() {
    await setMeta(STATE_KEY, {
      tag: this.state.tag,
      cursor: this.state.cursor,
      lastSync: this.state.lastSync,
    });
  }

  async saveConfig(patch) {
    await this.onBeforeSync();
    const previous = this.config;
    const next = {
      enabled: Boolean(patch.enabled),
      server: normalizeServerUrl(patch.server),
      room: String(patch.room || DEFAULT_ROOM).trim() || DEFAULT_ROOM,
      key: String(patch.key || "").trim(),
      auto: patch.auto !== false,
    };
    const credentialsChanged =
      next.server !== previous.server || next.room !== previous.room || next.key !== previous.key;
    this.config = next;
    await setMeta(CONFIG_KEY, next);

    if (credentialsChanged) {
      // 新空间：游标清零，本机全部笔记按“待上传”重新合并。服务端若已有同名笔记会生成冲突副本。
      this.state = { tag: syncTag(next), cursor: 0, lastSync: 0 };
      await markAllNotesDirty();
      const pending = await getPendingDeletes();
      if (pending.length) {
        await savePendingDeletes(pending.map((item) => ({ ...item, rev: 0, baseRevision: 0 })));
      }
      await this.persistState();
    }
    this.emitStatus();
    return next;
  }

  schedule(delay = 1200) {
    if (!this.isEnabled() || !this.config.auto) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.syncNow({ manual: false }).catch(() => {});
    }, delay);
  }

  async syncNow({ manual = false } = {}) {
    if (this.running) {
      this.queued = true;
      if (manual) this.onStatus({ state: "syncing", text: "正在同步…", lastSync: this.state.lastSync });
      return { busy: true };
    }
    this.running = true;
    this.queued = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      if (!this.isEnabled()) {
        this.emitStatus();
        return { ok: false, error: "请先在同步设置中完成同步配置" };
      }
      if (!navigator.onLine) {
        const error = new Error("当前离线，无法同步");
        this.onStatus({ state: "offline", text: error.message, lastSync: this.state.lastSync });
        return { ok: false, error: error.message };
      }
      this.onStatus({
        state: "syncing",
        text: manual ? "正在同步…" : "正在自动同步…",
        lastSync: this.state.lastSync,
      });
      await this.onBeforeSync();

      const tag = syncTag(this.config);
      if (this.state.tag !== tag) {
        // 配置在别处被修改或旧版本数据：以“合并到新空间”的方式对齐
        this.state = { tag, cursor: 0, lastSync: this.state.lastSync };
        await markAllNotesDirty();
        const pending = await getPendingDeletes();
        if (pending.length) {
          await savePendingDeletes(pending.map((item) => ({ ...item, rev: 0, baseRevision: 0 })));
        }
        await this.persistState();
      }

      let attempt = 0;
      while (attempt < 2) {
        attempt += 1;
        const result = await this.requestOnce();
        if (result.reset) {
          // 服务器数据被重置或空间不匹配：把本机全部笔记重新上传恢复，不丢本机内容。
          this.state = { tag, cursor: 0, lastSync: this.state.lastSync };
          await markAllNotesDirty();
          const pending = await getPendingDeletes();
          if (pending.length) {
            await savePendingDeletes(pending.map((item) => ({ ...item, rev: 0, baseRevision: 0 })));
          }
          await this.persistState();
          continue;
        }
        const applied = await this.applyResult(result);
        if (applied && applied.ok) {
          if (result.conflictCount > 0) this.onConflict(result);
          await this.onAfterSync();
          return { ok: true, conflictCount: result.conflictCount || 0, applied };
        }
        this.onStatus({ state: "error", text: "同步结果写入失败，请重试", lastSync: this.state.lastSync });
        return { ok: false, error: "同步结果写入失败" };
      }
      this.onStatus({ state: "error", text: "同步状态异常，请重试", lastSync: this.state.lastSync });
      return { ok: false, error: "同步状态异常，请重试" };
    } catch (error) {
      const message = error && error.message ? error.message : "同步失败";
      this.onStatus({ state: "error", text: message, lastSync: this.state.lastSync });
      return { ok: false, error: message };
    } finally {
      this.running = false;
      if (this.queued) {
        this.queued = false;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.syncNow({ manual: false }).catch(() => {});
        }, 700);
      }
    }
  }

  async requestOnce() {
    const dirtyNotes = (await getNotes()).filter((note) => note.dirty);
    const pending = await getPendingDeletes();
    const payloadNotes = [
      ...dirtyNotes.map((note) => ({ ...note, deleted: false, dirty: true })),
      ...pending.map((note) => ({ ...note, deleted: true, dirty: true })),
    ];
    this._sentSnapshots = new Map(payloadNotes.map((note) => [note.id, { ...note }]));
    this._sentUpdatedAt = new Map(payloadNotes.map((note) => [note.id, note.updatedAt]));
    this._sentIds = new Set(payloadNotes.map((note) => note.id));
    this._sentPendingIds = new Set(pending.map((note) => note.id));

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    let response;
    try {
      response = await fetch(`${normalizeServerUrl(this.config.server)}/api/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: this.config.room,
          key: this.config.key,
          cursor: this.state.cursor,
          notes: payloadNotes,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (error && error.name === "AbortError") throw new Error("同步超时，请检查电脑和 Wi-Fi");
      throw new Error("无法连接电脑：请确认手机和电脑在同一 Wi-Fi，且电脑上的「上岸手记」服务正在运行");
    } finally {
      clearTimeout(timeout);
    }

    let data = null;
    try {
      data = await response.json();
    } catch (_error) {
      throw new Error("同步服务返回了无法识别的内容");
    }
    if (!response.ok || !data || !data.ok) {
      throw new Error((data && data.error) || `同步失败（${response.status}）`);
    }
    return data;
  }

  async applyResult(result) {
    const now = Date.now();
    const results = new Map((result.results || []).map((item) => [item.id, item]));
    const responseNoteIds = new Set((result.notes || []).map((n) => n.id));

    // 1) 先结算本轮发送的删除请求，得到“仍然有效”的待删除集合。
    let pending = await getPendingDeletes();
    const resolvedPending = new Set();
    for (const item of pending) {
      if (!this._sentPendingIds || !this._sentPendingIds.has(item.id)) continue;
      if (results.has(item.id) || responseNoteIds.has(item.id)) resolvedPending.add(item.id);
    }
    if (resolvedPending.size) {
      pending = pending.filter((item) => !resolvedPending.has(item.id));
    }
    let pendingChanged = resolvedPending.size > 0;
    const blockedIds = new Set(pending.map((item) => item.id));

    const localNotes = await getNotes();
    const localMap = new Map(localNotes.map((note) => [note.id, note]));
    const toPut = [];
    const toDelete = [];

    for (const raw of result.notes || []) {
      const remote = normalizeNote({ ...raw, dirty: false, baseRevision: raw.rev || 0 });
      const local = localMap.get(remote.id);
      const snapshot = this._sentSnapshots ? this._sentSnapshots.get(remote.id) : null;

      // 同步过程中用户又删除了它：不要把它写回来；若它是本轮刚被服务器接受的新版本，
      // 把删除请求的基准版本推进到新版本，下一轮即可安全删除。
      if (blockedIds.has(remote.id)) {
        const pendingItem = pending.find((item) => item.id === remote.id);
        if (pendingItem && snapshot && sameContent(remote, snapshot) && remote.rev > pendingItem.baseRevision) {
          pendingItem.baseRevision = remote.rev;
          pendingItem.rev = remote.rev;
          pendingChanged = true;
        }
        continue;
      }

      if (local && local.dirty) {
        const sentAt = this._sentUpdatedAt ? this._sentUpdatedAt.get(remote.id) : undefined;
        const wasSent = sentAt !== undefined;
        const changedDuringSync = wasSent ? local.updatedAt > sentAt : true;
        if (changedDuringSync) {
          // 本机在请求发出后又改了：不要用旧响应覆盖它。
          // 如果服务器当前版本恰好就是本轮发出的版本，则推进基准版本，避免下一轮被当成冲突。
          if (wasSent && snapshot && sameContent(remote, snapshot)) {
            toPut.push({
              ...local,
              rev: remote.rev,
              baseRevision: remote.rev,
              dirty: true,
            });
          }
          continue;
        }
      }

      if (remote.deleted) {
        toDelete.push(remote.id);
      } else {
        toPut.push({ ...remote, dirty: false, rev: remote.rev, baseRevision: remote.rev });
      }
    }

    if (toPut.length) await bulkPutNotes(toPut);
    if (toDelete.length) await bulkDeleteNotes(toDelete);

    if (pendingChanged) await savePendingDeletes(pending);

    this.state = {
      tag: syncTag(this.config),
      cursor: Number(result.cursor) || 0,
      lastSync: now,
    };
    await this.persistState();
    this.onStatus({
      state: "success",
      text: `已同步 · ${formatTime(now)}`,
      lastSync: now,
    });
    return { ok: true, putCount: toPut.length, deleteCount: toDelete.length, conflictCount: result.conflictCount || 0 };
  }
}
