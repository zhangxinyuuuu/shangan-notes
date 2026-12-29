// 应用入口：本机优先的笔记列表、筛选、搜索、编辑与同步编排。
// 页面结构在 index.html，数据在 IndexedDB；跨设备同步由 GitHubSyncEngine + GitHub 私有数据仓库完成。

import {
  MODULES,
  MODULE_MAP,
  NOTE_TYPES,
  TYPE_MAP,
  getNotes,
  getNote,
  putNote,
  normalizeNote,
  seedIfNeeded,
  plainTitle,
  isDue,
} from "./db.js";
import {
  escapeHtml,
  stripHtml,
  sanitizeHtml,
  debounce,
  relativeDate,
  reviewDueText,
} from "./util.js";
import { GitHubSyncEngine } from "./github-sync.js";
import { icon } from "./icons.js";
import { createEditor } from "./editor.js";
import { createReview } from "./review.js";
import { createExportUI } from "./export-ui.js";
import { createSyncUI } from "./sync-ui.js";

const APP_TITLE = "上岸手记 · 行测申论笔记";
const IDS = [
  "app", "sidebar", "sidebarClose", "sideNewBtn", "navAll", "countAll",
  "moduleNavXingce", "moduleNavShenlun", "sideReviewBtn", "dueBadge",
  "sideHelpBtn", "sideSyncBtn", "sideSyncOrb", "sideSyncText", "backdrop",
  "mainArea", "topbarWrap", "menuBtn", "pageTitle", "pageSubtitle", "searchBtn",
  "exportBtn", "syncBadge", "syncBadgeText", "newNoteBtn", "searchPanel",
  "searchInput", "searchClear", "searchCount", "searchClose", "content",
  "overview", "filterArea", "typeChips", "sortSelect", "subRow", "subChips",
  "listMeta", "noteGrid", "emptyState", "bootLoading", "editorLayer",
  "editorBack", "editorTitle", "editorSaveState", "editorMoreBtn", "editorModule",
  "editorType", "editorSubcategory", "editorTags", "editorPin", "editorSrs",
  "subcategoryList", "editorAttrbar", "editorToolbar", "hlToggle", "insertImageBtn",
  "imageInput", "handwritingBtn", "templateBtn", "editorContentWrap", "editorContent",
  "editorInfo", "editorDeleteBtn", "highlightPopover", "hlPalette", "hlClear",
  "templatePopover", "templateList", "editorMenuPopover", "hwLayer", "hwTopClose",
  "hwColors", "hwSizes", "hwUndo", "hwClear", "hwCanvasWrap", "hwCanvas", "hwCancel",
  "hwInsert", "modalRoot", "printArea", "printBackBtn", "printToolbarTitle",
  "printGoBtn", "printDocument", "toastRoot",
];

const els = {};
for (const id of IDS) {
  els[id] = document.getElementById(id);
}

const state = {
  notes: [],
  moduleFilter: "all",
  typeFilter: "all",
  subFilter: "all",
  sort: "updated",
  searchQuery: "",
  searchOpen: false,
};

const bodyLocks = new Set();
let escapeStack = [];
const currentModals = { current: null };
let searchDebounce = null;
let searchEscapeRemove = null;
let sidebarEscapeRemove = null;

let editor = null;
let reviewUI = null;
let exportUI = null;
let syncUI = null;
let engine = null;
let autoPauseDepth = 0;
let autoPausedFrom = true;
let syncPollTimer = null;
const SYNC_POLL_MS = 60000;

// ----------------------------- 小工具 -----------------------------

function hydrateIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((node) => {
    node.innerHTML = icon(node.dataset.icon, 20);
  });
}

function lockBody(key) {
  bodyLocks.add(key);
  document.body.classList.add("no-scroll");
}

function unlockBody(key) {
  bodyLocks.delete(key);
  if (!bodyLocks.size) document.body.classList.remove("no-scroll");
}

function pushEscape(handler) {
  escapeStack.push(handler);
  return () => {
    const index = escapeStack.lastIndexOf(handler);
    if (index >= 0) escapeStack.splice(index, 1);
  };
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (escapeStack.length) {
    event.preventDefault();
    const handler = escapeStack[escapeStack.length - 1];
    if (typeof handler === "function") handler(event);
    return;
  }
  if (document.body.classList.contains("sidebar-open")) {
    event.preventDefault();
    closeSidebar();
  }
});

function toast(message, type = "success") {
  if (!els.toastRoot) return;
  const node = document.createElement("div");
  node.className = `toast${type === "error" ? " error" : type === "success" ? " success" : ""}`;
  const iconName = type === "error" || type === "info" ? "info" : "check";
  node.innerHTML = `${icon(iconName, 17)}<span></span>`;
  const label = node.querySelector("span");
  if (label) label.textContent = String(message || "");
  els.toastRoot.appendChild(node);
  while (els.toastRoot.children.length > 3) {
    els.toastRoot.firstElementChild.remove();
  }
  window.setTimeout(() => {
    node.classList.add("leaving");
    window.setTimeout(() => node.remove(), 220);
  }, 3000);
}

function fillElement(target, content) {
  if (content instanceof Node) {
    target.replaceChildren(content);
  } else {
    target.innerHTML = content == null ? "" : String(content);
  }
}

