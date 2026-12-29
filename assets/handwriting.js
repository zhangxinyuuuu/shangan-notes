// 手写 / 画图面板：矢量笔画保存在内存里，撤销不需要整张大图快照。
// 导出时铺白底转成 PNG dataURL，再交给编辑器插到笔记末尾。

const COLORS = ["#1f2a26", "#b94a48", "#2a66b8", "#0c8567", "#bc610e", "#ae3b78", "#6b6f6b"];
const SIZES = [3, 6, 10];
const WHITE = "#ffffff";

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

export function createHandwriting(ctx) {
  const { els, toast, confirmDialog, lockBody, unlockBody, pushEscape } = ctx;
  let isOpen = false;
  let canvas = null;
  let context = null;
  let cssWidth = 0;
  let cssHeight = 0;
  let dpr = 1;
  let strokes = [];
  let undoStack = [];
  let tool = "pen";
  let color = COLORS[0];
  let size = SIZES[1];
  let activeStroke = null;
  let activePointer = null;
  let insertCallback = null;
  let removeEscape = null;
  let resizeTimer = null;

  function cloneStrokes(list = strokes) {
    return list.map((stroke) => ({
      color: stroke.color,
      width: stroke.width,
      points: stroke.points.map((point) => [point[0], point[1]]),
    }));
  }

  function drawStroke(target, stroke) {
    const lineWidth = Math.max(1, stroke.width * cssWidth);
    target.lineCap = "round";
    target.lineJoin = "round";
    target.strokeStyle = stroke.color;
    target.fillStyle = stroke.color;
    target.lineWidth = lineWidth;

    if (stroke.points.length === 1) {
      const [x, y] = stroke.points[0];
      target.beginPath();
      target.arc(x * cssWidth, y * cssHeight, lineWidth / 2, 0, Math.PI * 2);
      target.fill();
      return;
    }

    target.beginPath();
    stroke.points.forEach(([x, y], index) => {
      const px = x * cssWidth;
      const py = y * cssHeight;
      if (index === 0) target.moveTo(px, py);
      else target.lineTo(px, py);
    });
    target.stroke();
  }

  function redraw() {
    if (!context) return;
    context.save();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = WHITE;
    context.fillRect(0, 0, cssWidth, cssHeight);
    strokes.forEach((stroke) => drawStroke(context, stroke));
    context.restore();
  }

  function fitCanvas() {
    if (!isOpen) return;
    canvas = els.hwCanvas;
    const rect = canvas.getBoundingClientRect();
    cssWidth = Math.max(1, Math.floor(rect.width));
    cssHeight = Math.max(1, Math.floor(rect.height));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    context = canvas.getContext("2d");
    redraw();
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return [
      clamp((event.clientX - rect.left) / Math.max(1, rect.width)),
      clamp((event.clientY - rect.top) / Math.max(1, rect.height)),
    ];
  }

  function buildPalettes() {
    els.hwColors.innerHTML = COLORS.map(
      (value) =>
        `<button class="hw-color" type="button" data-hw-color="${value}" style="background-color:${value}" aria-label="画笔颜色 ${value}" title="画笔颜色"></button>`
    ).join("");
    els.hwSizes.innerHTML = SIZES.map((value) => {
      const dot = Math.max(6, Math.round(value * 1.8));
      return `<button class="hw-size" type="button" data-hw-size="${value}" aria-label="笔画粗细 ${value}" title="笔画粗细"><i style="width:${dot}px;height:${dot}px"></i></button>`;
    }).join("");
  }

  function updateToolbar() {
    els.hwLayer.querySelectorAll("[data-hw-tool]").forEach((button) => {
      button.classList.toggle("active", button.dataset.hwTool === tool);
    });
    els.hwLayer.querySelectorAll("[data-hw-color]").forEach((button) => {
      button.classList.toggle("active", button.dataset.hwColor.toLowerCase() === color.toLowerCase());
    });
    els.hwLayer.querySelectorAll("[data-hw-size]").forEach((button) => {
      button.classList.toggle("active", Number(button.dataset.hwSize) === size);
    });
  }

  function selectTool(next) {
    tool = next === "eraser" ? "eraser" : "pen";
    updateToolbar();
  }

  function selectColor(next) {
    if (!COLORS.includes(next)) return;
    color = next;
    // 选了颜色通常就是要继续写，不让人再点一次“笔”。
    tool = "pen";
    updateToolbar();
  }

  function selectSize(next) {
    if (!SIZES.includes(next)) return;
    size = next;
    updateToolbar();
  }

  function startStroke(event) {
    if (!isOpen) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (activePointer !== null) return;
    event.preventDefault();
    if (!canvas) canvas = els.hwCanvas;
    if (cssWidth <= 1 || cssHeight <= 1) fitCanvas();
    activePointer = event.pointerId;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (_error) {
      /* 某些旧浏览器不支持捕获，指针移出画布也会正常结束 */
    }
    undoStack.push(cloneStrokes());
    if (undoStack.length > 40) undoStack.shift();
    activeStroke = {
      color: tool === "eraser" ? WHITE : color,
      width: (size * (tool === "eraser" ? 2.2 : 1)) / Math.max(1, cssWidth),
      points: [pointFromEvent(event)],
    };
    strokes.push(activeStroke);
    redraw();
  }

  function moveStroke(event) {
    if (!isOpen || activePointer !== event.pointerId || !activeStroke) return;
    event.preventDefault();
    const point = pointFromEvent(event);
    const previous = activeStroke.points[activeStroke.points.length - 1];
    if (!previous) return;
    const dx = (point[0] - previous[0]) * cssWidth;
    const dy = (point[1] - previous[1]) * cssHeight;
    if (dx * dx + dy * dy < 0.35) return;
    activeStroke.points.push(point);
    context.save();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = activeStroke.color;
    context.lineWidth = Math.max(1, activeStroke.width * cssWidth);
    context.beginPath();
    context.moveTo(previous[0] * cssWidth, previous[1] * cssHeight);
    context.lineTo(point[0] * cssWidth, point[1] * cssHeight);
    context.stroke();
    context.restore();
  }

  function endStroke(event) {
    if (!isOpen || activePointer !== event.pointerId) return;
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch (_error) {
      /* ignore */
    }
    activePointer = null;
    activeStroke = null;
    redraw();
  }

  function undo() {
    if (!isOpen || !undoStack.length) return;
    strokes = undoStack.pop();
    redraw();
  }

  function clear() {
    if (!isOpen || !strokes.length) return;
    undoStack.push(cloneStrokes());
    if (undoStack.length > 40) undoStack.shift();
    strokes = [];
    redraw();
  }

  function close({ silent = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    if (removeEscape) {
      removeEscape();
      removeEscape = null;
    }
    unlockBody("handwriting");
    els.hwLayer.hidden = true;
    els.hwLayer.setAttribute("aria-hidden", "true");
    activePointer = null;
    activeStroke = null;
    insertCallback = null;
    if (!silent) strokes = [];
  }

  async function requestClose() {
    if (!isOpen) return;
    if (strokes.length) {
      const okay = await confirmDialog({
        title: "放弃这张手写图？",
        message: "当前画板里的内容还没有插入笔记，关闭后会丢失。",
        confirmLabel: "放弃",
        cancelLabel: "继续画",
        danger: true,
      });
      if (!okay) return;
    }
    close({ silent: true });
  }

  function insertToNote() {
    if (!isOpen) return;
    if (!strokes.length) {
      toast("画板还是空的，先写一点内容吧", "error");
      return;
    }
    const dataUrl = canvas.toDataURL("image/png");
    const callback = insertCallback;
    close({ silent: true });
    if (callback) callback(dataUrl);
  }

  function open({ onInsert } = {}) {
    if (isOpen) return;
    isOpen = true;
    insertCallback = onInsert || null;
    canvas = els.hwCanvas;
    strokes = [];
    undoStack = [];
    activeStroke = null;
    activePointer = null;
    tool = "pen";
    color = COLORS[0];
    size = SIZES[1];
    buildPalettes();
    updateToolbar();
    els.hwLayer.hidden = false;
    els.hwLayer.setAttribute("aria-hidden", "false");
    lockBody("handwriting");
    removeEscape = pushEscape(() => {
      requestClose();
    });
    requestAnimationFrame(() => {
      fitCanvas();
    });
  }

  function bind() {
    buildPalettes();

    els.hwColors.addEventListener("click", (event) => {
      const button = event.target.closest("[data-hw-color]");
      if (button) selectColor(button.dataset.hwColor);
    });
    els.hwSizes.addEventListener("click", (event) => {
      const button = event.target.closest("[data-hw-size]");
      if (button) selectSize(Number(button.dataset.hwSize));
    });
    els.hwLayer.querySelectorAll("[data-hw-tool]").forEach((button) => {
      button.addEventListener("click", () => selectTool(button.dataset.hwTool));
    });

    els.hwCanvas.addEventListener("pointerdown", startStroke);
    els.hwCanvas.addEventListener("pointermove", moveStroke);
    els.hwCanvas.addEventListener("pointerup", endStroke);
    els.hwCanvas.addEventListener("pointercancel", endStroke);
    els.hwCanvas.addEventListener("contextmenu", (event) => event.preventDefault());

    els.hwUndo.addEventListener("click", undo);
    els.hwClear.addEventListener("click", clear);
    els.hwTopClose.addEventListener("click", requestClose);
    els.hwCancel.addEventListener("click", requestClose);
    els.hwInsert.addEventListener("click", insertToNote);

    window.addEventListener("resize", () => {
      if (!isOpen) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (isOpen) fitCanvas();
      }, 160);
    });
  }

  bind();

  return {
    open,
    close,
    isOpen: () => isOpen,
  };
}
