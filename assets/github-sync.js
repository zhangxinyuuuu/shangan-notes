// GitHub 远端同步：站点托管在 GitHub Pages，数据写入一个私有仓库的 notes.json。
// 浏览器直接调用 GitHub REST API；手机端只需要一次令牌配置，不需要登录 GitHub。
// 同步合并规则与 server.py 保持一致，避免多端并发时静默覆盖笔记。

import { SyncEngine, getPendingDeletes, savePendingDeletes, syncTag } from "./sync.js";
import { getNotes, getMeta, setMeta, normalizeNote, markAllNotesDirty } from "./db.js";

const API_BASE = "https://api.github.com";
const CONFIG_KEY = "githubSyncConfig";
const STATE_KEY = "githubSyncState";
const DEFAULT_OWNER = "zhangxinyuuuu";
const DEFAULT_REPO = "shangan-notes-data";
const DEFAULT_BRANCH = "main";
const DEFAULT_PATH = "notes.json";
const REQUEST_TIMEOUT_MS = 60000;
const MAX_WRITE_ATTEMPTS = 4;
const SCHEMA_VERSION = 1;

function contentType(value) {
  return String(value || "").trim().replace(/^\/+|\/+$/g, "");
}

function inferOwnerAndRepo() {
  const hostname = String(location.hostname || "").toLowerCase();
  if (hostname.endsWith(".github.io")) {
    const owner = hostname.slice(0, -".github.io".length);
    const firstPath = location.pathname.split("/").filter(Boolean)[0];
    const siteRepo = firstPath ? decodeURIComponent(firstPath) : "shangan-notes";
    return { owner: owner || DEFAULT_OWNER, repo: `${siteRepo}-data` };
  }
  return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
}

function deriveConfig(raw) {
  const fallback = inferOwnerAndRepo();
  const config = { ...(raw || {}) };
  config.owner = String(config.owner || "").trim() || fallback.owner;
  config.repo = String(config.repo || "").trim() || fallback.repo;
  config.branch = String(config.branch || "").trim() || DEFAULT_BRANCH;
  config.path = contentType(config.path) || DEFAULT_PATH;
  config.token = String(config.token || "").trim();
  config.enabled = Boolean(config.enabled);
  config.auto = config.auto !== false;
  // 让基类 SyncEngine 的 syncTag / applyResult 继续工作。
  config.server = "github";
  config.room = `${config.owner}/${config.repo}@${config.branch}:${config.path}`;
  config.key = "github";
  return config;
}

export function defaultGitHubConfig() {
  return deriveConfig({ enabled: false, token: "", auto: true });
}

export function githubRepoLabel(config) {
  const c = deriveConfig(config || {});
  return `${c.owner}/${c.repo}`;
}

export class GitHubSyncEngine extends SyncEngine {
  constructor(options = {}) {
    super(options);
    this.provider = "github";
    this.config = defaultGitHubConfig();
    this.state = { tag: "", cursor: 0, lastSync: 0 };
    this.pollIntervalMs = 60000;
  }