// ----------------------------- 弹窗 -----------------------------

function openModal(options = {}) {
  if (currentModals.current) currentModals.current.close();

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const layer = document.createElement("div");
  layer.className = "modal-layer";
  const sizeClass = options.size === "wide" ? " modal-wide" : options.size === "small" ? " modal-small" : "";
  layer.innerHTML =
    `<div class="modal${sizeClass}" role="dialog" aria-modal="true" aria-label="${escapeHtml(options.title || "对话框")}">` +
    `<div class="modal-head"><div class="modal-heading"><h2></h2><p></p></div>` +
    `<button class="modal-close" type="button" aria-label="关闭">${icon("x", 18)}</button></div>` +
    `<div class="modal-body"></div><div class="modal-foot" hidden></div></div>`;

  const modalEl = layer.querySelector(".modal");
  const titleEl = layer.querySelector(".modal-heading h2");
  const subtitleEl = layer.querySelector(".modal-heading p");
  const closeBtn = layer.querySelector(".modal-close");
  const bodyEl = layer.querySelector(".modal-body");
  const footEl = layer.querySelector(".modal-foot");

  const handle = {
    root: layer,
    modal: modalEl,
    bodyEl,
    footEl,
    close() {
      if (handle._closed) return;
      handle._closed = true;
      if (handle._removeEscape) {
        handle._removeEscape();
        handle._removeEscape = null;
      }
      layer.remove();
      unlockBody("modal");
      if (currentModals.current === handle) currentModals.current = null;
      if (previousFocus && document.contains(previousFocus)) {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch (_error) {
          /* ignore */
        }
      }
      if (typeof options.onClose === "function") {
        try {
          options.onClose();
        } catch (error) {
          console.error(error);
        }
      }
    },
    setTitle(text) {
      titleEl.textContent = String(text || "");
    },
    setSubtitle(text) {
      const value = String(text || "");
      subtitleEl.textContent = value;
      subtitleEl.hidden = !value;
    },
    setBody(content) {
      fillElement(bodyEl, content);
    },
    setFooter(content) {
      fillElement(footEl, content);
      const empty = footEl.childNodes.length === 0 && !footEl.textContent.trim();
      footEl.hidden = empty;
    },
  };
  handle._closed = false;

  titleEl.textContent = String(options.title || "");
  const subtitle = String(options.subtitle || "");
  subtitleEl.textContent = subtitle;
  subtitleEl.hidden = !subtitle;
  handle.setBody(options.body || "");
  handle.setFooter(options.footer || "");

  closeBtn.addEventListener("click", () => handle.close());
  layer.addEventListener("pointerdown", (event) => {
    if (event.target === layer && options.closeOnBackdrop !== false) handle.close();
  });
  layer.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusables = Array.from(
      modalEl.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => node.getClientRects().length > 0);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  els.modalRoot.appendChild(layer);
  lockBody("modal");
  currentModals.current = handle;
  handle._removeEscape = pushEscape((event) => {
    if (typeof options.onEscape === "function") {
      const result = options.onEscape(event);
      if (result === false) return;
    }
    handle.close();
  });

  if (options.initialFocus) {
    const preferred = layer.querySelector(options.initialFocus);
    if (preferred) {
      requestAnimationFrame(() => {
        if (!handle._closed) preferred.focus({ preventScroll: true });
      });
    }
  }

  hydrateIcons(layer);
  if (typeof options.onMount === "function") options.onMount(handle);

  requestAnimationFrame(() => {
    if (handle._closed) return;
    const target =
      (options.initialFocus && layer.querySelector(options.initialFocus)) ||
      layer.querySelector("[data-autofocus]") ||
      layer.querySelector(".modal-body input:not([type=hidden]), .modal-body select, .modal-body textarea, .modal-body button") ||
      closeBtn;
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch (_error) {
        target.focus();
      }
    }
  });

  return handle;
}

function confirmDialog(options = {}) {
  const {
    title = "确认",
    message = "",
    confirmLabel = "确定",
    cancelLabel = "取消",
    danger = false,
  } = options;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const modal = openModal({
      title,
      size: "small",
      body: `<div class="confirm-body"><p>${escapeHtml(message).replace(/\n/g, "<br>")}</p></div>`,
      footer:
        `<button class="btn ghost" type="button" data-confirm="0" data-autofocus>${escapeHtml(cancelLabel)}</button>` +
        `<button class="btn ${danger ? "danger" : "primary"}" type="button" data-confirm="1">${escapeHtml(confirmLabel)}</button>`,
      initialFocus: "[data-autofocus]",
      onClose: () => finish(false),
    });
    modal.footEl.addEventListener("click", (event) => {
      const button = event.target.closest("[data-confirm]");
      if (!button) return;
      finish(button.dataset.confirm === "1");
      modal.close();
    });
  });
}

// ----------------------------- 同步状态与暂停 -----------------------------

