// 本地数据层：IndexedDB 保存笔记与元数据。所有笔记先写本机，随后由同步引擎推送到电脑。

import { uid, dayStart } from "./util.js";

export const DB_NAME = "shangan_notes";
export const DB_VERSION = 1;

export const MODULES = [
  { id: "politics", name: "政治理论", short: "政治", color: "#b94a48", bg: "#fbeceb", icon: "flag" },
  { id: "common", name: "常识判断", short: "常识", color: "#946a21", bg: "#f9f0df", icon: "globe" },
  { id: "verbal", name: "言语理解与表达", short: "言语", color: "#2a66b8", bg: "#e7f0fb", icon: "book" },
  { id: "math", name: "数量关系", short: "数量", color: "#7150c9", bg: "#eee9fb", icon: "calculator" },
  { id: "logic", name: "判断推理", short: "判断", color: "#0c8567", bg: "#e2f4ed", icon: "shapes" },
  { id: "data", name: "资料分析", short: "资料", color: "#bc610e", bg: "#fbefdf", icon: "chart" },
  { id: "shenlun", name: "申论积累", short: "申论", color: "#ae3b78", bg: "#f9e8f2", icon: "pen" },
];
export const MODULE_MAP = Object.fromEntries(MODULES.map((m) => [m.id, m]));

export const NOTE_TYPES = [
  { id: "wrong", name: "错题", color: "#c04848" },
  { id: "point", name: "考点", color: "#2a66b8" },
  { id: "method", name: "方法", color: "#0c8567" },
  { id: "acc", name: "积累", color: "#946a21" },
  { id: "other", name: "其他", color: "#7b8380" },
];
export const TYPE_MAP = Object.fromEntries(NOTE_TYPES.map((t) => [t.id, t]));

export const HIGHLIGHT_COLORS = [
  { color: "#ffe066", name: "明黄" },
  { color: "#ffc9c9", name: "珊瑚" },
  { color: "#b7e4c7", name: "薄荷" },
  { color: "#b9dcff", name: "天蓝" },
  { color: "#d8c4ff", name: "丁香" },
  { color: "#ffd8a8", name: "杏橙" },
];

export const TEMPLATES = [
  {
    id: "wrong",
    name: "错题复盘",
    desc: "题干要点、错因、正确思路、同类题提醒",
    html:
      "<h2>错题复盘</h2>" +
      "<p><strong>题型：</strong></p>" +
      "<p><strong>题干/图形关键点：</strong></p>" +
      "<p><strong>我当时的思路：</strong></p>" +
      "<p><strong>正确思路与关键一步：</strong></p>" +
      "<p><strong>错因：</strong>审题 / 公式 / 计算 / 时间分配 / 知识点盲区</p>" +
      "<p><span style=\"background-color: #ffe066;\"><strong>下次遇到同类题先想：</strong></span></p>" +
      "<p><br></p>",
  },
  {
    id: "point",
    name: "考点整理",
    desc: "考点、核心规则、例子、易错提醒",
    html:
      "<h2>考点</h2>" +
      "<p><strong>核心规则：</strong></p>" +
      "<p><span style=\"background-color: #b9dcff;\"><strong>识别信号：</strong></span></p>" +
      "<p><strong>例子：</strong></p>" +
      "<p><strong>易错提醒：</strong></p>" +
      "<p><br></p>",
  },
  {
    id: "method",
    name: "方法步骤",
    desc: "适用题型、步骤、示例",
    html:
      "<h2>方法名称</h2>" +
      "<p><strong>适用题型：</strong></p>" +
      "<ol><li></li><li></li><li></li></ol>" +
      "<p><strong>示例：</strong></p>" +
      "<p><span style=\"background-color: #b7e4c7;\"><strong>使用条件：</strong></span></p>" +
      "<p><br></p>",
  },
  {
    id: "verbal",
    name: "词语积累",
    desc: "词语、释义、语境搭配、例句、易混辨析",
    html:
      "<h2>词语</h2>" +
      "<p><strong>释义：</strong></p>" +
      "<p><strong>语境搭配：</strong></p>" +
      "<p><strong>例句：</strong></p>" +
      "<p><strong>易混辨析：</strong></p>" +
      "<p><span style=\"background-color: #ffe066;\"><strong>我的记忆点：</strong></span></p>" +
      "<p><br></p>",
  },
  {
    id: "figure",
    name: "图推规律",
    desc: "图形特征、规律、识别信号",
    html:
      "<h2>图形推理规律</h2>" +
      "<p><strong>图形特征：</strong></p>" +
      "<p><strong>规律：</strong></p>" +
      "<p><strong>识别信号：</strong></p>" +
      "<p><span style=\"background-color: #d8c4ff;\"><strong>下次先看：</strong></span></p>" +
      "<p><strong>易错点：</strong></p>" +
      "<p><br></p>",
  },
  {
    id: "shenlun",
    name: "申论积累",
    desc: "主题、规范表述、金句、适用场景、案例",
    html:
      "<h2>主题</h2>" +
      "<p><strong>规范表述：</strong></p>" +
      "<p><strong>金句：</strong></p>" +
      "<p><span style=\"background-color: #ffd8a8;\"><strong>适用场景：</strong></span></p>" +
      "<p><strong>案例/数据：</strong></p>" +
      "<p><strong>我的仿写：</strong></p>" +
      "<p><br></p>",
  },
];

