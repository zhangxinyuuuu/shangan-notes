// 导出：A4 打印/PDF、Word 兼容 .doc、JSON 备份。全部在浏览器内完成。

import { MODULES, MODULE_MAP, TYPE_MAP } from "./db.js";
import {
  escapeHtml,
  formatDate,
  formatDateTime,
  nowStamp,
  sanitizeHtml,
  stripHtml,
  downloadBlob,
} from "./util.js";

function safeFileName(value) {
  return String(value || "上岸手记")
    .replace(/[\\/:*?"<>|\r\n]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "上岸手记";
}

function noteTitle(note) {
  const title = String(note.title || "").trim();
  if (title) return title;
  const line = stripHtml(note.content || "").replace(/\s+/g, " ").trim().slice(0, 34);
  return line || "无标题笔记";
}

function metaPills(note) {
  const mod = MODULE_MAP[note.module] || MODULE_MAP.common;
  const type = TYPE_MAP[note.type] || TYPE_MAP.point;
  const pieces = [`<span>${escapeHtml(mod.name)}</span>`, `<span>${escapeHtml(type.name)}</span>`];
  if (note.subcategory) pieces.push(`<span>${escapeHtml(note.subcategory)}</span>`);
  if (note.tags && note.tags.length) pieces.push(`<span>${escapeHtml(note.tags.join(" · "))}</span>`);
  pieces.push(`<span>更新于 ${escapeHtml(formatDate(note.updatedAt))}</span>`);
  return pieces.join("");
}

function grouped(notes) {
  const byModule = new Map();
  for (const note of notes) {
    const id = MODULE_MAP[note.module] ? note.module : "common";
    if (!byModule.has(id)) byModule.set(id, []);
    byModule.get(id).push(note);
  }
  return MODULES.map((m) => ({ module: m, notes: byModule.get(m.id) || [] })).filter((g) => g.notes.length);
}

function sortForExport(notes) {
  return [...notes].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

function noteHtml(note, index) {
  const mod = MODULE_MAP[note.module] || MODULE_MAP.common;
  const type = TYPE_MAP[note.type] || TYPE_MAP.point;
  const title = noteTitle(note);
  const kicker = [mod.name, type.name, note.subcategory].filter(Boolean).join(" · ");
  const content = sanitizeHtml(note.content || "");
  const imgCount = (content.match(/<img\b/gi) || []).length;
  const meta = [];
  if (note.tags && note.tags.length) meta.push(note.tags.join(" · "));
  meta.push(`创建 ${formatDate(note.createdAt)}`);
  meta.push(`更新 ${formatDate(note.updatedAt)}`);
  if (imgCount) meta.push(`图片 ${imgCount} 张`);
  return (
    `<article class="print-note" id="export-note-${index}">` +
    `<header class="print-note-head">` +
    `<div class="print-note-kicker">${escapeHtml(kicker)}</div>` +
    `<h2 class="print-note-title">${escapeHtml(title)}</h2>` +
    `<div class="print-note-meta">${meta.map((x) => `<span>${escapeHtml(x)}</span>`).join("")}</div>` +
    `</header>` +
    `<div class="print-note-content">${content || "<p>（暂无正文）</p>"}</div>` +
    `</article>`
  );
}

/**
 * 生成 A4 打印/PDF 预览的 HTML。
 * 2 条及以上带封面和板块目录；1 条时为紧凑单页样式。
 */
export function buildPrintDocument(notes, { title = "上岸手记 · 笔记导出", scopeLabel = "" } = {}) {
  const list = Array.isArray(notes) ? notes.filter(Boolean) : [];
  if (!list.length) return `<p class="print-empty">没有可导出的笔记。</p>`;
  const groups = grouped(list);
  const now = Date.now();
  const coverTitle = String(title || "上岸手记 · 笔记导出").trim() || "上岸手记 · 笔记导出";

  if (list.length === 1) {
    return noteHtml(list[0], 0);
  }

  const toc = groups
    .map((g) => `<li>${escapeHtml(g.module.name)}（${g.notes.length} 条）</li>`)
    .join("");

  const body = groups
    .map((g) => sortForExport(g.notes).map((n) => noteHtml(n, list.indexOf(n))).join(""))
    .join("");

  return (
    `<section class="print-cover">` +
    `<div class="seal">岸</div>` +
    `<h1>${escapeHtml(coverTitle)}</h1>` +
    `<p class="print-sub">行测六大板块 · 申论积累</p>` +
    `<div class="print-info">` +
    `<span>共 ${list.length} 条笔记</span>` +
    `<span>${scopeLabel ? escapeHtml(scopeLabel) + " · " : ""}导出于 ${escapeHtml(formatDateTime(now))}</span>` +
    `<span>由「上岸手记」生成</span>` +
    `</div>` +
    `</section>` +
    `<nav class="print-toc"><h2>目录</h2><ol>${toc}</ol></nav>` +
    body
  );
}

export function printFileName(notes, title) {
  const prefix = safeFileName(title || "上岸手记-笔记导出");
  return `${prefix}-${nowStamp()}`;
}

// ---------------------------------------------------------------------
// Word 兼容导出
// ---------------------------------------------------------------------

function wordCss() {
  return `
    @page Section1 { size: 21cm 29.7cm; margin: 2cm 1.8cm 2cm 1.8cm; }
    div.Section1 { page: Section1; }
    body { font-family: "Microsoft YaHei", "PingFang SC", "SimSun", sans-serif; font-size: 11pt; color: #262d28; line-height: 1.7; }
    h1.doc-title { font-family: "SimSun", "Songti SC", serif; font-size: 24pt; margin: 0 0 6pt 0; color: #1b2621; }
    p.doc-sub { margin: 0 0 18pt 0; color: #777b74; font-size: 10pt; }
    h2.doc-module { font-family: "SimSun", "Songti SC", serif; font-size: 16pt; color: #24473c; border-bottom: 1px solid #d8d0c0; padding-bottom: 4pt; margin: 22pt 0 10pt 0; }
    h3.doc-note-title { font-family: "SimSun", "Songti SC", serif; font-size: 14pt; margin: 16pt 0 4pt 0; color: #1b2621; }
    p.doc-meta { margin: 0 0 8pt 0; color: #7c827b; font-size: 9pt; }
    div.doc-note { margin-bottom: 16pt; }
    mso-break { page-break-before: always; }
    img { max-width: 100%; height: auto; }
    table { border-collapse: collapse; width: 100%; }
    td, th { border: 1px solid #cfc8b8; padding: 4pt 6pt; }
    th { background: #faf7f0; }
    ul, ol { padding-left: 18pt; }
    blockquote { margin: 6pt 0; padding: 2pt 0 2pt 10pt; border-left: 2pt solid #d4cbb9; color: #555f58; }
    span[style*="background-color"] { mso-shading: windowtext; }
  `;
}

export function buildWordHtml(notes, { title = "上岸手记 · 笔记导出", scopeLabel = "" } = {}) {
  const list = Array.isArray(notes) ? notes.filter(Boolean) : [];
  const groups = grouped(list);
  const now = Date.now();
  // Word HTML 中带一层简单的命名空间头，打开后可继续编辑。
  const header = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${wordCss()}</style></head><body><div class="Section1">`;
  const cover = `<h1 class="doc-title">${escapeHtml(title)}</h1>` +
    `<p class="doc-sub">行测六大板块 · 申论积累${scopeLabel ? " · " + escapeHtml(scopeLabel) : ""} · 共 ${list.length} 条笔记 · 导出于 ${escapeHtml(formatDateTime(now))}</p>`;

  if (!list.length) {
    return header + cover + `<p>没有可导出的笔记。</p></div></body></html>`;
  }

  const body = groups
    .map((g) => {
      const items = sortForExport(g.notes)
        .map((note) => {
          const type = TYPE_MAP[note.type] || TYPE_MAP.point;
          const meta = [
            type.name,
            note.subcategory || "",
            note.tags && note.tags.length ? note.tags.join(" · ") : "",
            `创建 ${formatDate(note.createdAt)}`,
            `更新 ${formatDate(note.updatedAt)}`,
          ].filter(Boolean);
          return (
            `<div class="doc-note"><h3 class="doc-note-title">${escapeHtml(noteTitle(note))}</h3>` +
            `<p class="doc-meta">${escapeHtml(meta.join(" · "))}</p>` +
            `<div>${sanitizeHtml(note.content || "") || "<p>（暂无正文）</p>"}</div></div>`
          );
        })
        .join("");
      return `<h2 class="doc-module">${escapeHtml(g.module.name)}（${g.notes.length} 条）</h2>${items}`;
    })
    .join("");

  return header + cover + body + `</div></body></html>`;
}

export function exportWordFile(notes, options = {}) {
  const html = buildWordHtml(notes, options);
  const filename = `${safeFileName(options.title || "上岸手记-笔记导出")}-${nowStamp()}.doc`;
  downloadBlob(filename, new Blob(["\ufeff", html], { type: "application/msword;charset=utf-8" }));
  return filename;
}

// ---------------------------------------------------------------------
// JSON 备份
// ---------------------------------------------------------------------

export function exportJsonFile(notes, { title = "" } = {}) {
  const list = Array.isArray(notes) ? notes : [];
  const payload = {
    app: "上岸手记",
    format: "shangan-notes-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    title: title || undefined,
    count: list.length,
    notes: list.map((note) => ({
      id: note.id,
      module: note.module,
      type: note.type,
      subcategory: note.subcategory || "",
      title: note.title || "",
      content: note.content || "",
      tags: note.tags || [],
      pinned: Boolean(note.pinned),
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      srs: note.srs || { enabled: false },
      sample: Boolean(note.sample),
      conflictOf: note.conflictOf || undefined,
    })),
  };
  const filename = `${safeFileName(title || "上岸手记-笔记备份")}-${nowStamp()}.json`;
  downloadBlob(
    filename,
    new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" })
  );
  return filename;
}

// 把导出内容预先准备好，供调用方放入 #printDocument。
export function preparePrintDocument(container, notes, options) {
  if (!container) return;
  container.innerHTML = buildPrintDocument(notes, options);
}