function applySyncStatus(info) {
  if (!info) return;
  const visual =
    info.state === "off" || info.state === "idle"
      ? "idle"
      : info.state === "offline"
      ? "error"
      : info.state;
  if (els.sideSyncBtn) {
    els.sideSyncBtn.dataset.state = visual;
    els.sideSyncBtn.title = info.text || "";
    els.sideSyncBtn.setAttribute("aria-label", `${info.text || "同步"}，点击打开同步设置`);
  }
  if (els.syncBadge) {
    els.syncBadge.dataset.state = visual;
    els.syncBadge.title = info.text || "";
    els.syncBadge.setAttribute("aria-label", `${info.text || "同步"}，点击打开同步设置`);
  }
  if (els.sideSyncText) els.sideSyncText.textContent = info.text || "";
  if (els.syncBadgeText) els.syncBadgeText.textContent = info.text || "";
  if (syncUI && typeof syncUI.updateStatus === "function") syncUI.updateStatus(info);
}

function pauseAutoSync() {
  autoPauseDepth += 1;
  if (autoPauseDepth > 1 || !engine) return;
  autoPausedFrom = Boolean(engine.config.auto);
  engine.config.auto = false;
  if (engine.timer) {
    clearTimeout(engine.timer);
    engine.timer = null;
  }
  if (engine.retryTimer) {
    clearTimeout(engine.retryTimer);
    engine.retryTimer = null;
  }
}

function resumeAutoSync() {
  if (autoPauseDepth === 0) return;
  autoPauseDepth -= 1;
  if (autoPauseDepth > 0 || !engine) return;
  engine.config.auto = autoPausedFrom;
  if (engine.isEnabled() && engine.config.auto) engine.schedule(900);
}

function scheduleSync(delay = 1200) {
  if (engine) engine.schedule(delay);
}

function pollSync() {
  if (!engine || !engine.isEnabled() || !engine.config.auto) return;
  if (document.visibilityState !== "visible") return;
  if (autoPauseDepth > 0) return;
  if (!navigator.onLine) return;
  if (editor && editor.isOpen()) return;
  engine.syncNow({ manual: false }).catch(() => {});
}

function startSyncPolling() {
  if (syncPollTimer) return;
  syncPollTimer = setInterval(pollSync, SYNC_POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      setTimeout(pollSync, 400);
    }
  });
}

// ----------------------------- 筛选与渲染 -----------------------------

function normalizeFilters() {
  if (state.moduleFilter !== "all" && !MODULE_MAP[state.moduleFilter]) state.moduleFilter = "all";
  if (state.typeFilter !== "all" && !TYPE_MAP[state.typeFilter]) state.typeFilter = "all";
  if (!["updated", "created", "title", "review"].includes(state.sort)) state.sort = "updated";
}

function searchTokens() {
  const query = state.searchOpen ? state.searchQuery.trim().toLowerCase() : "";
  if (!query) return [];
  return query.split(/\s+/).map((item) => item.replace(/^#/, "")).filter(Boolean);
}

function buildHaystack(note) {
  const module = MODULE_MAP[note.module];
  const type = TYPE_MAP[note.type];
  return [
    note.title || "",
    stripHtml(note.content || ""),
    Array.isArray(note.tags) ? note.tags.join(" ") : "",
    note.subcategory || "",
    module ? module.name + " " + module.short : "",
    type ? type.name : "",
  ]
    .join(" ")
    .toLowerCase();
}

function sortNotes(list) {
  const sorted = list.slice();
  const byUpdated = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  sorted.sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    if (state.sort === "created") {
      return (b.createdAt || 0) - (a.createdAt || 0) || byUpdated(a, b);
    }
    if (state.sort === "title") {
      return plainTitle(a).localeCompare(plainTitle(b), "zh-Hans-CN");
    }
    if (state.sort === "review") {
      const aOn = Boolean(a.srs && a.srs.enabled);
      const bOn = Boolean(b.srs && b.srs.enabled);
      if (aOn !== bOn) return aOn ? -1 : 1;
      if (aOn) {
        const ad = a.srs.due || Number.POSITIVE_INFINITY;
        const bd = b.srs.due || Number.POSITIVE_INFINITY;
        if (ad !== bd) return ad - bd;
      }
      return byUpdated(a, b);
    }
    return byUpdated(a, b) || (b.createdAt || 0) - (a.createdAt || 0);
  });
  return sorted;
}

function computeData() {
  normalizeFilters();
  const tokens = searchTokens();
  const matchQuery = (note) => {
    if (!tokens.length) return true;
    const haystack = buildHaystack(note);
    return tokens.every((token) => haystack.includes(token));
  };

  const moduleNotes = state.notes.filter(
    (note) => state.moduleFilter === "all" || note.module === state.moduleFilter
  );
  const typeBase = moduleNotes.filter(matchQuery);
  const typeCounts = Object.fromEntries(NOTE_TYPES.map((type) => [type.id, 0]));
  for (const note of typeBase) {
    if (typeof typeCounts[note.type] === "number") typeCounts[note.type] += 1;
  }
  const typeTotal = typeBase.length;

  const typeNotes =
    state.typeFilter === "all"
      ? typeBase
      : typeBase.filter((note) => note.type === state.typeFilter);

  const subSet = new Set(typeNotes.map((note) => note.subcategory).filter(Boolean));
  if (state.subFilter !== "all" && !subSet.has(state.subFilter)) state.subFilter = "all";
  const subOptions = Array.from(subSet).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  const visible =
    state.subFilter === "all"
      ? typeNotes
      : typeNotes.filter((note) => note.subcategory === state.subFilter);

  return {
    view: sortNotes(visible),
    typeCounts,
    typeTotal,
    subOptions,
  };
}

