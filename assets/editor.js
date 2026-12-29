// 笔记编辑器：本机 IndexedDB 优先，输入停顿后自动保存。
// 编辑期间暂停自动同步，关闭后再合并，避免远端结果悄悄覆盖正在写的内容。

import {
  MODULES,
  MODULE_MAP,
  NOTE_TYPES,
  TYPE_MAP,
  HIGHLIGHT_COLORS,
  TEMPLATES,
  getNote,
  putNote,
  deleteNoteRow,
  createNote,
  normalizeNote,
  startOfToday,
} from "./db.js";
import { getPendingDeletes, savePendingDeletes } from "./sync.js";
import {
  cloneNote,
  compressImageFile,
  escapeHtml,
  formatDateTime,
  sanitizeHtml,
} from "./util.js";
import { createHandwriting } from "./handwriting.js";

const SAVE_DELAY = 650;

function parseTags(value) {
  return Array.from(
    new Set(
      String(value || "")
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean)
    )
  ).slice(0, 30);
}

function compactContent(html) {
  const safe = sanitizeHtml(html || "");
  if (!safe) return "";
  const holder = document.createElement("div");
  holder.innerHTML = safe;
  const hasImage = Boolean(holder.querySelector("img"));
  const hasText = Boolean(holder.textContent.replace(/\u00a0/g, " ").trim());
  return hasImage || hasText ? safe : "";
}

function signatureOf(note) {
  if (!note) return "";
  const srs = note.srs || {};
  return JSON.stringify({
    module: note.module || "",
    type: note.type || "",
    subcategory: note.subcategory || "",
    title: note.title || "",
    content: note.content || "",
    tags: Array.isArray(note.tags) ? note.tags : [],
    pinned: Boolean(note.pinned),
    srsEnabled: Boolean(srs.enabled),
    srsEase: srs.ease ?? null,
    srsInterval: srs.interval ?? null,
    srsDue: srs.due ?? null,
    srsReps: srs.reps ?? null,
    srsLapses: srs.lapses ?? null,
  });
}

