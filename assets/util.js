// 通用工具：安全清洗、日期、图片压缩、下载。全部浏览器原生实现，无外部依赖。

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function uid(prefix = "n") {
  let random = "";
  try {
    if (globalThis.crypto && crypto.getRandomValues) {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      random = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (_error) {
    random = "";
  }
  if (!random) random = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function debounce(fn, wait = 200) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.flush = (...args) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      return fn(...args);
    }
    return undefined;
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export function stripHtml(html) {
  if (!html) return "";
  try {
    const doc = new DOMParser().parseFromString(String(html), "text/html");
    // 让段落、标题、列表项、换行在纯文本里有分隔
    doc.body.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
    doc.body.querySelectorAll("p,h1,h2,h3,h4,h5,li,blockquote,tr,div").forEach((el) => {
      el.append("\n");
    });
    return normalizeWhitespace(doc.body.textContent || "");
  } catch (_error) {
    return normalizeWhitespace(String(html).replace(/<[^>]+>/g, " "));
  }
}

export function stripHtmlMultiline(html) {
  if (!html) return "";
  try {
    const doc = new DOMParser().parseFromString(String(html), "text/html");
    doc.body.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
    doc.body.querySelectorAll("p,h1,h2,h3,h4,h5,li,blockquote,tr,div").forEach((el) => {
      el.append("\n");
    });
    return (doc.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  } catch (_error) {
    return String(html).replace(/<[^>]+>/g, " ").trim();
  }
}

// ------------------------- HTML 安全清洗 -------------------------
const ALLOWED_TAGS = new Set([
  "P", "DIV", "BR", "SPAN", "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "DEL",
  "H1", "H2", "H3", "H4", "H5", "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "PRE",
  "HR", "IMG", "MARK", "SUP", "SUB", "TABLE", "THEAD", "TBODY", "TFOOT", "TR",
  "TD", "TH", "A",
]);
const DROP_TAGS = new Set([
  "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "FORM", "INPUT", "BUTTON",
  "TEXTAREA", "SELECT", "LINK", "META", "BASE", "TEMPLATE", "SVG", "MATH",
]);
const ALLOWED_STYLE = new Set([
  "background-color", "color", "font-weight", "font-style", "text-decoration",
  "text-align",
]);
const SAFE_STYLE_VALUE = /^[\w#(),.%\s-]+$/;

function isSafeCssValue(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 80) return false;
  const lower = text.toLowerCase();
  if (lower.includes("url(") || lower.includes("expression") || lower.includes("javascript")) return false;
  return SAFE_STYLE_VALUE.test(text);
}

function cleanStyle(styleText) {
  const kept = [];
  for (const part of String(styleText || "").split(";")) {
    const index = part.indexOf(":");
    if (index < 0) continue;
    const prop = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (!ALLOWED_STYLE.has(prop)) continue;
    if (prop === "background-color" || prop === "color") {
      if (value && /^[#(),.%\w\s-]+$/.test(value) && !/url\(|expression|javascript/i.test(value)) {
        kept.push(`${prop}: ${value}`);
      }
      continue;
    }
    if (prop === "font-weight") {
      if (/^(normal|bold|bolder|lighter|[1-9]00)$/i.test(value)) kept.push(`${prop}: ${value}`);
      continue;
    }
    if (prop === "font-style") {
      if (/^(normal|italic|oblique)$/i.test(value)) kept.push(`${prop}: ${value}`);
      continue;
    }
    if (prop === "text-decoration") {
      if (/^[a-z\s-]+$/i.test(value)) kept.push(`${prop}: ${value}`);
      continue;
    }
    if (prop === "text-align") {
      if (/^(left|right|center|justify|start|end)$/i.test(value)) kept.push(`${prop}: ${value}`);
    }
  }
  return kept.join("; ");
}

function cleanUrl(value, image = false) {
  const url = String(value || "").trim();
  if (!url) return "";
  if (image) {
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(url)) return url;
    if (/^https?:\/\//i.test(url)) return url;
    return "";
  }
  if (/^(https?:|mailto:|tel:)/i.test(url)) return url;
  return "";
}

/** 清洗任意 HTML，用于粘贴、导入、同步应用和打印。保留加粗/颜色/高亮/图片/标题/列表。 */
export function sanitizeHtml(html) {
  const raw = String(html ?? "");
  if (!raw) return "";
  let doc;
  try {
    doc = new DOMParser().parseFromString(`<body>${raw}</body>`, "text/html");
  } catch (_error) {
    return escapeHtml(raw);
  }
  const elements = Array.from(doc.body.querySelectorAll("*"));
  for (const el of elements.reverse()) {
    const tag = el.tagName;
    if (DROP_TAGS.has(tag)) {
      el.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      // 未知标签去壳保留文字
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      el.remove();
      continue;
    }

    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (name === "style") continue;
      if (tag === "A" && (name === "href" || name === "title")) continue;
      if (tag === "IMG" && (name === "src" || name === "alt" || name === "width" || name === "height")) continue;
      if ((tag === "TD" || tag === "TH") && (name === "colspan" || name === "rowspan")) continue;
      el.removeAttribute(attr.name);
    }

    if (el.hasAttribute("style")) {
      const cleaned = cleanStyle(el.getAttribute("style"));
      if (cleaned) el.setAttribute("style", cleaned);
      else el.removeAttribute("style");
    }

    if (tag === "A") {
      const href = cleanUrl(el.getAttribute("href"));
      if (href) {
        el.setAttribute("href", href);
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else {
        el.removeAttribute("href");
      }
      if (el.hasAttribute("title")) el.setAttribute("title", el.getAttribute("title").slice(0, 200));
    }

    if (tag === "IMG") {
      const src = cleanUrl(el.getAttribute("src"), true);
      if (!src) {
        el.remove();
        continue;
      }
      el.setAttribute("src", src);
      el.setAttribute("alt", (el.getAttribute("alt") || "图片").slice(0, 120));
      for (const dim of ["width", "height"]) {
        const val = el.getAttribute(dim);
        if (val && /^\d{1,4}$/.test(val)) el.setAttribute(dim, val);
        else el.removeAttribute(dim);
      }
    }
  }
  // 移除空属性残留
  doc.body.querySelectorAll("[style='']").forEach((el) => el.removeAttribute("style"));
  return doc.body.innerHTML;
}

export function sanitizeImageUrl(url) {
  return cleanUrl(url, true);
}

// ------------------------- 日期 -------------------------
export function dayStart(timestamp = Date.now()) {
  const d = new Date(timestamp);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function dayEnd(timestamp = Date.now()) {
  const d = new Date(timestamp);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function addDays(timestamp, days) {
  const d = new Date(timestamp);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

export function formatTime(timestamp) {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatDate(timestamp) {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatShortDate(timestamp) {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatDateTime(timestamp) {
  if (!timestamp) return "";
  return `${formatShortDate(timestamp)} ${formatTime(timestamp)}`;
}

export function relativeDate(timestamp) {
  if (!timestamp) return "";
  const now = new Date();
  const target = new Date(timestamp);
  const today = dayStart(now.getTime());
  const targetDay = dayStart(target.getTime());
  const diff = Math.round((today - targetDay) / 86400000);
  if (diff === 0) return `今天 ${formatTime(timestamp)}`;
  if (diff === 1) return `昨天 ${formatTime(timestamp)}`;
  if (diff > 1 && diff < 7) return `${diff} 天前`;
  if (target.getFullYear() === now.getFullYear()) return formatDateTime(timestamp);
  return formatDate(timestamp);
}

export function reviewDueText(srs) {
  if (!srs || !srs.enabled) return "";
  const due = srs.due || Date.now();
  const today = dayStart();
  const dueDay = dayStart(due);
  if (dueDay <= today) return "今天复习";
  if (dueDay === dayStart(addDays(Date.now(), 1))) return "明天复习";
  const days = Math.round((dueDay - today) / 86400000);
  return `${days} 天后复习`;
}

// ------------------------- 图片压缩 -------------------------
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

export async function compressImageFile(file, { maxSide = 1900, quality = 0.87 } = {}) {
  if (!file || !file.type || !file.type.startsWith("image/")) {
    throw new Error("请选择图片文件");
  }
  if (file.size > 30 * 1024 * 1024) throw new Error("单张图片不能超过 30MB");
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error("图片尺寸不正确");
    const ratio = Math.min(1, maxSide / Math.max(width, height));
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// ------------------------- 下载 -------------------------
export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

export function downloadText(filename, text, mime = "text/plain;charset=utf-8") {
  downloadBlob(filename, new Blob([text], { type: mime }));
}

export function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function cloneNote(note) {
  return JSON.parse(JSON.stringify(note));
}

export function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (_error) {
    return fallback;
  }
}

export function isIosStandalone() {
  return (
    window.navigator.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}