function renderAll() {
  normalizeFilters();
  const data = computeData();
  renderSidebar();
  renderHeader();
  renderOverview();
  renderTypeChips(data);
  renderSubChips(data);
  renderList(data);
  renderSearchMeta(data);
  if (els.searchClear) els.searchClear.hidden = !els.searchInput || !els.searchInput.value;
}

function renderHeader() {
  if (state.searchOpen) {
    els.pageTitle.textContent = "搜索笔记";
    els.pageSubtitle.textContent = "在标题、正文、标签和子类中查找";
    return;
  }
  const module = MODULE_MAP[state.moduleFilter];
  if (module) {
    els.pageTitle.textContent = module.name;
    els.pageSubtitle.textContent = "错题 · 考点 · 方法 · 积累";
  } else {
    els.pageTitle.textContent = "全部笔记";
    els.pageSubtitle.textContent = "行测六大板块 · 申论积累 · 本机优先";
  }
}

function renderSidebar() {
  const counts = Object.fromEntries(MODULES.map((module) => [module.id, 0]));
  for (const note of state.notes) {
    if (typeof counts[note.module] === "number") counts[note.module] += 1;
  }
  const navItem = (module) => {
    const active = state.moduleFilter === module.id;
    return (
      `<button class="nav-item${active ? " active" : ""}" type="button" data-module="${module.id}" ` +
      `style="--mod:${module.color};--mod-bg:${module.bg}" aria-pressed="${active ? "true" : "false"}">` +
      `<span class="nav-ico">${icon(module.icon, 17)}</span>` +
      `<span class="nav-label">${escapeHtml(module.name)}</span>` +
      `<span class="nav-count">${counts[module.id] || 0}</span></button>`
    );
  };
  const xingce = MODULES.filter((module) => module.id !== "shenlun");
  const shenlun = MODULES.filter((module) => module.id === "shenlun");
  els.moduleNavXingce.innerHTML = xingce.map(navItem).join("");
  els.moduleNavShenlun.innerHTML = shenlun.map(navItem).join("");
  if (els.navAll) {
    els.navAll.classList.toggle("active", state.moduleFilter === "all");
    els.navAll.setAttribute("aria-pressed", state.moduleFilter === "all" ? "true" : "false");
  }
  if (els.countAll) els.countAll.textContent = String(state.notes.length);

  const dueCount = state.notes.filter((note) => isDue(note)).length;
  if (els.dueBadge) {
    els.dueBadge.textContent = String(dueCount);
    els.dueBadge.classList.toggle("zero", dueCount === 0);
  }
}

function renderOverview() {
  const show =
    state.moduleFilter === "all" &&
    state.typeFilter === "all" &&
    state.subFilter === "all" &&
    !state.searchOpen;
  if (!show) {
    els.overview.hidden = true;
    return;
  }
  els.overview.hidden = false;
  const dueCount = state.notes.filter((note) => isDue(note)).length;
  const covered = new Set(state.notes.map((note) => note.module).filter(Boolean)).size;
  const dueNote = dueCount ? "点击开始复习" : "今天没有到期";
  els.overview.innerHTML =
    `<div class="overview-copy">` +
    `<div class="overview-eyebrow"><span class="ico">${icon("star", 14)}</span><span>行测 · 申论</span></div>` +
    `<h2>把做过的题，变成拿分的能力</h2>` +
    `<p>按板块整理错题、考点与方法。每天随手加一点，复习时按题型翻回来。</p>` +
    `</div>` +
    `<div class="overview-stats">` +
    `<div class="ov-stat"><span class="ov-stat-label">全部笔记</span><span class="ov-stat-value">${state.notes.length}</span>` +
    `<span class="ov-stat-note"><span class="ico">${icon("note", 12)}</span>本机与同步空间</span></div>` +
    `<button class="ov-stat" type="button" data-overview="review"><span class="ov-stat-label">今日待复习</span>` +
    `<span class="ov-stat-value">${dueCount}</span><span class="ov-stat-note"><span class="ico">${icon("clock", 12)}</span>${dueNote}</span></button>` +
    `<div class="ov-stat"><span class="ov-stat-label">已覆盖板块</span><span class="ov-stat-value">${covered}</span>` +
    `<span class="ov-stat-note"><span class="ico">${icon("grid", 12)}</span>/ 7 个板块</span></div>` +
    `</div>`;
}

function renderTypeChips(data) {
  const allActive = state.typeFilter === "all";
  let html =
    `<button class="chip${allActive ? " active" : ""}" type="button" data-type="all" aria-pressed="${allActive ? "true" : "false"}">` +
    `全部<span class="chip-count">${data.typeTotal}</span></button>`;
  html += NOTE_TYPES.map((type) => {
    const active = state.typeFilter === type.id;
    return (
      `<button class="chip${active ? " active" : ""}" type="button" data-type="${type.id}" aria-pressed="${active ? "true" : "false"}">` +
      `${escapeHtml(type.name)}<span class="chip-count">${data.typeCounts[type.id] || 0}</span></button>`
    );
  }).join("");
  els.typeChips.innerHTML = html;
}