export function createEditor(ctx) {
  const {
    els,
    toast,
    confirmDialog,
    hydrateIcons,
    lockBody,
    unlockBody,
    pushEscape,
  } = ctx;

  const handwriter = createHandwriting(ctx);

  let isOpen = false;
  let current = null;
  let isNew = false;
  let initialSignature = "";
  let saveTimer = null;
  let saveChain = Promise.resolve(true);
  let editVersion = 0;
  let closing = false;
  let deleting = false;
  let removeEscape = null;
  let highlightRange = null;
  let imageInsertRange = null;
  let lastEditorSelection = null;
  let lastTextSelection = null;

  function editorActive() {
    const active = document.activeElement;
    return active === els.editorContent || els.editorContent.contains(active);
  }

  function captureCurrentRange() {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!els.editorContent.contains(range.commonAncestorContainer)) return null;
    return range.cloneRange();
  }

  function isValidRange(range) {
    return Boolean(
      range &&
        els.editorContent.contains(range.startContainer) &&
        els.editorContent.contains(range.endContainer)
    );
  }

  function commandRange() {
    const range = captureCurrentRange();
    if (range) return range;
    if (!editorActive() && isValidRange(lastEditorSelection)) {
      return lastEditorSelection.cloneRange();
    }
    return null;
  }

  function highlightSelection() {
    const currentRange = captureCurrentRange();
    if (currentRange && !currentRange.collapsed) return currentRange;
    if (currentRange && currentRange.collapsed && editorActive()) return null;
    if (
      lastTextSelection &&
      !lastTextSelection.collapsed &&
      isValidRange(lastTextSelection) &&
      !editorActive()
    ) {
      return lastTextSelection.cloneRange();
    }
    return null;
  }

  function focusAtEnd() {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(els.editorContent);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function focusEditorFor(range, atEndIfMissing = true) {
    els.editorContent.focus({ preventScroll: true });
    if (range && isValidRange(range)) {
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return;
    }
    if (atEndIfMissing) focusAtEnd();
  }

  function setSaveState(text, state) {
    els.editorSaveState.textContent = text;
    els.editorSaveState.dataset.state = state;
  }

  function updateEditorInfo() {
    if (!current) return;
    const module = MODULE_MAP[current.module];
    const type = TYPE_MAP[current.type];
    els.editorInfo.textContent = `${module ? module.name : "未分类"} · ${type ? type.name : "笔记"} · ${formatDateTime(
      current.updatedAt
    )}`;
  }

  function ensureStyleMode() {
    try {
      document.execCommand("styleWithCSS", false, true);
    } catch (_error) {
      /* 旧浏览器会忽略这个命令 */
    }
  }

  function buildSelectors() {
    els.editorModule.innerHTML = MODULES.map(
      (module) => `<option value="${module.id}">${escapeHtml(module.name)}</option>`
    ).join("");
    els.editorType.innerHTML = NOTE_TYPES.map(
      (type) => `<option value="${type.id}">${escapeHtml(type.name)}</option>`
    ).join("");
  }

  function buildPopoverContent() {
    els.hlPalette.innerHTML = HIGHLIGHT_COLORS.map(
      (item) =>
        `<button class="hl-swatch" type="button" data-hl-color="${item.color}" style="background-color:${item.color}" title="${escapeHtml(
          item.name
        )}" aria-label="${escapeHtml(item.name)}"></button>`
    ).join("");
    els.templateList.innerHTML = TEMPLATES.map(
      (template) =>
        `<button class="template-item" type="button" data-template="${template.id}"><strong>${escapeHtml(
          template.name
        )}</strong><small>${escapeHtml(template.desc)}</small></button>`
    ).join("");
  }

  function refreshSubcategorySuggestions(moduleId) {
    const values = Array.from(
      new Set(
        ctx.state.notes
          .filter(
            (note) =>
              note &&
              !note.deleted &&
              note.subcategory &&
              (moduleId === "all" || note.module === moduleId)
          )
          .map((note) => String(note.subcategory || "").trim())
          .filter(Boolean)
      )
    ).slice(0, 60);
    els.subcategoryList.innerHTML = values
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
  }

  function hidePopoverNodes() {
    els.highlightPopover.hidden = true;
    els.templatePopover.hidden = true;
    els.editorMenuPopover.hidden = true;
  }

  function closeAllPopovers() {
    hidePopoverNodes();
    highlightRange = null;
  }

  function positionPopover(popover, anchor) {
    popover.hidden = false;
    const rect = popover.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    let left = anchorRect.left;
    let top = anchorRect.bottom + 8;
    const margin = 8;
    if (left + rect.width > window.innerWidth - margin) {
      left = window.innerWidth - rect.width - margin;
    }
    if (left < margin) left = margin;
    if (top + rect.height > window.innerHeight - margin) {
      top = Math.max(margin, anchorRect.top - rect.height - 8);
    }
    popover.style.left = `${left}px`;
    popover.style.top = `${Math.max(margin, top)}px`;
  }

  function showPopover(popover, anchor) {
    hidePopoverNodes();
    positionPopover(popover, anchor);
  }

  function anyPopoverOpen() {
    return !els.highlightPopover.hidden || !els.templatePopover.hidden || !els.editorMenuPopover.hidden;
  }

  function clearStoredRanges() {
    lastEditorSelection = null;
    lastTextSelection = null;
    highlightRange = null;
    imageInsertRange = null;
  }

  function markEdited() {
    if (!isOpen || deleting) return;
    editVersion += 1;
    setSaveState("未保存", "dirty");
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveNow();
    }, SAVE_DELAY);
  }

  function readDraftFromDom() {
    const srs = { ...((current && current.srs) || {}) };
    const wasEnabled = Boolean(srs.enabled);
    srs.enabled = Boolean(els.editorSrs.checked);
    if (srs.enabled && !wasEnabled) {
      srs.due = startOfToday();
    }
    if (srs.enabled && !srs.due) {
      srs.due = startOfToday();
    }
    return normalizeNote({
      ...current,
      module: MODULE_MAP[els.editorModule.value] ? els.editorModule.value : "common",
      type: TYPE_MAP[els.editorType.value] ? els.editorType.value : "point",
      subcategory: els.editorSubcategory.value.trim().slice(0, 60),
      title: els.editorTitle.value.trim().slice(0, 500),
      content: compactContent(els.editorContent.innerHTML),
      tags: parseTags(els.editorTags.value),
      pinned: Boolean(els.editorPin.checked),
      srs,
      updatedAt: Date.now(),
      dirty: true,
    });
  }

  async function performSave() {
    if (!isOpen || !current) return false;
    const versionAtStart = editVersion;
    let draft;
    try {
      draft = readDraftFromDom();
    } catch (error) {
      setSaveState("保存失败", "error");
      console.error(error);
      return false;
    }
    const signature = signatureOf(draft);
    if (signature === initialSignature) {
      setSaveState("已保存", "saved");
      return true;
    }
    setSaveState("保存中…", "saving");
    try {
      await putNote(draft);
    } catch (error) {
      console.error(error);
      setSaveState("保存失败", "error");
      if (error && error.name === "QuotaExceededError") {
        toast("本机存储空间不足：请删除一些大图片，或先导出备份", "error");
      } else {
        toast(`保存失败：${(error && error.message) || "请重试"}`, "error");
      }
      return false;
    }
    current = draft;
    isNew = false;
    initialSignature = signature;
    if (editVersion === versionAtStart) setSaveState("已保存", "saved");
    else setSaveState("未保存", "dirty");
    updateEditorInfo();
    ctx.scheduleSync(800);
    return true;
  }

  function saveNow() {
    if (!isOpen) return Promise.resolve(false);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveChain = saveChain
      .then(() => performSave())
      .catch((error) => {
        console.error(error);
        setSaveState("保存失败", "error");
        toast("自动保存没有成功，请稍后再试", "error");
        return false;
      });
    return saveChain;
  }

  function teardownEditor({ resume = true } = {}) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    closeAllPopovers();
    if (handwriter.isOpen()) handwriter.close({ silent: true });
    if (removeEscape) {
      removeEscape();
      removeEscape = null;
    }
    unlockBody("editor");
    els.editorLayer.hidden = true;
    els.editorLayer.setAttribute("aria-hidden", "true");
    isOpen = false;
    current = null;
    isNew = false;
    deleting = false;
    initialSignature = "";
    clearStoredRanges();
    editVersion = 0;
    if (resume) ctx.resumeAutoSync();
  }

  async function close({ skipSave = false } = {}) {
    if (!isOpen) return false;
    if (closing) return false;
    closing = true;
    try {
      if (!skipSave) {
        const saved = await saveNow();
        if (!saved) {
          toast("笔记还在编辑器里，没有保存成功。请先处理后再返回", "error");
          return false;
        }
      }
      teardownEditor();
      await ctx.reloadNotes();
      return true;
    } finally {
      closing = false;
    }
  }

  async function open(id = null, prefill = {}) {
    if (isOpen) return false;
    let note = null;
    try {
      if (id) {
        const stored = await getNote(id);
        if (!stored || stored.deleted) {
          toast("这条笔记不存在或已经被删除", "error");
          return false;
        }
        note = cloneNote(stored);
      } else {
        note = createNote({
          module: prefill.module || "verbal",
          type: prefill.type,
          subcategory: prefill.subcategory || "",
        });
      }
    } catch (error) {
      console.error(error);
      toast(`打开笔记失败：${(error && error.message) || "请刷新重试"}`, "error");
      return false;
    }

    note.content = compactContent(note.content);
    note.tags = Array.isArray(note.tags) ? [...note.tags] : [];
    note.srs = { ...(note.srs || {}) };
    current = note;
    isNew = !id;
    deleting = false;
    closing = false;
    editVersion = 0;
    initialSignature = signatureOf(note);
    clearStoredRanges();
    closeAllPopovers();

    els.editorModule.value = note.module;
    els.editorType.value = note.type;
    els.editorSubcategory.value = note.subcategory || "";
    els.editorTags.value = note.tags.join(", ");
    els.editorPin.checked = Boolean(note.pinned);
    els.editorSrs.checked = Boolean(note.srs.enabled);
    els.editorTitle.value = note.title || "";
    els.editorContent.innerHTML = note.content;
    els.editorContentWrap.scrollTop = 0;
    refreshSubcategorySuggestions(note.module);
    updateEditorInfo();
    setSaveState("已保存", "saved");
    hydrateIcons(els.editorLayer);

    isOpen = true;
    els.editorLayer.hidden = false;
    els.editorLayer.setAttribute("aria-hidden", "false");
    lockBody("editor");
    ctx.pauseAutoSync();
    removeEscape = pushEscape(() => {
      if (!isOpen) return;
      if (anyPopoverOpen()) {
        closeAllPopovers();
        return;
      }
      close();
    });
    return true;
  }

  async function ensureSaved() {
    const saved = await saveNow();
    return Boolean(saved && !isNew);
  }

  function insertTemplate(id) {
    const template = TEMPLATES.find((item) => item.id === id);
    if (!template) return;
    closeAllPopovers();
    focusEditorFor(null, true);
    let inserted = false;
    try {
      inserted = document.execCommand("insertHTML", false, template.html);
    } catch (_error) {
      /* fallback below */
    }
    if (!inserted) {
      els.editorContent.insertAdjacentHTML("beforeend", template.html);
    }
    focusAtEnd();
    window.setTimeout(() => {
      els.editorContentWrap.scrollTop = els.editorContentWrap.scrollHeight;
    }, 0);
    clearStoredRanges();
    markEdited();
  }

  function insertImageNode(dataUrl, { append = false, range = null } = {}) {
    if (!isOpen) return;
    closeAllPopovers();
    const editor = els.editorContent;
    let afterNode = null;
    let shouldAppend = append;

    if (!shouldAppend) {
      const target = range && isValidRange(range) ? range : commandRange();
      if (target && isValidRange(target)) {
        let node = target.startContainer;
        while (node && node !== editor && node.parentNode !== editor) {
          node = node.parentNode;
        }
        if (node && node !== editor && node.parentNode === editor) {
          afterNode = node;
        }
      }
      if (!afterNode) shouldAppend = true;
    }

    const imageParagraph = document.createElement("p");
    const image = document.createElement("img");
    image.src = dataUrl;
    image.alt = "笔记图片";
    imageParagraph.appendChild(image);
    const nextParagraph = document.createElement("p");
    nextParagraph.innerHTML = "<br>";

    if (shouldAppend) {
      editor.appendChild(imageParagraph);
      editor.appendChild(nextParagraph);
    } else {
      afterNode.after(imageParagraph);
      imageParagraph.after(nextParagraph);
    }

    els.editorContent.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (selection) {
      const caret = document.createRange();
      caret.setStart(nextParagraph, 0);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
    }
    clearStoredRanges();
    markEdited();
    requestAnimationFrame(() => {
      nextParagraph.scrollIntoView({ block: "nearest" });
    });
  }

  async function insertImageFile(file, range = null) {
    if (!file) return;
    let dataUrl;
    try {
      dataUrl = await compressImageFile(file);
    } catch (error) {
      toast((error && error.message) || "图片处理失败", "error");
      return;
    }
    insertImageNode(dataUrl, { append: false, range });
  }

  function runCommand(command, value) {
    if (!isOpen || !command) return;
    closeAllPopovers();

    if (command === "undo" || command === "redo") {
      els.editorContent.focus({ preventScroll: true });
      try {
        document.execCommand(command, false, null);
      } catch (_error) {
        /* ignore */
      }
      markEdited();
      return;
    }

    const range = commandRange();
    focusEditorFor(range, true);
    ensureStyleMode();
    let executed = false;
    try {
      executed = document.execCommand(command, false, value ?? null);
    } catch (_error) {
      executed = false;
    }
    if (!executed && command === "formatBlock" && value) {
      try {
        document.execCommand("formatBlock", false, `<${value}>`);
      } catch (_error) {
        /* ignore */
      }
    }
    markEdited();
  }

  function runAction(action) {
    if (!isOpen) return;
    if (action === "checklist") {
      closeAllPopovers();
      focusEditorFor(commandRange(), true);
      try {
        document.execCommand("insertText", false, "☐ ");
      } catch (_error) {
        /* ignore */
      }
      markEdited();
    } else if (action === "removeFormat") {
      closeAllPopovers();
      focusEditorFor(commandRange(), true);
      ensureStyleMode();
      try {
        document.execCommand("removeFormat", false, null);
        document.execCommand("hiliteColor", false, "transparent");
      } catch (_error) {
        /* ignore */
      }
      markEdited();
    }
  }

  function toggleHighlight() {
    if (!isOpen) return;
    if (!els.highlightPopover.hidden) {
      closeAllPopovers();
      return;
    }
    const range = highlightSelection();
    if (!range) {
      toast("先选中要标记的文字，再点高亮", "error");
      return;
    }
    closeAllPopovers();
    highlightRange = range.cloneRange();
    showPopover(els.highlightPopover, els.hlToggle);
  }

  function applyHighlight(colorValue) {
    if (!isOpen) return;
    const range = highlightRange;
    closeAllPopovers();
    if (!range || !isValidRange(range)) {
      toast("选中的文字已经发生了变化，请重新选择", "error");
      return;
    }
    focusEditorFor(range, false);
    ensureStyleMode();
    let done = false;
    try {
      done = document.execCommand("hiliteColor", false, colorValue);
      if (!done) done = document.execCommand("backColor", false, colorValue);
    } catch (_error) {
      done = false;
    }
    if (!done) {
      toast("这个浏览器暂时不支持高亮，请试试电脑端 Chrome 或 Safari", "error");
    }
    markEdited();
  }

  function toggleTemplate() {
    if (!isOpen) return;
    if (!els.templatePopover.hidden) {
      closeAllPopovers();
      return;
    }
    closeAllPopovers();
    showPopover(els.templatePopover, els.templateBtn);
  }

  function toggleMenu() {
    if (!isOpen) return;
    if (!els.editorMenuPopover.hidden) {
      closeAllPopovers();
      return;
    }
    closeAllPopovers();
    showPopover(els.editorMenuPopover, els.editorMoreBtn);
  }

  async function duplicateCurrent() {
    closeAllPopovers();
    if (!(await ensureSaved())) {
      toast("还没有可复制的内容", "error");
      return;
    }
    const source = current;
    const copy = createNote({
      module: source.module,
      type: source.type,
      subcategory: source.subcategory,
      title: source.title ? `${source.title} · 副本` : "",
      content: source.content,
      tags: [...source.tags],
      pinned: false,
      srs: { ...source.srs },
      sample: false,
      dirty: true,
    });
    try {
      await putNote(copy);
    } catch (error) {
      console.error(error);
      toast(`复制失败：${(error && error.message) || "请重试"}`, "error");
      return;
    }
    const copyId = copy.id;
    toast("已复制为新笔记", "success");
    await close({ skipSave: true });
    await open(copyId);
  }

  async function exportCurrent() {
    closeAllPopovers();
    if (!(await ensureSaved())) {
      toast("还没有可导出的内容", "error");
      return;
    }
    ctx.openExportForNote(current);
  }

  async function deleteCurrent() {
    closeAllPopovers();
    if (!isOpen || !current) return;
    const target = current;
    if (isNew) {
      const draft = readDraftFromDom();
      const hasChanges = signatureOf(draft) !== initialSignature;
      if (hasChanges) {
        const confirmed = await confirmDialog({
          title: "放弃这条未保存的笔记？",
          message: "当前输入的内容还没有保存，删除后会丢失。",
          confirmLabel: "放弃笔记",
          cancelLabel: "继续编辑",
          danger: true,
        });
        if (!confirmed) return;
      }
      deleting = true;
      teardownEditor();
      await ctx.reloadNotes();
      return;
    }

    const confirmed = await confirmDialog({
      title: "删除这条笔记？",
      message: "本机会立即移除这条笔记；如果开启了同步，下次同步时其他设备也会同步删除。删除后不可恢复。",
      confirmLabel: "删除笔记",
      cancelLabel: "取消",
      danger: true,
    });
    if (!confirmed) return;
    deleting = true;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      await saveChain;
    } catch (_error) {
      /* 保存失败也继续删除，避免笔记删不掉 */
    }
    const id = target.id;
    const fallback = cloneNote(target);
    teardownEditor({ resume: false });
    let latest = null;
    try {
      latest = await getNote(id);
    } catch (_error) {
      latest = null;
    }
    const tombstoneSource = latest || fallback;
    try {
      const pending = await getPendingDeletes();
      const next = pending
        .filter((item) => !item || item.id !== id)
        .concat([
          {
            ...cloneNote(tombstoneSource),
            deleted: true,
            dirty: true,
          },
        ]);
      await savePendingDeletes(next);
      await deleteNoteRow(id);
    } catch (error) {
      console.error(error);
      toast(`删除失败：${(error && error.message) || "请重试"}`, "error");
    }
    ctx.resumeAutoSync();
    ctx.scheduleSync(400);
    await ctx.reloadNotes();
    toast("笔记已删除", "success");
  }

  function bindPopoverDismissal() {
    document.addEventListener("pointerdown", (event) => {
      if (!isOpen || !anyPopoverOpen()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".ed-popover")) return;
      if (target.closest("#hlToggle, #templateBtn, #editorMoreBtn")) return;
      closeAllPopovers();
    });
    els.editorToolbar.addEventListener("scroll", () => {
      if (isOpen && anyPopoverOpen()) closeAllPopovers();
    });
    window.addEventListener("resize", () => {
      if (isOpen && anyPopoverOpen()) closeAllPopovers();
    });
  }

  function bindSelectionTracking() {
    document.addEventListener("selectionchange", () => {
      if (!isOpen) return;
      const range = captureCurrentRange();
      if (!range) return;
      lastEditorSelection = range;
      if (!range.collapsed) lastTextSelection = range.cloneRange();
    });
  }

  function bindEditor() {
    els.editorBack.addEventListener("click", () => close());

    els.editorTitle.addEventListener("input", markEdited);
    els.editorTags.addEventListener("input", markEdited);
    els.editorSubcategory.addEventListener("input", markEdited);
    els.editorType.addEventListener("change", markEdited);
    els.editorPin.addEventListener("change", markEdited);
    els.editorSrs.addEventListener("change", markEdited);
    els.editorModule.addEventListener("change", () => {
      refreshSubcategorySuggestions(els.editorModule.value);
      markEdited();
    });
    els.editorContent.addEventListener("input", markEdited);

    els.editorToolbar.addEventListener("mousedown", (event) => {
      const button = event.target.closest("button");
      if (button) event.preventDefault();
    });
    els.editorToolbar.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button || !isOpen) return;
      if (button.id === "hlToggle") {
        toggleHighlight();
      } else if (button.id === "insertImageBtn") {
        closeAllPopovers();
        imageInsertRange = commandRange();
        els.imageInput.value = "";
        els.imageInput.click();
      } else if (button.id === "handwritingBtn") {
        closeAllPopovers();
        handwriter.open({
          onInsert: (dataUrl) => {
            insertImageNode(dataUrl, { append: true });
          },
        });
      } else if (button.id === "templateBtn") {
        toggleTemplate();
      } else if (button.dataset.cmd) {
        runCommand(button.dataset.cmd, button.dataset.value);
      } else if (button.dataset.action) {
        runAction(button.dataset.action);
      }
    });

    els.imageInput.addEventListener("change", () => {
      const file = els.imageInput.files && els.imageInput.files[0];
      const range = imageInsertRange;
      els.imageInput.value = "";
      if (!file) return;
      insertImageFile(file, range);
    });

    els.editorContent.addEventListener("paste", (event) => {
      if (!isOpen) return;
      const items = Array.from((event.clipboardData && event.clipboardData.items) || []);
      const imageItem = items.find(
        (item) => item.kind === "file" && item.type && item.type.startsWith("image/")
      );
      if (!imageItem) return;
      event.preventDefault();
      const file = imageItem.getAsFile();
      if (!file) return;
      const range = commandRange();
      insertImageFile(file, range);
    });

    els.editorMoreBtn.addEventListener("click", toggleMenu);
    els.editorMenuPopover.addEventListener("click", (event) => {
      const item = event.target.closest("[data-editor-menu]");
      if (!item) return;
      closeAllPopovers();
      const action = item.dataset.editorMenu;
      if (action === "duplicate") duplicateCurrent();
      else if (action === "export") exportCurrent();
      else if (action === "delete") deleteCurrent();
    });
    els.templateList.addEventListener("click", (event) => {
      const item = event.target.closest("[data-template]");
      if (item) insertTemplate(item.dataset.template);
    });
    els.hlPalette.addEventListener("click", (event) => {
      const swatch = event.target.closest("[data-hl-color]");
      if (swatch) applyHighlight(swatch.dataset.hlColor);
    });
    els.hlClear.addEventListener("click", () => applyHighlight("transparent"));
    els.editorDeleteBtn.addEventListener("click", deleteCurrent);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && isOpen && !deleting) {
        saveNow();
      }
    });
    window.addEventListener("pagehide", () => {
      if (isOpen && !deleting) saveNow();
    });
    window.addEventListener("beforeunload", (event) => {
      if (!isOpen || deleting) return;
      try {
        const draft = readDraftFromDom();
        if (signatureOf(draft) !== initialSignature) {
          event.preventDefault();
          event.returnValue = "";
        }
      } catch (_error) {
        /* ignore */
      }
    });
    document.addEventListener("keydown", (event) => {
      if (!isOpen) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveNow();
      }
    });
  }

  buildSelectors();
  buildPopoverContent();
  bindEditor();
  bindPopoverDismissal();
  bindSelectionTracking();

  return {
    open,
    close,
    saveNow,
    isOpen: () => isOpen,
  };
}
