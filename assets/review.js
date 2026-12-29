// 复习模式：只读取到期笔记，按「忘了 / 模糊 / 记得 / 简单」安排下一次日期。

import {
  MODULES,
  MODULE_MAP,
  NOTE_TYPES,
  TYPE_MAP,
  normalizeNote,
  putNote,
  isDue,
  plainTitle,
} from "./db.js";
import { addDays, dayStart, escapeHtml, sanitizeHtml, reviewDueText } from "./util.js";
import { icon } from "./icons.js";

function nextSrs(current, rating) {
  const base = current && typeof current === "object" ? current : {};
  const today = dayStart();
  const ease = Math.min(3.2, Math.max(1.3, Number(base.ease) || 2.5));
  const interval = Math.max(0, Number(base.interval) || 0);
  const next = {
    enabled: true,
    ease,
    interval,
    due: base.due || null,
    reps: Math.max(0, Number(base.reps) || 0) + 1,
    lapses: Math.max(0, Number(base.lapses) || 0),
  };

  if (rating === "again") {
    next.ease = Math.max(1.3, ease - 0.2);
    next.interval = 1;
    next.lapses += 1;
  } else if (rating === "hard") {
    next.ease = Math.max(1.3, ease - 0.15);
    next.interval = interval > 0 ? Math.max(1, Math.round(interval * 1.2)) : 1;
  } else if (rating === "good") {
    next.interval = interval > 0 ? Math.max(1, Math.round(interval * ease)) : 3;
  } else {
    next.ease = Math.min(3.2, ease + 0.15);
    next.interval = interval > 0 ? Math.max(1, Math.round(interval * ease * 1.3)) : 7;
  }

  next.due = addDays(today, next.interval);
  return next;
}