function renderSubChips(data) {
  if (!data.subOptions.length) {
    els.subRow.hidden = true;
    els.subChips.innerHTML = "";
    return;
  }
  els.subRow.hidden = false;
  const allActive = state.subFilter === "all";
  let html =
    `<button class="sub-chip${allActive ? " active" : ""}" type="button" data-sub="all" aria-pressed="${allActive ? "true" : "false"}">全部</button>`;
  html += data.subOptions.map((sub) => {
    const active = state.subFilter === sub;
    return (
      `<button class="sub-chip${active ? " active" : ""}" type="button" data-sub="${escapeHtml(sub)}" aria-pressed="${active ? "true" : "false"}">` +
      `${escapeHtml(sub)}</button>`
    );
  }).join("");
  els.subChips.innerHTML = html;
}

function previewHtml(note) {
  const safe = sanitizeHtml(note.content || "");
  const hasText = Boolean(stripHtml(note.content || "").trim());
  const hasImage = /<img\b/i.test(safe);
  if (!hasText && !hasImage) {
    return '<span class="card-preview-empty">还没有写内容</span>';
  }
  return safe;
}

function noteCardHtml(note) {
  const module = MODULE_MAP[note.module] || MODULES[0];
  const type = TYPE_MAP[note.type] || NOTE_TYPES[0];
  const tags = Array.isArray(note.tags) ? note.tags : [];
  const dueText = reviewDueText(note.srs);
  const dueFuture = Boolean(note.srs && note.srs.enabled && !isDue(note));
  const pinned = Boolean(note.pinned);
  const title = plainTitle(note);
  const tagHtml = tags.length
    ? `<div class="card-tags">${tags
        .slice(0, 3)
        .map((tag) => `<span class="tag">${icon("tag", 12)}${escapeHtml(tag)}</span>`)
        .join("")}${
        tags.length > 3 ? `<span class="tag tag-more">+${tags.length - 3}</span>` : ""
      }</div>`
    : "";
  return (
    `<article class="note-card${pinned ? " pinned" : ""}" data-note-id="${escapeHtml(note.id)}" tabindex="0" role="button" ` +
    `aria-label="${escapeHtml("打开笔记：" + title)}" style="--mod:${module.color};--mod-bg:${module.bg}">` +
    `<div class="card-top">` +
    `<span class="pill pill-module">${escapeHtml(module.name)}</span>` +
    `<span class="pill pill-type">${escapeHtml(type.name)}</span>` +
    `${note.conflictOf ? '<span class="pill pill-conflict">冲突副本</span>' : ""}` +
    `<span class="card-top-spacer"></span>` +
    `<button class="card-pin${pinned ? " pinned" : ""}" type="button" data-pin="${escapeHtml(note.id)}" ` +
    `aria-label="${pinned ? "取消置顶" : "置顶笔记"}" title="${pinned ? "取消置顶" : "置顶"}">${icon("pin", 16)}</button>` +
    `</div>` +
    `<h3 class="card-title">${escapeHtml(title)}</h3>` +
    `<div class="card-preview">${previewHtml(note)}</div>` +
    tagHtml +
    `<div class="card-foot">` +
    `<span class="card-date">${escapeHtml(relativeDate(note.updatedAt || note.createdAt || Date.now()))}</span>` +
    `${dueText ? `<span class="card-due${dueFuture ? " future" : ""}"><span class="ico">${icon("clock", 12)}</span>${escapeHtml(dueText)}</span>` : ""}` +
    `<span class="card-foot-spacer"></span>` +
    `<span class="card-module-name">${escapeHtml(module.short)}</span>` +
    `</div></article>`
  );
}

function renderList(data) {
  const { view } = data;
  els.noteGrid.innerHTML = view.map(noteCardHtml).join("");
  const empty = view.length === 0;
  els.emptyState.hidden = !empty;
  els.noteGrid.hidden = empty;

  const filtersActive =
    state.moduleFilter !== "all" ||
    state.typeFilter !== "all" ||
    state.subFilter !== "all" ||
    (state.searchOpen && Boolean(state.searchQuery));
  let meta = `<strong>${view.length}</strong> 条笔记`;
  if (view.length !== state.notes.length) meta += " · 已筛选";
  if (filtersActive) meta += ' <button class="text-btn" type="button" data-clear-filters>清除筛选</button>';
  els.listMeta.innerHTML = meta;

  if (!empty) {
    els.emptyState.innerHTML = "";
    return;
  }

  let mark = "note";
  let title = "";
  let text = "";
  let actions = "";
  if (!state.notes.length) {
    mark = "pen";
    title = "把第一条笔记放进来";
    text = "一个错题、一句申论金句、一个图形规律都可以。先记下来，之后再按板块和题型翻回来。";
    actions =
      '<button class="btn primary" type="button" data-empty-action="new">写第一条笔记</button>' +
      '<button class="btn ghost" type="button" data-empty-action="help">看使用说明</button>';
  } else if (state.searchOpen && state.searchQuery) {
    mark = "search";
    title = `没有搜到「${escapeHtml(state.searchQuery)}」`;
    text = "试试更短的关键词，或者清除搜索回到全部笔记。";
    actions =
      '<button class="btn primary" type="button" data-empty-action="reset">清除搜索</button>' +
      '<button class="btn ghost" type="button" data-empty-action="new">新建笔记</button>';
  } else {
    mark = "filter";
    title = "没有符合条件的笔记";
    text = "换一个类型、子类，或者清除筛选看看全部内容。";
    actions =
      '<button class="btn primary" type="button" data-empty-action="reset">清除筛选</button>' +
      '<button class="btn ghost" type="button" data-empty-action="new">新建笔记</button>';
  }
  els.emptyState.innerHTML =
    `<div class="empty-mark">${icon(mark, 28)}</div>` +
    `<h3>${title}</h3><p>${text}</p><div class="empty-actions">${actions}</div>`;
}