  async init() {
    const stored = await getMeta(CONFIG_KEY, null);
    this.config = deriveConfig({ ...defaultGitHubConfig(), ...(stored && typeof stored === "object" ? stored : {}) });
    await setMeta(CONFIG_KEY, this.config);
    const storedState = await getMeta(STATE_KEY, null);
    if (storedState && typeof storedState === "object") {
      this.state = {
        tag: String(storedState.tag || ""),
        cursor: Math.max(0, Number(storedState.cursor) || 0),
        lastSync: Number(storedState.lastSync) || 0,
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
    return Boolean(
      this.config.enabled &&
        this.config.token &&
        this.config.owner &&
        this.config.repo &&
        this.config.branch &&
        this.config.path
    );
  }

  async persistState() {
    await setMeta(STATE_KEY, {
      tag: this.state.tag,
      cursor: this.state.cursor,
      lastSync: this.state.lastSync,
    });
  }

  async saveConfig(patch = {}) {
    await this.onBeforeSync();
    const previous = this.config;
    const next = deriveConfig({
      ...previous,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : previous.enabled,
      auto: patch.auto !== undefined ? patch.auto !== false : previous.auto,
      token: patch.token !== undefined ? String(patch.token || "").trim() : previous.token,
      owner: patch.owner !== undefined ? String(patch.owner || "").trim() : previous.owner,
      repo: patch.repo !== undefined ? String(patch.repo || "").trim() : previous.repo,
      branch: patch.branch !== undefined ? String(patch.branch || "").trim() : previous.branch,
      path: patch.path !== undefined ? String(patch.path || "").trim() : previous.path,
    });
    const spaceChanged =
      next.owner !== previous.owner ||
      next.repo !== previous.repo ||
      next.branch !== previous.branch ||
      next.path !== previous.path;
    this.config = next;
    await setMeta(CONFIG_KEY, next);

    if (spaceChanged) {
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

  // 让轮询间隔可以由引擎决定；app.js 也会读取这个值。
  async requestOnce() {
    const remoteFirst = await this._readRemote();
    const allLocal = (await getNotes()).filter((note) => !note.deleted);
    const pending = await getPendingDeletes();
    // 远端文件第一次创建时发送全部本机笔记，避免只有 dirty 笔记被上传而丢失旧数据。
    const outgoing = remoteFirst ? allLocal.filter((note) => note.dirty) : allLocal;

    const payloadMap = new Map();
    for (const note of outgoing) {
      const normalized = normalizeNote(note);
      payloadMap.set(note.id, { ...normalized, deleted: false, dirty: true });
    }
    for (const note of pending) {
      const normalized = normalizeNote({ ...note, deleted: true, dirty: true });
      payloadMap.set(note.id, { ...normalized, deleted: true, dirty: true });
    }
    const payloadNotes = Array.from(payloadMap.values());

    this._sentSnapshots = new Map(payloadNotes.map((note) => [note.id, { ...note }]));
    this._sentUpdatedAt = new Map(payloadNotes.map((note) => [note.id, note.updatedAt]));
    this._sentIds = new Set(payloadNotes.map((note) => note.id));
    this._sentPendingIds = new Set(pending.map((note) => note.id));

    let remote = remoteFirst;
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) remote = await this._readRemote();

      const previousCursor = this.state.cursor;
      if (remote && previousCursor > remote.state.sequence) {
        // 远端数据比本机游标旧：交给基类重置后全量合并。
        return {
          ok: true,
          reset: true,
          notes: remote.state.notes,
          results: [],
          conflictCount: 0,
          cursor: remote.state.sequence,
        };
      }

      const merged = mergeRemoteState(remote ? remote.state : emptyState(), payloadNotes);
      if (merged.changed) {
        try {
          await this._writeRemote(merged.state, remote ? remote.sha : null);
        } catch (error) {
          if (error && error.status === 409 && attempt < MAX_WRITE_ATTEMPTS - 1) {
            continue;
          }
          throw error;
        }
      }

      const output = merged.state.notes.filter(
        (note) => merged.touched.has(note.id) || note.rev > previousCursor
      );
      output.sort((a, b) => a.rev - b.rev || a.id.localeCompare(b.id));

      return {
        ok: true,
        reset: false,
        notes: output,
        results: merged.results,
        conflictCount: merged.conflictCount,
        cursor: merged.state.sequence,
      };
    }
    throw new Error("GitHub 数据在同步期间多次变化，请稍后再试");
  }

  async _readRemote() {
    const { owner, repo, branch, path } = this.config;
    const paddedPath = path.split("/").map(encodeURIComponent).join("/");
    const url = `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${paddedPath}?ref=${encodeURIComponent(branch)}`;
    const response = await this._apiFetch(url);
    if (response.status === 404) {
      const repoResponse = await this._apiFetch(
        `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
      );
      if (repoResponse.status === 404) {
        throw new Error(`找不到 GitHub 数据仓库 ${owner}/${repo}，请检查同步设置`);
      }
      if (!repoResponse.ok) throw await this._apiError(repoResponse);
      return null;
    }
    if (!response.ok) throw await this._apiError(response);

    const meta = await response.json();
    let text;
    if (meta && meta.encoding === "base64" && typeof meta.content === "string" && meta.content) {
      text = decodeBase64Utf8(meta.content);
    } else if (meta && meta.sha) {
      // Contents API 对大于 1MB 的文件不返回 content，此时用 blob API 取。
      const blobResponse = await this._apiFetch(
        `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(meta.sha)}`
      );
      if (!blobResponse.ok) throw await this._apiError(blobResponse);
      const blob = await blobResponse.json();
      if (!blob || blob.encoding !== "base64" || typeof blob.content !== "string") {
        throw new Error("GitHub 数据文件过大或格式不受支持");
      }
      text = decodeBase64Utf8(blob.content);
    } else {
      throw new Error("GitHub 同步文件为空或格式不正确");
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error("GitHub 上的 notes.json 不是有效的数据文件，请检查数据仓库");
    }
    const state = normalizeRemoteState(parsed);
    return { sha: meta.sha, state };
  }

  async _writeRemote(state, sha) {
    const { owner, repo, branch, path } = this.config;
    const paddedPath = path.split("/").map(encodeURIComponent).join("/");
    const url = `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${paddedPath}`;
    const body = {
      message: `上岸手记同步 · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
      content: encodeBase64Utf8(JSON.stringify(state)),
      branch,
    };
    if (sha) body.sha = sha;

    const response = await this._apiFetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (response.status === 409) {
      const error = new Error("远端数据刚被更新，正在重试");
      error.status = 409;
      throw error;
    }
    if (!response.ok) {
      if (response.status === 422) {
        let message = "";
        try {
          const data = await response.json();
          message = data && data.message ? String(data.message) : "";
        } catch (error) {
          /* ignore */
        }
        if (/sha/i.test(message)) {
          const error = new Error("远端数据刚被更新，正在重试");
          error.status = 409;
          throw error;
        }
        throw new Error(`GitHub 拒绝写入数据：${message || "请检查仓库权限和分支"}`);
      }
      throw await this._apiError(response);
    }
    const data = await response.json();
    return data && data.content && data.content.sha ? data.content.sha : "";
  }

  async _apiFetch(url, options = {}) {
    if (!this.config.token) throw new Error("请先在同步设置中填写 GitHub 令牌");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, {
        ...options,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Bearer ${this.config.token}`,
          ...(options.headers || {}),
        },
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("GitHub 响应超时，请稍后再试");
      }
      throw new Error("无法连接 GitHub，请检查网络后重试");
    } finally {
      clearTimeout(timeout);
    }
  }

  async _apiError(response) {
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    const message = data && data.message ? String(data.message) : "";
    if (response.status === 401) {
      return new Error("GitHub 令牌已失效或填写错误，请在同步设置里更新令牌");
    }
    if (response.status === 403) {
      if (/rate limit/i.test(message)) {
        return new Error("GitHub 接口请求过于频繁，请稍后再试");
      }
      return new Error(`GitHub 拒绝访问：${message || "请检查令牌权限和数据仓库"}`);
    }
    if (response.status === 404) {
      return new Error(`找不到 GitHub 数据仓库或文件：${message || `${this.config.owner}/${this.config.repo}`}`);
    }
    if (response.status === 422) {
      return new Error(`GitHub 无法处理同步请求：${message || "请检查数据仓库和分支"}`);
    }
    return new Error(`GitHub 同步失败：${message || `HTTP ${response.status}`}`);
  }
}

function emptyState() {
  return { schema: SCHEMA_VERSION, sequence: 0, notes: [] };
}

function normalizeRemoteState(parsed) {
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.notes)) {
    throw new Error("GitHub 上的 notes.json 格式不正确");
  }
  const notes = [];
  let maxRev = 0;
  for (const raw of parsed.notes) {
    if (!raw || typeof raw !== "object") continue;
    const rev = Math.max(0, Number(raw.rev) || 0);
    maxRev = Math.max(maxRev, rev);
    const note = normalizeNote({
      ...raw,
      rev,
      baseRevision: rev,
      deleted: Boolean(raw.deleted),
      dirty: false,
    });
    note.baseRevision = rev;
    note.dirty = false;
    notes.push(note);
  }
  const sequence = Math.max(0, Number(parsed.sequence) || 0, maxRev);
  return { schema: SCHEMA_VERSION, sequence, notes };
}

function mergePayload(base, incoming, rev) {
  const note = { ...base };
  for (const key of [
    "module",
    "type",
    "subcategory",
    "title",
    "content",
    "tags",
    "pinned",
    "createdAt",
    "updatedAt",
    "srs",
    "conflictOf",
  ]) {
    if (Object.prototype.hasOwnProperty.call(incoming, key)) note[key] = incoming[key];
  }
  note.id = base.id;
  note.rev = rev;
  note.baseRevision = rev;
  note.dirty = false;
  note.deleted = false;
  note.sample = Boolean(incoming.sample);
  return normalizeNote(note);
}

function sameMergeContent(a, b) {
  return (
    a.module === b.module &&
    a.type === b.type &&
    a.subcategory === b.subcategory &&
    a.title === b.title &&
    a.content === b.content &&
    JSON.stringify(a.tags || []) === JSON.stringify(b.tags || []) &&
    Boolean(a.pinned) === Boolean(b.pinned) &&
    JSON.stringify(a.srs || {}) === JSON.stringify(b.srs || {})
  );
}

function randomId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return `c-${globalThis.crypto.randomUUID()}`;
  }
  return `c-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

function mergeRemoteState(baseState, incomingEntries) {
  const sequenceStart = Math.max(0, Number(baseState.sequence) || 0);
  let sequence = sequenceStart;
  const notes = new Map();
  for (const raw of baseState.notes || []) {
    const rev = Math.max(0, Number(raw.rev) || 0);
    const note = normalizeNote({ ...raw, rev, baseRevision: rev, dirty: false });
    note.rev = rev;
    note.baseRevision = rev;
    note.deleted = Boolean(raw.deleted);
    note.dirty = false;
    notes.set(note.id, note);
  }

  const touched = new Set();
  const results = [];
  const conflictCopies = [];

  for (const raw of incomingEntries) {
    const incoming = normalizeNote({ ...raw, dirty: true });
    const nid = incoming.id;
    const existing = notes.get(nid);
    let status = "unchanged";

    if (!existing) {
      const newRev = sequence + 1;
      const note = normalizeNote({
        ...incoming,
        id: nid,
        rev: newRev,
        baseRevision: newRev,
        dirty: false,
        deleted: Boolean(incoming.deleted),
      });
      notes.set(nid, note);
      sequence = newRev;
      status = note.deleted ? "deleted" : "created";
      touched.add(nid);
      results.push({ id: nid, status, rev: newRev });
      continue;
    }

    const serverRev = Math.max(0, Number(existing.rev) || 0);
    let current = existing;
    const isSample = Boolean(current.sample);
    const base = Math.max(0, Number(incoming.baseRevision) || 0);

    // 1) 示例笔记之间的初始化同步：已有服务器示例直接采纳，不重复创建。
    if (incoming.sample) {
      if (isSample && current.deleted) status = "deleted";
      else if (isSample) status = "unchanged";
      else status = "unchanged";
      touched.add(nid);
      results.push({ id: nid, status, rev: serverRev });
      continue;
    }

    // 2) 用户修改了还没同步过的示例笔记：允许转为正式笔记。
    if (isSample && !current.deleted && base === 0 && !incoming.deleted) {
      const newRev = sequence + 1;
      const note = mergePayload(current, incoming, newRev);
      note.sample = false;
      notes.set(nid, note);
      sequence = newRev;
      touched.add(nid);
      results.push({ id: nid, status: "updated", rev: newRev });
      continue;
    }

    // 3) 删除尚未同步的示例笔记：服务器示例 rev=1 且未被修改，允许删除。
    if (isSample && current.deleted === false && base === 0 && incoming.deleted && serverRev === 1) {
      const newRev = sequence + 1;
      const note = { ...current };
      note.deleted = true;
      note.updatedAt = Math.max(incoming.updatedAt || 0, current.updatedAt || 0);
      note.rev = newRev;
      note.baseRevision = newRev;
      note.dirty = false;
      notes.set(nid, normalizeNote(note));
      sequence = newRev;
      touched.add(nid);
      results.push({ id: nid, status: "deleted", rev: newRev });
      continue;
    }

    if (incoming.deleted) {
      if (current.deleted) {
        touched.add(nid);
        results.push({ id: nid, status: "deleted", rev: serverRev });
        continue;
      }
      if (base === serverRev) {
        const newRev = sequence + 1;
        const note = { ...current };
        note.deleted = true;
        note.updatedAt = Math.max(incoming.updatedAt || 0, current.updatedAt || 0);
        note.rev = newRev;
        note.baseRevision = newRev;
        note.dirty = false;
        notes.set(nid, normalizeNote(note));
        sequence = newRev;
        touched.add(nid);
        results.push({ id: nid, status: "deleted", rev: newRev });
        continue;
      }
      // 删除与另一台设备的修改冲突：保留修改（修改优先）。
      touched.add(nid);
      results.push({ id: nid, status: "delete-blocked", rev: serverRev });
      continue;
    }

    // 非删除写入。换到新空间后所有笔记的基准版本会被清零：
    // 如果两端的笔记 ID 和内容完全一致（例如同一账号的旧同步数据迁到 GitHub），
    // 直接对齐版本即可，避免给每一条笔记都制造一份冲突副本。
    if (!current.deleted && !current.sample && base === 0 && !incoming.deleted && sameMergeContent(current, incoming)) {
      touched.add(nid);
      results.push({ id: nid, status: "unchanged", rev: serverRev });
      continue;
    }

    if (!current.deleted && base === serverRev) {
      const newRev = sequence + 1;
      const note = mergePayload(current, incoming, newRev);
      notes.set(nid, note);
      sequence = newRev;
      touched.add(nid);
      results.push({ id: nid, status: "updated", rev: newRev });
      continue;
    }

    if (current.deleted && base === serverRev) {
      // 基于最新删除版本重新写入：允许恢复。
      const newRev = sequence + 1;
      const note = mergePayload(current, incoming, newRev);
      note.deleted = false;
      note.createdAt = current.createdAt || incoming.createdAt;
      notes.set(nid, normalizeNote(note));
      sequence = newRev;
      touched.add(nid);
      results.push({ id: nid, status: "updated", rev: newRev });
      continue;
    }

    // 真正的并发修改：保留原笔记，另存冲突副本。
    const copyId = randomId();
    const newRev = sequence + 1;
    const copy = normalizeNote({
      ...incoming,
      id: copyId,
      title: `冲突副本 · ${incoming.title || "无标题笔记"}`.slice(0, 500),
      conflictOf: nid,
      sample: false,
      deleted: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      rev: newRev,
      baseRevision: newRev,
      dirty: false,
    });
    notes.set(copyId, copy);
    sequence = newRev;
    touched.add(nid);
    touched.add(copyId);
    conflictCopies.push(copyId);
    results.push({ id: nid, status: "conflict", rev: serverRev, copyId });
  }

  const sorted = Array.from(notes.values()).sort((a, b) => a.rev - b.rev || a.id.localeCompare(b.id));
  return {
    state: { schema: SCHEMA_VERSION, sequence, notes: sorted },
    touched,
    results,
    conflictCopies,
    conflictCount: conflictCopies.length,
    changed: sequence !== sequenceStart,
  };
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64Utf8(value) {
  const binary = atob(String(value || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
