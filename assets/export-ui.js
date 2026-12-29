// 导出面板：PDF（打印预览）、Word 和 JSON 备份；打印预览使用 index.html 中的 #printArea。

import { plainTitle } from "./db.js";
import { escapeHtml } from "./util.js";
import { icon } from "./icons.js";
import {
  exportWordFile,
  exportJsonFile,
  preparePrintDocument,
  printFileName,
} from "./export.js";

function scopeCardsHtml(scopes, defaultScope) {
  return scopes
    .map((scope) => {
      const checked = scope.value === defaultScope && !scope.disabled;
      return (
        `<label class="radio-card">` +
        `<input type="radio" name="exportScope" value="${escapeHtml(scope.value)}"${checked ? " checked" : ""}${scope.disabled ? " disabled" : ""}>` +
        `<strong>${escapeHtml(scope.label)}</strong>` +
        `<small>${escapeHtml(scope.hint)}</small>` +
        `</label>`
      );
    })
    .join("");
}

export function createExportUI(ctx) {
  let printOpen = false;
  let printEscapeRemove = null;
  let printPrevFocus = null;
  let printPrevTitle = "";

  function openPrintPreview(notes, label, docTitle) {
    const els = ctx.els;
    if (!els.printArea || !els.printDocument) {
      ctx.toast("打印预览不可用，请刷新页面后重试", "error");
      return;
    }
    if (!notes.length) {
      ctx.toast("没有可以导出的笔记", "info");
      return;
    }
    if (printOpen) closePrintPreview();

    printPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    printPrevTitle = document.title;
    preparePrintDocument(els.printDocument, notes, {
      title: docTitle,
      scopeLabel: label,
    });
    if (els.printToolbarTitle) {
      els.printToolbarTitle.textContent = `${docTitle} · ${notes.length} 条`;
    }
    document.title = printFileName(notes, docTitle);
    els.printArea.hidden = false;
    ctx.lockBody("print");
    if (!printEscapeRemove) printEscapeRemove = ctx.pushEscape(() => closePrintPreview());
    printOpen = true;
    const scroller = els.printArea.querySelector(".print-scroll");
    if (scroller) scroller.scrollTop = 0;
    requestAnimationFrame(() => {
      if (printOpen && els.printGoBtn) {
        try {
          els.printGoBtn.focus({ preventScroll: true });
        } catch (error) {
          /* ignore */
        }
      }
    });
  }

  function closePrintPreview() {
    if (!printOpen) return;
    const els = ctx.els;
    if (els.printArea) els.printArea.hidden = true;
    ctx.unlockBody("print");
    if (printEscapeRemove) {
      printEscapeRemove();
      printEscapeRemove = null;
    }
    document.title = printPrevTitle;
    printOpen = false;
    const focus = printPrevFocus;
    printPrevFocus = null;
    if (focus && document.contains(focus)) {
      try {
        focus.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
    }
  }

  function openChooser(config) {
    const scopes = config.scopes || [];
    const hasScopes = scopes.length > 1;
    const defaultScope = config.defaultScope || (scopes[0] && scopes[0].value) || "all";
    const scopeSection = hasScopes
      ? `<div class="modal-section-title">导出范围</div>` +
        `<div class="export-scope">${scopeCardsHtml(scopes, defaultScope)}</div>`
      : `<p class="form-hint export-scope-summary">${config.scopeText || ""}</p>`;
    const body =
      scopeSection +
      `<div class="modal-section-title">选择格式</div>` +
      `<div class="export-actions">` +
      `<button class="export-action pdf" type="button" data-export-action="pdf">` +
      `<span class="export-action-ico">${icon("download", 20)}</span>` +
      `<span class="export-action-text"><strong>PDF（打印预览）</strong><small>适合直接阅读、打印和存档</small></span>` +
      `${icon("arrowRight", 18)}</button>` +
      `<button class="export-action word" type="button" data-export-action="word">` +
      `<span class="export-action-ico">${icon("note", 20)}</span>` +
      `<span class="export-action-text"><strong>Word (.doc)</strong><small>保留标题层级，方便继续编辑</small></span>` +
      `${icon("arrowRight", 18)}</button>` +
      `<button class="export-action json" type="button" data-export-action="json">` +
      `<span class="export-action-ico">${icon("copy", 20)}</span>` +
      `<span class="export-action-text"><strong>JSON 备份</strong><small>完整保留正文、标签、复习记录和修改时间</small></span>` +
      `${icon("arrowRight", 18)}</button>` +
      `</div>` +
      `<p class="form-hint">PDF 会先打开预览，再点「打印 / 存为 PDF」，在系统面板里选择「存储为 PDF」或分享到“文件”即可。</p>`;

    let modal;
    modal = ctx.openModal({
      title: config.title,
      subtitle: config.subtitle,
      body,
      footer: `<button class="btn ghost" type="button" data-export-cancel>关闭</button>`,
      initialFocus: '[data-export-action="pdf"]',
      onClose: () => {
        modal = null;
      },
    });

    const resolveSelection = () => {
      let value = config.defaultScope;
      if (hasScopes) {
        const checked = modal.bodyEl.querySelector('input[name="exportScope"]:checked');
        if (checked) value = checked.value;
      }
      return {
        notes: config.getNotes(value) || [],
        label: config.getLabel(value) || "",
      };
    };

    modal.bodyEl.addEventListener("click", (event) => {
      const button = event.target.closest("[data-export-action]");
      if (!button) return;
      const action = button.dataset.exportAction;
      const { notes, label } = resolveSelection();
      if (!notes.length) {
        ctx.toast("没有可以导出的笔记", "info");
        return;
      }
      if (action === "pdf") {
        const docTitle = config.docTitle;
        modal.close();
        openPrintPreview(notes, label, docTitle);
        return;
      }
      try {
        let filename;
        if (action === "word") {
          filename = exportWordFile(notes, { title: config.docTitle, scopeLabel: label });
        } else if (action === "json") {
          filename = exportJsonFile(notes, { title: config.docTitle });
        } else {
          return;
        }
        modal.close();
        ctx.toast(`已导出：${filename}`, "success");
      } catch (error) {
        console.error(error);
        ctx.toast(`导出失败：${(error && error.message) || "请重试"}`, "error");
      }
    });

    const cancelButton = modal.root.querySelector("[data-export-cancel]");
    if (cancelButton) cancelButton.addEventListener("click", () => modal && modal.close());
  }

  function open() {
    const scope = ctx.getExportScope ? ctx.getExportScope() : null;
    if (!scope || !scope.allCount) {
      ctx.toast("还没有可以导出的笔记", "info");
      return;
    }
    const filterLabel = scope.filterLabel || "全部笔记";
    const hasFilter =
      scope.visibleCount !== scope.allCount || filterLabel !== "全部笔记";
    if (!hasFilter) {
      openChooser({
        title: "导出笔记",
        subtitle: "PDF / Word / JSON 都可以离线生成",
        scopes: [],
        defaultScope: "all",
        scopeText: `导出范围：全部笔记（${scope.allCount} 条，按模块整理）`,
        docTitle: "上岸手记",
        getNotes: () => scope.allNotes,
        getLabel: () => "全部笔记",
      });
      return;
    }

    const scopes = [
      {
        value: "visible",
        label: "当前列表",
        hint: `${filterLabel} · ${scope.visibleCount} 条`,
        disabled: scope.visibleCount === 0,
      },
      {
        value: "all",
        label: "全部笔记",
        hint: `${scope.allCount} 条 · 按模块整理`,
        disabled: false,
      },
    ];
    openChooser({
      title: "导出笔记",
      subtitle: "当前筛选或全部笔记，任选一种范围",
      scopes,
      defaultScope: scope.visibleCount > 0 ? "visible" : "all",
      docTitle: "上岸手记",
      getNotes: (value) => (value === "visible" ? scope.visibleNotes : scope.allNotes),
      getLabel: (value) => (value === "visible" ? filterLabel : "全部笔记"),
    });
  }

  function openForNote(note) {
    if (!note) {
      ctx.toast("这条笔记不存在", "error");
      return;
    }
    const title = plainTitle(note);
    openChooser({
      title: "导出这条笔记",
      subtitle: "只导出当前这一条，不包含其他笔记",
      scopes: [],
      defaultScope: "single",
      scopeText: `当前笔记：<strong>${escapeHtml(title)}</strong>`,
      docTitle: title,
      getNotes: () => [note],
      getLabel: () => "单条笔记",
    });
  }

  // 打印预览不是 modal，由本模块直接管理；两个按钮各只绑定一次。
  const els = ctx.els;
  if (els.printBackBtn) {
    els.printBackBtn.addEventListener("click", closePrintPreview);
  }
  if (els.printGoBtn) {
    els.printGoBtn.addEventListener("click", () => {
      if (!printOpen) return;
      try {
        window.print();
      } catch (error) {
        console.error(error);
        ctx.toast("无法打开打印面板，请使用浏览器菜单打印", "error");
      }
    });
  }
  if (els.printArea) {
    els.printArea.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const buttons = [els.printBackBtn, els.printGoBtn].filter(Boolean);
      if (!buttons.length) return;
      const index = buttons.indexOf(document.activeElement);
      event.preventDefault();
      const next = event.shiftKey
        ? index <= 0
          ? buttons.length - 1
          : index - 1
        : index === buttons.length - 1
          ? 0
          : index + 1;
      buttons[next].focus();
    });
  }

  return { open, openForNote };
}