function renderSearchMeta(data) {
  if (!els.searchCount) return;
  if (!state.searchOpen) {
    els.searchCount.textContent = "搜索标题、正文、标签和子类";
    return;
  }
  const query = state.searchQuery.trim();
  if (!query) {
    els.searchCount.textContent = "输入关键词，搜索全部笔记";
    return;
  }
  els.searchCount.textContent = `在 ${state.notes.length} 条笔记中找到 ${data.view.length} 条`;
}

function filterLabel() {
  const parts = [];
  if (state.searchOpen && state.searchQuery) parts.push(`搜索“${state.searchQuery}”`);
  const module = MODULE_MAP[state.moduleFilter];
  if (module) parts.push(module.name);
  const type = TYPE_MAP[state.typeFilter];
  if (type) parts.push(type.name);
  if (state.subFilter !== "all") parts.push(state.subFilter);
  return parts.length ? parts.join(" · ") : "全部笔记";
}

function getExportScope() {
  const data = computeData();
  return {
    allNotes: state.notes.slice(),
    visibleNotes: data.view.slice(),
    filterLabel: filterLabel(),
    allCount: state.notes.length,
    visibleCount: data.view.length,
  };
}

function getViewNotes() {
  return computeData().view;
}

// ----------------------------- 搜索 -----------------------------

function openSearch() {
  if (state.searchOpen) {
    if (els.searchInput) {
      els.searchInput.focus();
      els.searchInput.select?.();
    }
    return;
  }
  state.searchOpen = true;
  state.moduleFilter = "all";
  state.typeFilter = "all";
  state.subFilter = "all";
  if (els.searchPanel) els.searchPanel.hidden = false;
  if (!searchEscapeRemove) searchEscapeRemove = pushEscape(() => closeSearch());
  if (els.searchInput) {
    els.searchInput.value = state.searchQuery;
    els.searchClear && (els.searchClear.hidden = !els.searchInput.value);
  }
  renderAll();
  requestAnimationFrame(() => {
    if (els.searchInput) {
      els.searchInput.focus();
      els.searchInput.select?.();
    }
  });
}

function clearSearchState() {
  if (searchDebounce) searchDebounce.cancel();
  state.searchOpen = false;
  state.searchQuery = "";
  if (els.searchPanel) els.searchPanel.hidden = true;
  if (els.searchInput) els.searchInput.value = "";
  if (searchEscapeRemove) {
    searchEscapeRemove();
    searchEscapeRemove = null;
  }
}

function closeSearch() {
  clearSearchState();
  renderAll();
}

function openNote(id) {
  if (!id || !editor) return;
  closeSidebar();
  editor.open(id).catch((error) => {
    console.error(error);
    toast("打开笔记失败，请稍后重试", "error");
  });
}

function openNewNote() {
  const prefill = {};
  if (state.moduleFilter !== "all") prefill.module = state.moduleFilter;
  if (state.typeFilter !== "all") prefill.type = state.typeFilter;
  if (state.subFilter !== "all") prefill.subcategory = state.subFilter;
  clearSearchState();
  closeSidebar();
  renderAll();
  editor
    .open(null, prefill)
    .catch((error) => {
      console.error(error);
      toast("新建笔记失败，请稍后重试", "error");
    });
}

// ----------------------------- 笔记操作 -----------------------------

async function loadNotes() {
  const list = await getNotes();
  state.notes = (list || []).filter((note) => note && !note.deleted);
  return state.notes;
}

async function reloadNotes() {
  await loadNotes();
  renderAll();
  return state.notes;
}

async function togglePin(id) {
  try {
    const stored = await getNote(id);
    if (!stored || stored.deleted) {
      toast("这条笔记不存在或已经被删除", "error");
      await reloadNotes();
      return;
    }
    const next = normalizeNote({
      ...stored,
      pinned: !stored.pinned,
      updatedAt: Date.now(),
      dirty: true,
    });
    await putNote(next);
    await reloadNotes();
    scheduleSync(400);
    toast(next.pinned ? "已置顶" : "已取消置顶", "success");
  } catch (error) {
    console.error(error);
    toast(`置顶失败：${(error && error.message) || "请重试"}`, "error");
  }
}

// ----------------------------- 侧栏与帮助 -----------------------------