// ------------------------- IndexedDB -------------------------
let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("当前浏览器不支持 IndexedDB，请用 Safari / Chrome 打开"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("notes")) db.createObjectStore("notes", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("本地数据库打开失败"));
    request.onblocked = () => reject(new Error("本地数据库被其他页面占用，请关闭其他标签页后重试"));
  });
  return dbPromise;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("数据库操作失败"));
  });
}

export async function getNotesRaw() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readonly");
    const req = tx.objectStore("notes").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error || new Error("读取笔记失败"));
  });
}

export async function getNotes() {
  const rows = await getNotesRaw();
  return rows.map(normalizeNote);
}

export async function getNote(id) {
  if (!id) return null;
  const db = await openDB();
  const row = await new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readonly");
    const req = tx.objectStore("notes").get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error("读取笔记失败"));
  });
  return row ? normalizeNote(row) : null;
}

export async function putNote(note) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readwrite");
    tx.objectStore("notes").put(note);
    tx.oncomplete = () => resolve(note);
    tx.onerror = () => reject(tx.error || new Error("保存笔记失败"));
    tx.onabort = () => reject(tx.error || new Error("保存笔记失败"));
  });
}

export async function bulkPutNotes(notes) {
  if (!notes || !notes.length) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readwrite");
    const store = tx.objectStore("notes");
    for (const note of notes) store.put(note);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("批量保存失败"));
    tx.onabort = () => reject(tx.error || new Error("批量保存失败"));
  });
}

export async function deleteNoteRow(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readwrite");
    tx.objectStore("notes").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("删除失败"));
  });
}

export async function bulkDeleteNotes(ids) {
  if (!ids || !ids.length) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("notes", "readwrite");
    const store = tx.objectStore("notes");
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("批量删除失败"));
  });
}

export async function getMeta(key, fallback = null) {
  const db = await openDB();
  const row = await new Promise((resolve, reject) => {
    const tx = db.transaction("meta", "readonly");
    const req = tx.objectStore("meta").get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error("读取设置失败"));
  });
  return row && "value" in row ? row.value : fallback;
}

export async function setMeta(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("保存设置失败"));
  });
}