export function createReview(ctx) {
  let handle = null;
  let queue = [];
  let position = 0;
  let ratedCount = 0;
  let skippedCount = 0;
  let busy = false;

  const findNote = (id) => ctx.state.notes.find((note) => note.id === id) || null;

  function collectDue() {
    return ctx.state.notes
      .filter((note) => !note.deleted && isDue(note))
      .slice()
      .sort((a, b) => (a.srs.due || 0) - (b.srs.due || 0));
  }

  function pillsFor(note) {
    const module = MODULE_MAP[note.module] || MODULES[0];
    const type = TYPE_MAP[note.type] || NOTE_TYPES[0];
    const pills = [
      `<span class="pill pill-module">${escapeHtml(module.name)}</span>`,
      `<span class="pill pill-type">${escapeHtml(type.name)}</span>`,
    ];
    if (note.subcategory) {
      pills.push(`<span class="pill">${escapeHtml(note.subcategory)}</span>`);
    }
    const dueText = reviewDueText(note.srs);
    if (dueText) pills.push(`<span class="pill">${escapeHtml(dueText)}</span>`);
    for (const tag of (note.tags || []).slice(0, 4)) {
      pills.push(`<span class="pill">#${escapeHtml(tag)}</span>`);
    }
    return pills.join("");
  }

  function updateSubtitle() {
    if (!handle) return;
    if (!queue.length) {
      handle.setSubtitle("现在没有到期笔记");
    } else if (position >= queue.length) {
      const remaining = collectDue().length;
      handle.setSubtitle(remaining ? `还有 ${remaining} 条到期` : "本轮结束");
    } else {
      handle.setSubtitle(`今日到期 · 共 ${queue.length} 条`);
    }
  }

  function renderEmpty() {
    if (!handle || handle._closed) return;
    queue = [];
    position = 0;
    updateSubtitle();
    handle.setBody(
      `<div class="review-summary">` +
      `<div class="review-summary-mark">${icon("check", 28)}</div>` +
      `<h3>今天没有到期笔记</h3>` +
      `<p>可以到全部笔记里随意翻看，或者给想复习的笔记设置一个复习日期。</p>` +
      `<div class="review-actions"><button class="btn primary" type="button" data-review="close">回到笔记</button></div>` +
      `</div>`
    );
  }

  function renderSummary() {
    if (!handle || handle._closed) return;
    const remaining = collectDue().length;
    updateSubtitle();
    const heading = remaining ? "这一轮看完了" : "今天到期的都复习完了";
    let copy = "明天会有新的到期笔记。";
    if (remaining) {
      copy = `本轮已复习 ${ratedCount} 条${skippedCount ? `，跳过 ${skippedCount} 条` : ""}，还有 ${remaining} 条到期。`;
    } else if (ratedCount) {
      copy = `本轮已复习 ${ratedCount} 条。明天会有新的到期笔记。`;
    }
    handle.setBody(
      `<div class="review-summary">` +
      `<div class="review-summary-mark">${icon("check", 28)}</div>` +
      `<h3>${heading}</h3><p>${copy}</p>` +
      `<div class="review-actions">` +
      (remaining ? '<button class="btn primary" type="button" data-review="again-round">再复习一轮</button>' : "") +
      `<button class="btn ghost" type="button" data-review="close">关闭</button>` +
      `</div></div>`
    );
  }

  function renderCurrent(noteId) {
    if (!handle || handle._closed) return;
    const note = findNote(noteId);
    if (!note) {
      position += 1;
      render();
      return;
    }
    updateSubtitle();
    const percent = queue.length ? Math.round(((position + 1) / queue.length) * 100) : 0;
    const safe = sanitizeHtml(note.content || "");
    const content = safe.trim()
      ? safe
      : '<p class="form-hint">这条笔记还没有正文。</p>';
    const previews = ["again", "hard", "good", "easy"];
    const classes = {
      again: "danger-ghost",
      hard: "ghost",
      good: "soft",
      easy: "primary",
    };
    const labels = { again: "忘了", hard: "模糊", good: "记得", easy: "简单" };
    const buttons = previews
      .map((rating) => {
        const preview = nextSrs(note.srs, rating);
        return (
          `<button class="btn ${classes[rating]}" type="button" data-rate="${rating}">` +
          `<span>${labels[rating]}</span><small>${escapeHtml(reviewDueText(preview))}</small></button>`
        );
      })
      .join("");

    handle.setBody(
      `<div class="review-progress">` +
      `<div class="review-progress-bar"><span style="width:${percent}%"></span></div>` +
      `<span>${position + 1} / ${queue.length}</span></div>` +
      `<div class="review-pills">${pillsFor(note)}</div>` +
      `<h3 class="review-title">${escapeHtml(plainTitle(note))}</h3>` +
      `<div class="review-content">${content}</div>` +
      `<div class="review-actions">${buttons}</div>` +
      `<div class="review-nav">` +
      `<button class="text-btn" type="button" data-review="skip">稍后再看</button>` +
      `<button class="text-btn" type="button" data-review="close">结束复习</button>` +
      `</div>`
    );
  }

  function render() {
    if (!handle || handle._closed) return;
    if (!queue.length) {
      renderEmpty();
      return;
    }
    while (position < queue.length && !findNote(queue[position])) position += 1;
    if (position >= queue.length) renderSummary();
    else renderCurrent(queue[position]);
  }

  function startRound() {
    queue = collectDue().map((note) => note.id);
    position = 0;
    ratedCount = 0;
    skippedCount = 0;
    busy = false;
    if (!queue.length) renderEmpty();
    else render();
  }

  async function rate(rating) {
    if (busy || !handle) return;
    const session = handle;
    const note = queue[position] ? findNote(queue[position]) : null;
    if (!note) {
      render();
      return;
    }
    busy = true;
    try {
      const next = nextSrs(note.srs, rating);
      const updated = normalizeNote({
        ...note,
        srs: next,
        updatedAt: Date.now(),
        dirty: true,
      });
      await putNote(updated);
      ctx.scheduleSync(400);
      ratedCount += 1;
      position += 1;
      try {
        await ctx.reloadNotes();
      } catch (error) {
        console.error(error);
      }
      if (handle !== session || session._closed) return;
      render();
    } catch (error) {
      console.error(error);
      ctx.toast(`保存复习记录失败：${(error && error.message) || "请重试"}`, "error");
    } finally {
      busy = false;
    }
  }

  function skip() {
    if (busy || !handle) return;
    skippedCount += 1;
    position += 1;
    render();
  }

  function open() {
    if (handle) handle.close();
    let modal;
    modal = ctx.openModal({
      title: "复习",
      subtitle: "",
      size: "wide",
      body: "",
      onClose: () => {
        if (handle === modal) handle = null;
      },
    });
    handle = modal;
    handle.bodyEl.addEventListener("click", (event) => {
      const rateButton = event.target.closest("[data-rate]");
      if (rateButton) {
        rate(rateButton.dataset.rate);
        return;
      }
      const reviewButton = event.target.closest("[data-review]");
      if (!reviewButton) return;
      const action = reviewButton.dataset.review;
      if (action === "skip") skip();
      else if (action === "again-round") startRound();
      else if (action === "close") handle && handle.close();
    });
    startRound();
  }

  return { open };
}