function openSidebar() {
  document.body.classList.add("sidebar-open");
  lockBody("sidebar");
  if (els.menuBtn) els.menuBtn.setAttribute("aria-expanded", "true");
  if (!sidebarEscapeRemove) sidebarEscapeRemove = pushEscape(() => closeSidebar());
}

function closeSidebar() {
  if (!document.body.classList.contains("sidebar-open") && !bodyLocks.has("sidebar")) return;
  document.body.classList.remove("sidebar-open");
  unlockBody("sidebar");
  if (els.menuBtn) els.menuBtn.setAttribute("aria-expanded", "false");
  if (sidebarEscapeRemove) {
    sidebarEscapeRemove();
    sidebarEscapeRemove = null;
  }
}

function selectModule(moduleId) {
  state.moduleFilter = MODULE_MAP[moduleId] ? moduleId : "all";
  state.typeFilter = "all";
  state.subFilter = "all";
  clearSearchState();
  closeSidebar();
  renderAll();
}

function clearFilters() {
  state.moduleFilter = "all";
  state.typeFilter = "all";
  state.subFilter = "all";
  clearSearchState();
  renderAll();
}

function openHelp() {
  const modal = openModal({
    title: "使用说明",
    subtitle: "先看这三步，就能开始记",
    size: "wide",
    initialFocus: ".modal-close",
    body:
      `<div class="help-intro">上岸手记是一套“本机优先”的备考笔记：输入先保存在这台设备，开启同步后，再把修改合并到你的私有 GitHub 数据仓库。没有网络也能继续记。</div>` +
      `<section class="help-section"><h3>1. 记一条笔记</h3><ul>` +
      `<li>左侧按板块选择：政治理论、常识判断、言语理解与表达、数量关系、判断推理、资料分析、申论积累。</li>` +
      `<li>点「新建」后，用「模板」快速搭出错题复盘、考点整理、小标题或申论卡片。</li>` +
      `<li>选中文字可以「高亮」（六种颜色），也可以插入图片、手写和画图。</li>` +
      `<li>输入停顿约 0.6 秒自动保存；浏览器退回手势或「返回」按钮会先保存，失败时不会丢下未保存的笔记。</li>` +
      `</ul></section>` +
      `<section class="help-section"><h3>2. 在手机、iPad 和电脑间同步</h3><ul>` +
      `<li>在电脑、iPhone、iPad 上打开同一个 GitHub Pages 地址（形如 <code>https://你的用户名.github.io/shangan-notes/</code>），然后可用 Safari 的「分享 → 添加到主屏幕」。</li>` +
      `<li>打开 App 进入「同步设置」，在每台设备填入同一串 <b>GitHub 令牌</b>并开启同步。手机和 iPad 不需要登录 GitHub，也不需要和电脑在同一个 Wi-Fi。</li>` +
      `<li>打开 App 时会自动拉取远端修改，编辑后会自动合并；平时电脑关机也能同步。建议开启同步设置里的自动同步。</li>` +
      `<li>令牌只保存在本机浏览器，不会写进公开网页；请不要把它发到公开群里。</li>` +
      `<li>如果两台设备同时改了同一条笔记，会保留两边的修改并自动生成一条「冲突副本」，不会悄悄覆盖。</li>` +
      `</ul></section>` +
      `<section class="help-section"><h3>3. 复习与导出</h3><ul>` +
      `<li>在编辑页勾选「加入复习」并设置日期，到期后会出现在侧栏和「今日待复习」里。</li>` +
      `<li>导出支持 PDF（先打印预览，再选择「存储为 PDF」）、Word 和 JSON 备份。JSON 建议定期下载保存。</li>` +
      `<li>iPhone/iPad 可用 Safari 的「分享 → 添加到主屏幕」，用起来更像 App。</li>` +
      `</ul></section>` +
      `<section class="help-section"><h3>关于离线</h3><p>GitHub Pages 是 HTTPS 网站，添加到主屏幕后可以离线打开和记录；重新联网后，本机修改会在下次同步时合并到私有数据仓库。</p></section>`,
    footer: '<button class="btn primary" type="button" data-help-close>知道了</button>',
  });
  modal.footEl.addEventListener("click", (event) => {
    if (event.target.closest("[data-help-close]")) modal.close();
  });
}

// ----------------------------- 事件绑定 -----------------------------