// ------------------------- 笔记模型 -------------------------
export function normalizeNote(raw = {}) {
  const moduleId = MODULE_MAP[raw.module] ? raw.module : "common";
  const typeId = TYPE_MAP[raw.type] ? raw.type : "point";
  const srsRaw = raw.srs && typeof raw.srs === "object" ? raw.srs : {};
  const now = Date.now();
  let tags = [];
  if (Array.isArray(raw.tags)) tags = raw.tags;
  else if (typeof raw.tags === "string") tags = raw.tags.split(/[,，]/);
  tags = Array.from(new Set(tags.map((t) => String(t || "").trim()).filter(Boolean))).slice(0, 30);
  const note = {
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    module: moduleId,
    type: typeId,
    subcategory: String(raw.subcategory || ""),
    title: String(raw.title || "").slice(0, 500),
    content: String(raw.content || ""),
    tags,
    pinned: Boolean(raw.pinned),
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || now,
    srs: {
      enabled: Boolean(srsRaw.enabled),
      ease: Math.min(3.2, Math.max(1.3, Number(srsRaw.ease) || 2.5)),
      interval: Math.max(0, Number(srsRaw.interval) || 0),
      due: srsRaw.due ? Number(srsRaw.due) : null,
      reps: Math.max(0, Number(srsRaw.reps) || 0),
      lapses: Math.max(0, Number(srsRaw.lapses) || 0),
    },
    sample: Boolean(raw.sample),
    deleted: Boolean(raw.deleted),
    rev: Math.max(0, Number(raw.rev) || 0),
    baseRevision: Math.max(0, Number(raw.baseRevision) || 0),
    dirty: raw.dirty === undefined ? true : Boolean(raw.dirty),
  };
  if (raw.conflictOf) note.conflictOf = String(raw.conflictOf).slice(0, 160);
  return note;
}

export function createNote(overrides = {}) {
  const now = Date.now();
  const module = overrides.module || "verbal";
  return normalizeNote({
    id: uid(),
    module,
    type: overrides.type || (module === "shenlun" || module === "verbal" ? "acc" : "point"),
    subcategory: "",
    title: "",
    content: "",
    tags: [],
    pinned: false,
    createdAt: now,
    updatedAt: now,
    srs: { enabled: false, ease: 2.5, interval: 0, due: null, reps: 0, lapses: 0 },
    sample: false,
    deleted: false,
    rev: 0,
    baseRevision: 0,
    dirty: true,
    ...overrides,
  });
}

export function plainTitle(note) {
  if (note.title && note.title.trim()) return note.title.trim();
  const text = String(note.content || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 26) : "无标题笔记";
}

export function isDue(note, now = Date.now()) {
  return Boolean(note.srs && note.srs.enabled && note.srs.due && note.srs.due <= now);
}

const nowSeed = Date.now();
const SEED_SAMPLES = [
  {
    id: "sample-verbal-1",
    module: "verbal",
    type: "acc",
    subcategory: "逻辑填空",
    title: "示例 · 相得益彰",
    tags: ["言语", "成语"],
    createdAt: nowSeed - 5 * 3600 * 1000,
    updatedAt: nowSeed - 54 * 60 * 1000,
    content:
      "<h2>相得益彰</h2>" +
      "<p><strong>释义：</strong>两个人或两件事物互相配合，双方的能力和作用更能显示出来。</p>" +
      "<p><strong>语境搭配：</strong>多用于彼此配合、共同提升的语境，如“文化与科技相得益彰”。</p>" +
      "<p><span style=\"background-color: #ffe066;\"><strong>重点：</strong>“相得”是互相配合，“益彰”是更加显著；强调二者结合后的效果更好。</span></p>" +
      "<p><strong>易混辨析：</strong></p>" +
      "<ul><li>相辅相成：互相补充、互相配合，更强调缺一不可。</li><li>相映成趣：互相衬托、显得有趣味，多用于景物。</li></ul>" +
      "<p><strong>例句：</strong>传统技艺与现代设计相得益彰，让非遗走进年轻人的生活。</p>",
  },
  {
    id: "sample-logic-1",
    module: "logic",
    type: "point",
    subcategory: "图形推理",
    title: "示例 · 图形推理的对称性",
    tags: ["判断", "图推"],
    createdAt: nowSeed - 9 * 3600 * 1000,
    updatedAt: nowSeed - 2 * 3600 * 1000,
    content:
      "<h2>对称性</h2>" +
      "<p><strong>识别信号：</strong>图形整体规整、出现等腰元素、箭头/等腰三角形、明显的中轴线。</p>" +
      "<p><strong>常见考法：</strong></p>" +
      "<ul><li>轴对称：数对称轴方向、数量，看对称轴与图形线条是否重合。</li><li>中心对称：图形旋转 180° 后与自身重合。</li><li>轴+中心对称：既轴对称又中心对称。</li></ul>" +
      "<p><span style=\"background-color: #b9dcff;\"><strong>优先动作：</strong>先看整体是否对称，再画对称轴；多个图形时看对称轴的方向是否依次旋转。</span></p>" +
      "<p><strong>易错点：</strong>图形内部小元素的位置也会影响对称；别只看外轮廓。</p>",
  },
  {
    id: "sample-data-1",
    module: "data",
    type: "method",
    subcategory: "增长量",
    title: "示例 · 基期量与增长量",
    tags: ["资料", "公式"],
    createdAt: nowSeed - 28 * 3600 * 1000,
    updatedAt: nowSeed - 20 * 3600 * 1000,
    content:
      "<h2>基期量</h2>" +
      "<p><strong>公式：</strong>基期量 = 现期量 ÷ (1 + 增长率)</p>" +
      "<p><strong>增长量：</strong>增长量 = 现期量 − 基期量 = 现期量 × 增长率 ÷ (1 + 增长率)</p>" +
      "<p><span style=\"background-color: #b7e4c7;\"><strong>速算提醒：</strong>增长率接近常见分数时，优先用“现期量 ÷ (1+r)”的分数近似，先看选项差距再决定精算程度。</span></p>" +
      "<p><strong>易错点：</strong>“增长最快/最慢”看增长率；“增长最多/最少”看增长量，别混。</p>",
  },
  {
    id: "sample-shenlun-1",
    module: "shenlun",
    type: "acc",
    subcategory: "基层治理",
    title: "示例 · 基层治理规范表述",
    tags: ["申论", "治理"],
    createdAt: nowSeed - 52 * 3600 * 1000,
    updatedAt: nowSeed - 2 * 24 * 3600 * 1000,
    content:
      "<h2>基层治理</h2>" +
      "<p><strong>规范表述：</strong>把更多资源、服务、管理下沉到基层，健全共建共治共享的社会治理制度。</p>" +
      "<p><span style=\"background-color: #ffd8a8;\"><strong>金句：</strong>基层强则国家强，基层安则天下安。</span></p>" +
      "<p><strong>适用场景：</strong>社区治理、网格化服务、矛盾纠纷调解、基层减负、志愿服务。</p>" +
      "<p><strong>案例角度：</strong>“小院议事厅”把议事协商搬到居民身边，让群众从“旁观者”变成“参与者”。</p>",
  },
];

export async function seedIfNeeded() {
  const seeded = await getMeta("seeded", false);
  const existing = await getNotesRaw();
  if (seeded || existing.length > 0) {
    if (!seeded) await setMeta("seeded", true);
    return false;
  }
  const samples = SEED_SAMPLES.map((sample) =>
    normalizeNote({ ...sample, sample: true, dirty: true, rev: 0, baseRevision: 0 })
  );
  await bulkPutNotes(samples);
  await setMeta("seeded", true);
  return true;
}

export async function markAllNotesDirty() {
  const notes = await getNotes();
  if (!notes.length) return;
  await bulkPutNotes(
    notes.map((note) => ({
      ...note,
      rev: 0,
      baseRevision: 0,
      dirty: true,
    }))
  );
}

export function startOfToday() {
  return dayStart(Date.now());
}