function bindEvents() {
  // 顶栏
  els.menuBtn?.addEventListener("click", openSidebar);
  els.searchBtn?.addEventListener("click", openSearch);
  els.newNoteBtn?.addEventListener("click", openNewNote);
  els.exportBtn?.addEventListener("click", () => exportUI?.open());
  els.syncBadge?.addEventListener("click", () => syncUI?.open());

  // 搜索
  els.searchInput?.addEventListener("input", () => {
    state.searchQuery = els.searchInput.value.trim();
    if (els.searchClear) els.searchClear.hidden = !els.searchInput.value;
    if (searchDebounce) searchDebounce();
  });
  els.searchClear?.addEventListener("click", () => {
    if (els.searchInput) {
      els.searchInput.value = "";
      els.searchInput.focus();
    }
    state.searchQuery = "";
    if (searchDebounce) searchDebounce.cancel();
    if (els.searchClear) els.searchClear.hidden = true;
    renderAll();
  });
  els.searchClose?.addEventListener("click", closeSearch);

  // 侧栏
  els.sidebarClose?.addEventListener("click", closeSidebar);
  els.backdrop?.addEventListener("click", closeSidebar);
  els.sideNewBtn?.addEventListener("click", () => {
    closeSidebar();
    openNewNote();
  });
  els.navAll?.addEventListener("click", () => selectModule("all"));
  [
    [els.moduleNavXingce, "xingce"],
    [els.moduleNavShenlun, "shenlun"],
  ].forEach(([container]) => {
    container?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-module]");
      if (button) selectModule(button.dataset.module);
    });
  });
  els.sideReviewBtn?.addEventListener("click", () => {
    closeSidebar();
    reviewUI?.open();
  });
  els.sideHelpBtn?.addEventListener("click", () => {
    closeSidebar();
    openHelp();
  });
  els.sideSyncBtn?.addEventListener("click", () => {
    closeSidebar();
    syncUI?.open();
  });

  // 列表筛选
  els.typeChips?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-type]");
    if (!button) return;
    state.typeFilter = button.dataset.type || "all";
    state.subFilter = "all";
    renderAll();
  });
  els.subChips?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sub]");
    if (!button) return;
    state.subFilter = button.dataset.sub || "all";
    renderAll();
  });
  els.sortSelect?.addEventListener("change", () => {
    state.sort = els.sortSelect.value;
    renderAll();
  });
  els.listMeta?.addEventListener("click", (event) => {
    if (event.target.closest("[data-clear-filters]")) clearFilters();
  });

  // 卡片与空态
  els.noteGrid?.addEventListener("click", (event) => {
    const pin = event.target.closest("[data-pin]");
    if (pin) {
      event.preventDefault();
      event.stopPropagation();
      togglePin(pin.dataset.pin);
      return;
    }
    const card = event.target.closest(".note-card");
    if (card) openNote(card.dataset.noteId);
  });
  els.noteGrid?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.target.closest("button")) return;
    const card = event.target.closest(".note-card");
    if (!card) return;
    event.preventDefault();
    openNote(card.dataset.noteId);
  });
  els.emptyState?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-empty-action]");
    if (!button) return;
    const action = button.dataset.emptyAction;
    if (action === "new") openNewNote();
    else if (action === "reset") clearFilters();
    else if (action === "help") openHelp();
  });
  els.overview?.addEventListener("click", (event) => {
    if (event.target.closest('[data-overview="review"]')) {
      reviewUI?.open();
    }
  });

  // 小屏幕切回桌面时收起抽屉
  window.addEventListener("resize", () => {
    if (window.innerWidth > 980 && document.body.classList.contains("sidebar-open")) {
      closeSidebar();
    }
  });

  searchDebounce = debounce(renderAll, 140);
  if (els.sortSelect) els.sortSelect.value = state.sort;
}

// ----------------------------- 同步与启动 -----------------------------

function registerServiceWorker() {
  const secure =
    location.protocol === "https:" ||
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1";
  if (!secure || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.warn("离线缓存未启用：", error);
  });
}

async function init() {
  hydrateIcons(document);

  const ctx = {
    els,
    state,
    toast,
    confirmDialog,
    hydrateIcons,
    lockBody,
    unlockBody,
    pushEscape,
    scheduleSync,
    reloadNotes,
    pauseAutoSync,
    resumeAutoSync,
    openExportForNote: () => {},
    openReview: () => {},
    openSync: () => {},
    openHelp,
    openModal,
    getExportScope,
  };

  engine = new GitHubSyncEngine({
    onStatus: applySyncStatus,
    onBeforeSync: async () => {
      if (editor && editor.isOpen()) {
        await editor.saveNow();
      }
    },
    onAfterSync: async () => {
      await reloadNotes();
    },
    onConflict: (result) => {
      const count = Number(result && result.conflictCount) || 0;
      if (count > 0) {
        toast(`发现 ${count} 条同步冲突，已保留本机内容并生成冲突副本`, "info");
      }
    },
  });
  ctx.engine = engine;

  editor = createEditor(ctx);
  reviewUI = createReview(ctx);
  exportUI = createExportUI(ctx);
  syncUI = createSyncUI(ctx);

  ctx.openExportForNote = (note) => exportUI.openForNote(note);
  ctx.openReview = () => reviewUI.open();
  ctx.openSync = () => syncUI.open();

  bindEvents();

  try {
    await seedIfNeeded();
    await loadNotes();
    renderAll();
  } catch (error) {
    console.error(error);
    toast("打开笔记失败，请刷新页面重试", "error");
    renderAll();
  } finally {
    if (els.bootLoading) els.bootLoading.hidden = true;
  }

  try {
    await engine.init();
    if (engine.isEnabled()) engine.schedule(1500);
  } catch (error) {
    console.error(error);
    applySyncStatus({ state: "error", text: "同步设置读取失败", lastSync: 0 });
  }
  startSyncPolling();

  registerServiceWorker();
}

init().catch((error) => {
  console.error(error);
  if (els.bootLoading) els.bootLoading.hidden = true;
  toast("应用初始化失败，请刷新重试", "error");
});
