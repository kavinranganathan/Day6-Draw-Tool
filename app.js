/* DrawTool — a tiny Excalidraw-style canvas editor. Vanilla JS, no dependencies. */
(() => {
  "use strict";

  // ---------- Setup ----------
  const canvas = document.getElementById("canvas");
  let ctx = canvas.getContext("2d");
  const screenCtx = ctx;
  let DPR = window.devicePixelRatio || 1;

  // Camera (pan/zoom). screen = (world + offset) * scale
  const view = { x: 0, y: 0, scale: 1 };

  // Scene
  let elements = [];
  let selectedIds = new Set();

  // History
  let history = [];
  let historyIndex = -1;

  // Tool + style
  let tool = "select";
  let lockTool = false;
  const style = {
    stroke: "#1d2939",
    fill: "transparent",
    strokeWidth: 4,
    strokeStyle: "solid",
    roughness: 1,
    edges: "round",
    opacity: 1,
    fontSize: 24,
    fontFamily: "hand",
    textAlign: "left",
  };

  const STROKE_COLORS = ["#1d2939", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#ffffff"];
  const FILL_COLORS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99", "#eebefa", "#dee2e6"];
  const FONTS = {
    hand: '"Comic Sans MS", "Segoe Print", system-ui, cursive',
    normal: 'Helvetica, Arial, sans-serif',
    code: '"Cascadia Code", Consolas, "Courier New", monospace',
  };
  const ROUGH_AMP = [0.6, 1.6, 3.2]; // architect / artist / cartoonist

  // ---------- Resize ----------
  function resize() {
    DPR = window.devicePixelRatio || 1;
    canvas.width = Math.floor(innerWidth * DPR);
    canvas.height = Math.floor(innerHeight * DPR);
    canvas.style.width = innerWidth + "px";
    canvas.style.height = innerHeight + "px";
    render();
  }
  window.addEventListener("resize", resize);

  // ---------- Coordinate transforms ----------
  function toWorld(sx, sy) {
    return { x: sx / view.scale - view.x, y: sy / view.scale - view.y };
  }

  // ---------- ID / seed ----------
  let idCounter = 1;
  function uid() { return "el" + (idCounter++) + "_" + Math.floor(performance.now() % 100000); }
  function newSeed() { return Math.floor(Math.random() * 2 ** 31); }

  // mulberry32 — deterministic PRNG so the sketchy look is stable per element
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- Element bounds ----------
  function getBounds(el) {
    if (el.type === "pen") {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of el.points) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    if (el.type === "text" || el.type === "image") {
      return { x: el.x, y: el.y, w: el.w, h: el.h };
    }
    const x = Math.min(el.x, el.x + el.w);
    const y = Math.min(el.y, el.y + el.h);
    return { x, y, w: Math.abs(el.w), h: Math.abs(el.h) };
  }

  function unionBounds(els) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of els) {
      const b = getBounds(el);
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  // ---------- Hit testing ----------
  function hitTest(el, wx, wy) {
    const pad = 8 / view.scale;
    const b = getBounds(el);
    if (el.type === "pen") {
      for (let i = 0; i < el.points.length - 1; i++) {
        if (distToSeg(wx, wy, el.points[i], el.points[i + 1]) < (el.strokeWidth / 2 + pad)) return true;
      }
      return false;
    }
    if (el.type === "line" || el.type === "arrow") {
      const a = { x: el.x, y: el.y }, c = { x: el.x + el.w, y: el.y + el.h };
      return distToSeg(wx, wy, a, c) < (el.strokeWidth / 2 + pad);
    }
    if (el.type === "text" || el.type === "image") {
      return wx >= b.x - pad && wx <= b.x + b.w + pad && wy >= b.y - pad && wy <= b.y + b.h + pad;
    }
    // rect / diamond / ellipse
    const inside = wx >= b.x - pad && wx <= b.x + b.w + pad && wy >= b.y - pad && wy <= b.y + b.h + pad;
    if (!inside) return false;
    if (el.fill && el.fill !== "transparent") return true;
    const innerPad = pad + el.strokeWidth / 2;
    const innerHit = wx > b.x + innerPad && wx < b.x + b.w - innerPad && wy > b.y + innerPad && wy < b.y + b.h - innerPad;
    return !innerHit;
  }

  function distToSeg(px, py, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - a.x) * dx + (py - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = a.x + t * dx, cy = a.y + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  function elementAt(wx, wy) {
    for (let i = elements.length - 1; i >= 0; i--) {
      if (hitTest(elements[i], wx, wy)) return elements[i];
    }
    return null;
  }

  // ---------- Image cache ----------
  const imageCache = new Map(); // src -> HTMLImageElement
  function loadImage(src) {
    if (imageCache.has(src)) return imageCache.get(src);
    const img = new Image();
    img.onload = () => render();
    img.src = src;
    imageCache.set(src, img);
    return img;
  }

  // ---------- Rough rendering helpers ----------
  // These accumulate sub-paths into the current ctx path; caller strokes once.
  function rLine(rnd, amp, x1, y1, x2, y2) {
    for (let pass = 0; pass < 2; pass++) {
      const o = () => (rnd() * 2 - 1) * amp;
      const sx = x1 + o(), sy = y1 + o(), ex = x2 + o(), ey = y2 + o();
      const mx = (x1 + x2) / 2 + o() * 2, my = (y1 + y2) / 2 + o() * 2;
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(mx, my, ex, ey);
    }
  }
  function rCurve(rnd, amp, x0, y0, cx, cy, x1, y1) {
    for (let pass = 0; pass < 2; pass++) {
      const o = () => (rnd() * 2 - 1) * amp;
      ctx.moveTo(x0 + o(), y0 + o());
      ctx.quadraticCurveTo(cx + o(), cy + o(), x1 + o(), y1 + o());
    }
  }

  function roughRectPath(rnd, amp, b, edges) {
    const { x, y, w, h } = b;
    if (edges === "round") {
      const r = Math.min(24, w / 3, h / 3);
      rLine(rnd, amp, x + r, y, x + w - r, y);
      rCurve(rnd, amp, x + w - r, y, x + w, y, x + w, y + r);
      rLine(rnd, amp, x + w, y + r, x + w, y + h - r);
      rCurve(rnd, amp, x + w, y + h - r, x + w, y + h, x + w - r, y + h);
      rLine(rnd, amp, x + w - r, y + h, x + r, y + h);
      rCurve(rnd, amp, x + r, y + h, x, y + h, x, y + h - r);
      rLine(rnd, amp, x, y + h - r, x, y + r);
      rCurve(rnd, amp, x, y + r, x, y, x + r, y);
    } else {
      rLine(rnd, amp, x, y, x + w, y);
      rLine(rnd, amp, x + w, y, x + w, y + h);
      rLine(rnd, amp, x + w, y + h, x, y + h);
      rLine(rnd, amp, x, y + h, x, y);
    }
  }

  function roughEllipsePath(rnd, amp, cx, cy, rx, ry) {
    const N = 20;
    for (let pass = 0; pass < 2; pass++) {
      const pts = [];
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const rr = () => (rnd() * 2 - 1) * amp;
        pts.push({ x: cx + Math.cos(a) * rx + rr(), y: cy + Math.sin(a) * ry + rr() });
      }
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        const mid = { x: (pts[i - 1].x + pts[i].x) / 2, y: (pts[i - 1].y + pts[i].y) / 2 };
        ctx.quadraticCurveTo(pts[i - 1].x, pts[i - 1].y, mid.x, mid.y);
      }
    }
  }

  function smoothShapePath(c, el) {
    // Clean (non-rough) path for fills.
    const b = getBounds(el);
    if (el.type === "rect") {
      const r = el.edges === "round" ? Math.min(20, b.w / 4, b.h / 4) : 0;
      pathRoundRect(c, b.x, b.y, b.w, b.h, r);
    } else if (el.type === "ellipse") {
      c.beginPath();
      c.ellipse(b.x + b.w / 2, b.y + b.h / 2, Math.max(b.w / 2, 0.1), Math.max(b.h / 2, 0.1), 0, 0, 7);
    } else if (el.type === "diamond") {
      c.beginPath();
      c.moveTo(b.x + b.w / 2, b.y);
      c.lineTo(b.x + b.w, b.y + b.h / 2);
      c.lineTo(b.x + b.w / 2, b.y + b.h);
      c.lineTo(b.x, b.y + b.h / 2);
      c.closePath();
    }
  }

  function pathRoundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function dashArray(el) {
    const w = el.strokeWidth;
    if (el.strokeStyle === "dashed") return [w * 3 + 4, w * 2 + 4];
    if (el.strokeStyle === "dotted") return [w * 0.4, w * 2 + 2];
    return [];
  }

  // ---------- Rendering ----------
  function render() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.save();
    ctx.scale(view.scale, view.scale);
    ctx.translate(view.x, view.y);

    for (const el of elements) { if (!el.__hidden) drawElement(el); }

    ctx.restore();

    if (selectedIds.size) {
      ctx.save();
      ctx.scale(view.scale, view.scale);
      ctx.translate(view.x, view.y);
      const sel = elements.filter(e => selectedIds.has(e.id));
      for (const el of sel) drawSelection(el);
      // resize handles: single line/arrow -> endpoints; otherwise union bbox
      const lineSingle = sel.length === 1 && (sel[0].type === "line" || sel[0].type === "arrow");
      if (lineSingle) {
        drawHandlePoints(getHandles(sel[0]));
      } else if (sel.length >= 1) {
        const b = unionBounds(sel);
        if (sel.length > 1) {
          ctx.strokeStyle = "#4f46e5"; ctx.lineWidth = 1 / view.scale;
          ctx.setLineDash([4 / view.scale, 4 / view.scale]);
          ctx.strokeRect(b.x, b.y, b.w, b.h);
          ctx.setLineDash([]);
        }
        drawHandlePoints(bboxHandles(b));
      }
      ctx.restore();
    }
  }

  function bboxHandles(b) {
    const mx = b.x + b.w / 2, my = b.y + b.h / 2;
    return [
      { name: "nw", x: b.x, y: b.y }, { name: "n", x: mx, y: b.y }, { name: "ne", x: b.x + b.w, y: b.y },
      { name: "e", x: b.x + b.w, y: my }, { name: "se", x: b.x + b.w, y: b.y + b.h },
      { name: "s", x: mx, y: b.y + b.h }, { name: "sw", x: b.x, y: b.y + b.h }, { name: "w", x: b.x, y: my },
    ];
  }

  function getHandles(el) {
    if (el.type === "line" || el.type === "arrow") {
      return [
        { name: "start", x: el.x, y: el.y },
        { name: "end", x: el.x + el.w, y: el.y + el.h },
      ];
    }
    return bboxHandles(getBounds(el));
  }

  // Handles for the CURRENT selection (single endpoint set or union bbox).
  function selectionHandles() {
    const sel = elements.filter(e => selectedIds.has(e.id));
    if (sel.length === 1 && (sel[0].type === "line" || sel[0].type === "arrow")) return getHandles(sel[0]);
    if (sel.length >= 1) return bboxHandles(unionBounds(sel));
    return [];
  }

  function drawHandlePoints(handles) {
    const s = 8 / view.scale;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#4f46e5";
    ctx.lineWidth = 1.5 / view.scale;
    for (const h of handles) {
      ctx.beginPath();
      ctx.rect(h.x - s / 2, h.y - s / 2, s, s);
      ctx.fill();
      ctx.stroke();
    }
  }

  function handleAtPoint(handles, wx, wy) {
    const tol = 7 / view.scale;
    for (const h of handles) {
      if (Math.abs(wx - h.x) <= tol && Math.abs(wy - h.y) <= tol) return h.name;
    }
    return null;
  }

  const HANDLE_CURSOR = {
    nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
    n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", start: "move", end: "move",
  };

  function drawElement(el) {
    ctx.save();
    ctx.lineCap = el.strokeStyle === "dotted" ? "round" : "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = el.stroke;
    ctx.lineWidth = el.strokeWidth;
    ctx.globalAlpha = el.opacity ?? 1;
    const rnd = mulberry32(el.seed || 1);
    const amp = ROUGH_AMP[el.roughness ?? 1];

    if (el.type === "pen") {
      ctx.setLineDash(dashArray(el).map(v => v));
      if (el.points.length < 2) {
        const p = el.points[0];
        if (p) { ctx.fillStyle = el.stroke; ctx.beginPath(); ctx.arc(p.x, p.y, el.strokeWidth / 2, 0, 7); ctx.fill(); }
        ctx.restore(); return;
      }
      ctx.beginPath();
      ctx.moveTo(el.points[0].x, el.points[0].y);
      for (let i = 1; i < el.points.length; i++) {
        const mid = { x: (el.points[i - 1].x + el.points[i].x) / 2, y: (el.points[i - 1].y + el.points[i].y) / 2 };
        ctx.quadraticCurveTo(el.points[i - 1].x, el.points[i - 1].y, mid.x, mid.y);
      }
      ctx.stroke();
    } else if (el.type === "rect" || el.type === "ellipse" || el.type === "diamond") {
      const b = getBounds(el);
      // fill (clean path)
      if (el.fill && el.fill !== "transparent") {
        ctx.fillStyle = el.fill;
        smoothShapePath(ctx, el);
        ctx.fill();
      }
      // rough stroke
      ctx.setLineDash(dashArray(el));
      ctx.beginPath();
      if (el.type === "rect") roughRectPath(rnd, amp, b, el.edges);
      else if (el.type === "ellipse") roughEllipsePath(rnd, amp, b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2);
      else {
        rLine(rnd, amp, b.x + b.w / 2, b.y, b.x + b.w, b.y + b.h / 2);
        rLine(rnd, amp, b.x + b.w, b.y + b.h / 2, b.x + b.w / 2, b.y + b.h);
        rLine(rnd, amp, b.x + b.w / 2, b.y + b.h, b.x, b.y + b.h / 2);
        rLine(rnd, amp, b.x, b.y + b.h / 2, b.x + b.w / 2, b.y);
      }
      ctx.stroke();
    } else if (el.type === "line" || el.type === "arrow") {
      const x1 = el.x, y1 = el.y, x2 = el.x + el.w, y2 = el.y + el.h;
      ctx.setLineDash(dashArray(el));
      ctx.beginPath();
      rLine(rnd, amp, x1, y1, x2, y2);
      ctx.stroke();
      if (el.type === "arrow") {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const len = Math.max(12, el.strokeWidth * 4);
        ctx.setLineDash([]);
        ctx.beginPath();
        rLine(rnd, amp * 0.6, x2, y2, x2 - len * Math.cos(ang - Math.PI / 7), y2 - len * Math.sin(ang - Math.PI / 7));
        rLine(rnd, amp * 0.6, x2, y2, x2 - len * Math.cos(ang + Math.PI / 7), y2 - len * Math.sin(ang + Math.PI / 7));
        ctx.stroke();
      }
    } else if (el.type === "text") {
      ctx.fillStyle = el.stroke;
      ctx.textBaseline = "top";
      ctx.textAlign = el.textAlign || "left";
      ctx.font = el.fontSize + "px " + (FONTS[el.fontFamily] || FONTS.hand);
      const tx = el.textAlign === "center" ? el.x + el.w / 2 : el.textAlign === "right" ? el.x + el.w : el.x;
      el.text.split("\n").forEach((line, i) => ctx.fillText(line, tx, el.y + i * el.fontSize * 1.25));
    } else if (el.type === "image") {
      const b = getBounds(el);
      const img = loadImage(el.src);
      if (img && img.complete && img.naturalWidth) {
        ctx.drawImage(img, b.x, b.y, b.w, b.h);
      } else {
        ctx.fillStyle = "#f1f3f5"; ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = "#ced4da"; ctx.setLineDash([4, 4]); ctx.strokeRect(b.x, b.y, b.w, b.h);
      }
    }
    ctx.restore();
  }

  function drawSelection(el) {
    const b = getBounds(el);
    const pad = 4 / view.scale;
    ctx.strokeStyle = "#4f46e5";
    ctx.lineWidth = 1 / view.scale;
    ctx.setLineDash([4 / view.scale, 4 / view.scale]);
    ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
    ctx.setLineDash([]);
  }

  // ---------- History ----------
  function snapshot() {
    history = history.slice(0, historyIndex + 1);
    history.push(JSON.stringify(elements));
    if (history.length > 200) history.shift();
    historyIndex = history.length - 1;
  }
  function restore(json) {
    elements = JSON.parse(json);
    selectedIds.clear();
    render();
  }
  function undo() { if (historyIndex > 0) { historyIndex--; restore(history[historyIndex]); } }
  function redo() { if (historyIndex < history.length - 1) { historyIndex++; restore(history[historyIndex]); } }

  // ---------- Group helpers ----------
  function expandToGroups(ids) {
    const groups = new Set();
    for (const id of ids) {
      const el = elements.find(e => e.id === id);
      if (el && el.groupId) groups.add(el.groupId);
    }
    if (!groups.size) return new Set(ids);
    const out = new Set(ids);
    for (const el of elements) if (el.groupId && groups.has(el.groupId)) out.add(el.id);
    return out;
  }

  // ---------- Interaction ----------
  let action = null;
  let spaceDown = false;

  function makeShape(type, wx, wy) {
    const base = { id: uid(), seed: newSeed(), type,
      stroke: style.stroke, strokeWidth: style.strokeWidth, strokeStyle: style.strokeStyle,
      roughness: style.roughness, opacity: style.opacity };
    if (type === "pen") return { ...base, points: [{ x: wx, y: wy }], fill: "transparent" };
    base.x = wx; base.y = wy; base.w = 0; base.h = 0;
    base.fill = (type === "line" || type === "arrow") ? "transparent" : style.fill;
    if (type === "rect") base.edges = style.edges;
    return base;
  }

  canvas.addEventListener("pointerdown", (e) => {
    hideCtxMenu();
    if (e.button === 2) return; // right-click handled by contextmenu
    canvas.setPointerCapture(e.pointerId);
    const w = toWorld(e.clientX, e.clientY);
    const panMode = tool === "hand" || spaceDown || e.button === 1;

    if (panMode) {
      action = { type: "pan", startX: e.clientX, startY: e.clientY, ox: view.x, oy: view.y };
      canvas.style.cursor = "grabbing";
      return;
    }

    if (tool === "select") {
      // resize handles first
      if (selectedIds.size >= 1) {
        const handles = selectionHandles();
        const hName = handleAtPoint(handles, w.x, w.y);
        if (hName) {
          const sel = elements.filter(el => selectedIds.has(el.id));
          action = { type: "resize", handle: hName, b0: unionBounds(sel),
            snaps: sel.map(el => ({ id: el.id, snap: JSON.parse(JSON.stringify(el)) })), moved: false };
          return;
        }
      }
      const hit = elementAt(w.x, w.y);
      if (hit) {
        if (!selectedIds.has(hit.id)) {
          if (!e.shiftKey) selectedIds.clear();
          selectedIds.add(hit.id);
        } else if (e.shiftKey) {
          selectedIds.delete(hit.id);
        }
        selectedIds = expandToGroups(selectedIds);
        updatePanel();
        action = { type: "move", startX: w.x, startY: w.y, moved: false,
          origins: [...selectedIds].map(id => ({ id, snap: JSON.parse(JSON.stringify(elements.find(x => x.id === id))) })) };
      } else {
        if (!e.shiftKey) selectedIds.clear();
        action = { type: "marquee", startX: w.x, startY: w.y, x: w.x, y: w.y };
      }
      render();
      return;
    }

    if (tool === "eraser") {
      const hit = elementAt(w.x, w.y);
      if (hit) { elements = elements.filter(el => el.id !== hit.id); snapshot(); render(); }
      action = { type: "erase" };
      return;
    }

    if (tool === "image") { imageInput.click(); return; }

    if (tool === "text") { startTextEdit(w.x, w.y, null); return; }

    if (tool === "pen") {
      const el = makeShape("pen", w.x, w.y);
      elements.push(el);
      action = { type: "pen", el };
      return;
    }

    // rect / ellipse / diamond / line / arrow
    const el = makeShape(tool, w.x, w.y);
    elements.push(el);
    action = { type: "draw", el, startX: w.x, startY: w.y };
  });

  canvas.addEventListener("pointermove", (e) => {
    const w = toWorld(e.clientX, e.clientY);

    if (!action && tool === "select") {
      let cur = elementAt(w.x, w.y) ? "move" : "default";
      if (selectedIds.size >= 1) {
        const hName = handleAtPoint(selectionHandles(), w.x, w.y);
        if (hName) cur = HANDLE_CURSOR[hName] || "pointer";
      }
      canvas.style.cursor = cur;
    } else if (!action && (tool === "hand" || spaceDown)) {
      canvas.style.cursor = "grab";
    }

    if (!action) return;

    if (action.type === "pan") {
      view.x = action.ox + (e.clientX - action.startX) / view.scale;
      view.y = action.oy + (e.clientY - action.startY) / view.scale;
      render();
    } else if (action.type === "pen") {
      action.el.points.push({ x: w.x, y: w.y });
      render();
    } else if (action.type === "draw") {
      action.el.w = w.x - action.startX;
      action.el.h = w.y - action.startY;
      if (e.shiftKey) {
        const m = Math.max(Math.abs(action.el.w), Math.abs(action.el.h));
        action.el.w = Math.sign(action.el.w || 1) * m;
        action.el.h = Math.sign(action.el.h || 1) * m;
      }
      render();
    } else if (action.type === "move") {
      action.moved = true;
      const dx = w.x - action.startX, dy = w.y - action.startY;
      for (const o of action.origins) {
        const el = elements.find(x => x.id === o.id);
        if (!el) continue;
        if (el.type === "pen") el.points = o.snap.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
        else { el.x = o.snap.x + dx; el.y = o.snap.y + dy; }
      }
      render();
    } else if (action.type === "resize") {
      action.moved = true;
      doResize(action, w.x, w.y, e.shiftKey);
      render();
    } else if (action.type === "marquee") {
      action.x = w.x; action.y = w.y;
      const minX = Math.min(action.startX, w.x), maxX = Math.max(action.startX, w.x);
      const minY = Math.min(action.startY, w.y), maxY = Math.max(action.startY, w.y);
      selectedIds.clear();
      for (const el of elements) {
        const b = getBounds(el);
        if (b.x >= minX && b.x + b.w <= maxX && b.y >= minY && b.y + b.h <= maxY) selectedIds.add(el.id);
      }
      selectedIds = expandToGroups(selectedIds);
      render();
      drawMarquee(minX, minY, maxX - minX, maxY - minY);
    } else if (action.type === "erase") {
      const hit = elementAt(w.x, w.y);
      if (hit) { elements = elements.filter(el => el.id !== hit.id); render(); }
    }
  });

  function drawMarquee(x, y, w, h) {
    ctx.save();
    ctx.scale(view.scale, view.scale);
    ctx.translate(view.x, view.y);
    ctx.fillStyle = "rgba(79,70,229,.08)";
    ctx.strokeStyle = "#4f46e5";
    ctx.lineWidth = 1 / view.scale;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  // Unified resize: endpoint drag for a single line/arrow, else scale the whole selection.
  function doResize(a, px, py, shift) {
    const single = a.snaps.length === 1 ? a.snaps[0] : null;
    const singleEl = single && elements.find(e => e.id === single.id);
    if (singleEl && (singleEl.type === "line" || singleEl.type === "arrow") && (a.handle === "start" || a.handle === "end")) {
      const snap = single.snap;
      const ex = snap.x + snap.w, ey = snap.y + snap.h;
      if (a.handle === "start") { singleEl.x = px; singleEl.y = py; singleEl.w = ex - px; singleEl.h = ey - py; }
      else { singleEl.w = px - singleEl.x; singleEl.h = py - singleEl.y; }
      return;
    }

    const b0 = a.b0;
    const h = a.handle;
    let left = b0.x, top = b0.y, right = b0.x + b0.w, bottom = b0.y + b0.h;
    if (h.includes("n")) top = py;
    if (h.includes("s")) bottom = py;
    if (h.includes("w")) left = px;
    if (h.includes("e")) right = px;

    const MIN = 4;
    let nx = Math.min(left, right), ny = Math.min(top, bottom);
    let nw = Math.abs(right - left), nh = Math.abs(top - bottom);
    if (shift && b0.w > 0 && b0.h > 0 && h.length === 2) {
      const ratio = b0.w / b0.h;
      if (nw / nh > ratio) nw = nh * ratio; else nh = nw / ratio;
      if (h.includes("w")) nx = right - nw;
      if (h.includes("n")) ny = bottom - nh;
    }
    nw = Math.max(MIN, nw); nh = Math.max(MIN, nh);
    const sx = nw / (b0.w || 1), sy = nh / (b0.h || 1);

    for (const { id, snap } of a.snaps) {
      const el = elements.find(e => e.id === id);
      if (!el) continue;
      if (el.type === "pen") {
        el.points = snap.points.map(p => ({ x: nx + (p.x - b0.x) * sx, y: ny + (p.y - b0.y) * sy }));
      } else if (el.type === "text") {
        el.fontSize = Math.max(6, snap.fontSize * sy);
        el.x = nx + (snap.x - b0.x) * sx;
        el.y = ny + (snap.y - b0.y) * sy;
        remeasureText(el);
      } else {
        // map x,y and scale w,h
        el.x = nx + (snap.x - b0.x) * sx;
        el.y = ny + (snap.y - b0.y) * sy;
        el.w = snap.w * sx;
        el.h = snap.h * sy;
      }
    }
  }

  canvas.addEventListener("pointerup", () => {
    if (!action) return;
    const a = action; action = null;
    canvas.style.cursor = (tool === "hand" || spaceDown) ? "grab" : (tool === "select" ? "default" : "crosshair");

    if (a.type === "pan") return;

    if (a.type === "draw") {
      if (Math.abs(a.el.w) < 3 && Math.abs(a.el.h) < 3) {
        elements = elements.filter(el => el.id !== a.el.id);
        render(); return;
      }
      snapshot();
      finishDrawTool(a.el);
    } else if (a.type === "pen") {
      snapshot();
      finishDrawTool(a.el);
    } else if (a.type === "move") {
      if (a.moved) snapshot();
    } else if (a.type === "resize") {
      if (a.moved) snapshot();
    } else if (a.type === "erase") {
      snapshot();
    } else if (a.type === "marquee") {
      updatePanel();
      render();
    }
  });

  // After finishing a draw, revert to selection (Excalidraw default) unless tool is locked.
  function finishDrawTool(el) {
    if (!lockTool) {
      selectedIds = new Set([el.id]);
      setTool("select");
    }
    render();
  }

  // ---------- Wheel: pan & zoom ----------
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.01);
      zoomAt(e.clientX, e.clientY, view.scale * factor);
    } else {
      view.x -= e.deltaX / view.scale;
      view.y -= e.deltaY / view.scale;
      render();
    }
  }, { passive: false });

  function zoomAt(sx, sy, newScale) {
    newScale = Math.max(0.1, Math.min(8, newScale));
    const before = toWorld(sx, sy);
    view.scale = newScale;
    const after = toWorld(sx, sy);
    view.x += after.x - before.x;
    view.y += after.y - before.y;
    updateZoomLabel();
    render();
  }
  function updateZoomLabel() { document.getElementById("zoomLevel").textContent = Math.round(view.scale * 100) + "%"; }

  function zoomToFit() {
    if (!elements.length) { view.scale = 1; view.x = 0; view.y = 0; updateZoomLabel(); render(); return; }
    const b = unionBounds(elements);
    const m = 80;
    const sx = (innerWidth - m * 2) / b.w, sy = (innerHeight - m * 2) / b.h;
    view.scale = Math.max(0.1, Math.min(2, Math.min(sx, sy)));
    view.x = (innerWidth / view.scale - b.w) / 2 - b.x;
    view.y = (innerHeight / view.scale - b.h) / 2 - b.y;
    updateZoomLabel();
    render();
  }

  // ---------- Text editing ----------
  const textInput = document.getElementById("textInput");
  let editing = null;

  function remeasureText(el) {
    ctx.font = el.fontSize + "px " + (FONTS[el.fontFamily] || FONTS.hand);
    const lines = el.text.split("\n");
    let w = 0; for (const ln of lines) w = Math.max(w, ctx.measureText(ln).width);
    el.w = w; el.h = lines.length * el.fontSize * 1.25;
  }

  function startTextEdit(wx, wy, existing) {
    editing = existing ? { el: existing } : { x: wx, y: wy };
    const fontSize = existing ? existing.fontSize : style.fontSize;
    const family = existing ? existing.fontFamily : style.fontFamily;
    const align = existing ? existing.textAlign : style.textAlign;
    const ox = existing ? existing.x : wx, oy = existing ? existing.y : wy;
    const screenX = (ox + view.x) * view.scale;
    const screenY = (oy + view.y) * view.scale;
    textInput.style.display = "block";
    textInput.style.left = screenX + "px";
    textInput.style.top = screenY + "px";
    textInput.style.fontSize = (fontSize * view.scale) + "px";
    textInput.style.fontFamily = FONTS[family] || FONTS.hand;
    textInput.style.textAlign = align || "left";
    textInput.style.color = existing ? existing.stroke : style.stroke;
    textInput.value = existing ? existing.text : "";
    if (existing) { existing.__hidden = true; render(); }
    autoSizeText();
    setTimeout(() => { textInput.focus(); textInput.select && textInput.select(); }, 0);
  }

  function autoSizeText() {
    textInput.style.width = "auto";
    textInput.style.height = "auto";
    textInput.style.width = Math.max(20, textInput.scrollWidth + 4) + "px";
    textInput.style.height = textInput.scrollHeight + "px";
  }
  textInput.addEventListener("input", autoSizeText);

  function commitText() {
    if (!editing) return;
    const val = textInput.value;
    const ed = editing; editing = null;
    textInput.style.display = "none";
    textInput.value = "";

    if (ed.el) {
      if (val.trim() === "") {
        elements = elements.filter(el => el.id !== ed.el.id);
      } else {
        ed.el.text = val; delete ed.el.__hidden; remeasureText(ed.el);
      }
      snapshot();
    } else if (val.trim() !== "") {
      const el = { id: uid(), seed: newSeed(), type: "text", x: ed.x, y: ed.y,
        text: val, stroke: style.stroke, fontSize: style.fontSize, fontFamily: style.fontFamily,
        textAlign: style.textAlign, opacity: style.opacity, strokeWidth: 1, fill: "transparent" };
      remeasureText(el);
      elements.push(el);
      selectedIds = new Set([el.id]);
      snapshot();
      if (!lockTool) setTool("select");
    }
    render();
  }

  textInput.addEventListener("blur", commitText);
  textInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); textInput.blur(); }
    e.stopPropagation();
  });

  canvas.addEventListener("dblclick", (e) => {
    const w = toWorld(e.clientX, e.clientY);
    const hit = elementAt(w.x, w.y);
    if (hit && hit.type === "text") { setTool("text"); startTextEdit(0, 0, hit); }
    else if (tool === "select") { setTool("text"); startTextEdit(w.x, w.y, null); }
  });

  // ---------- Image input ----------
  const imageInput = document.createElement("input");
  imageInput.type = "file";
  imageInput.accept = "image/*";
  imageInput.style.display = "none";
  document.body.appendChild(imageInput);
  imageInput.addEventListener("change", () => {
    const file = imageInput.files[0];
    imageInput.value = "";
    if (!file) { if (!lockTool) setTool("select"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const src = reader.result;
      const img = new Image();
      img.onload = () => {
        imageCache.set(src, img);
        const maxw = 360;
        const scale = img.naturalWidth > maxw ? maxw / img.naturalWidth : 1;
        const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
        const center = toWorld(innerWidth / 2, innerHeight / 2);
        const el = { id: uid(), seed: newSeed(), type: "image", src,
          x: center.x - w / 2, y: center.y - h / 2, w, h, opacity: style.opacity,
          stroke: "#000000", strokeWidth: 1, fill: "transparent" };
        elements.push(el);
        selectedIds = new Set([el.id]);
        setTool("select");
        snapshot(); updatePanel(); render();
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });

  // ---------- Keyboard ----------
  const KEYMAP = { v: "select", p: "pen", r: "rect", d: "diamond", o: "ellipse",
    l: "line", a: "arrow", t: "text", e: "eraser", h: "hand" };
  const NUMMAP = { "1": "select", "2": "rect", "3": "diamond", "4": "ellipse", "5": "arrow",
    "6": "line", "7": "pen", "8": "text", "9": "image", "0": "eraser" };

  window.addEventListener("keydown", (e) => {
    if (editing) return;
    const mod = e.metaKey || e.ctrlKey;

    if (e.code === "Space" && !spaceDown) { spaceDown = true; canvas.style.cursor = "grab"; }

    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); updatePanel(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); updatePanel(); return; }
    if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); selectedIds = new Set(elements.map(el => el.id)); render(); updatePanel(); return; }
    if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelection(); return; }
    if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); copySelection(); return; }
    if (mod && e.key.toLowerCase() === "x") { e.preventDefault(); copySelection(); deleteSelection(); return; }
    if (mod && e.key.toLowerCase() === "v") { e.preventDefault(); pasteClipboard(); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === "g") { e.preventDefault(); ungroupSelection(); return; }
    if (mod && e.key.toLowerCase() === "g") { e.preventDefault(); groupSelection(); return; }
    if (mod && e.key === "]") { e.preventDefault(); reorder("front"); return; }
    if (mod && e.key === "[") { e.preventDefault(); reorder("back"); return; }

    if (e.shiftKey && e.key === "!") { e.preventDefault(); zoomToFit(); return; } // Shift+1
    if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); zoomAt(innerWidth/2, innerHeight/2, view.scale*1.2); return; }
    if (mod && e.key === "-") { e.preventDefault(); zoomAt(innerWidth/2, innerHeight/2, view.scale/1.2); return; }

    if ((e.key === "Delete" || e.key === "Backspace") && selectedIds.size) { e.preventDefault(); deleteSelection(); return; }
    if (e.key === "Escape") { hideCtxMenu(); selectedIds.clear(); render(); updatePanel(); return; }
    if (e.key.toLowerCase() === "q") { toggleLock(); return; }

    if (!mod) {
      if (KEYMAP[e.key.toLowerCase()]) setTool(KEYMAP[e.key.toLowerCase()]);
      else if (NUMMAP[e.key]) setTool(NUMMAP[e.key]);
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") { spaceDown = false; canvas.style.cursor = tool === "select" ? "default" : "crosshair"; }
  });

  // ---------- Selection ops ----------
  function deleteSelection() {
    if (!selectedIds.size) return;
    elements = elements.filter(el => !selectedIds.has(el.id));
    selectedIds.clear(); snapshot(); render(); updatePanel();
  }

  let clipboard = [];
  function copySelection() {
    clipboard = elements.filter(el => selectedIds.has(el.id)).map(el => JSON.parse(JSON.stringify(el)));
  }
  function pasteClipboard() {
    if (!clipboard.length) return;
    const groupRemap = {};
    const clones = clipboard.map(src => {
      const c = JSON.parse(JSON.stringify(src));
      c.id = uid(); c.seed = newSeed();
      if (c.groupId) { groupRemap[c.groupId] = groupRemap[c.groupId] || uid(); c.groupId = groupRemap[c.groupId]; }
      if (c.type === "pen") c.points = c.points.map(p => ({ x: p.x + 20, y: p.y + 20 }));
      else { c.x += 20; c.y += 20; }
      return c;
    });
    elements.push(...clones);
    selectedIds = new Set(clones.map(c => c.id));
    setTool("select");
    snapshot(); render(); updatePanel();
  }

  function duplicateSelection() {
    if (!selectedIds.size) return;
    copySelection();
    pasteClipboard();
  }

  function reorder(dir) {
    if (!selectedIds.size) return;
    const sel = elements.filter(el => selectedIds.has(el.id));
    const rest = elements.filter(el => !selectedIds.has(el.id));
    if (dir === "front") elements = [...rest, ...sel];
    else if (dir === "back") elements = [...sel, ...rest];
    else if (dir === "forward") {
      for (let i = elements.length - 2; i >= 0; i--) {
        if (selectedIds.has(elements[i].id) && !selectedIds.has(elements[i + 1].id)) {
          [elements[i], elements[i + 1]] = [elements[i + 1], elements[i]];
        }
      }
    } else if (dir === "backward") {
      for (let i = 1; i < elements.length; i++) {
        if (selectedIds.has(elements[i].id) && !selectedIds.has(elements[i - 1].id)) {
          [elements[i], elements[i - 1]] = [elements[i - 1], elements[i]];
        }
      }
    }
    snapshot(); render();
  }

  function groupSelection() {
    if (selectedIds.size < 2) return;
    const gid = uid();
    for (const el of elements) if (selectedIds.has(el.id)) el.groupId = gid;
    snapshot(); render();
  }
  function ungroupSelection() {
    let changed = false;
    for (const el of elements) if (selectedIds.has(el.id) && el.groupId) { delete el.groupId; changed = true; }
    if (changed) { snapshot(); render(); }
  }

  // ---------- Copy as PNG to clipboard ----------
  async function copyToClipboardPNG() {
    const els = selectedIds.size ? elements.filter(e => selectedIds.has(e.id)) : elements;
    if (!els.length) return;
    const blob = await renderToBlob(els);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    } catch (err) { alert("Clipboard image copy not supported in this browser."); }
  }

  function renderToBlob(els) {
    return new Promise(resolve => {
      const b = unionBounds(els);
      const margin = 24, scale = 2;
      const off = document.createElement("canvas");
      off.width = (b.w + margin * 2) * scale; off.height = (b.h + margin * 2) * scale;
      const octx = off.getContext("2d");
      octx.fillStyle = "#ffffff"; octx.fillRect(0, 0, off.width, off.height);
      octx.scale(scale, scale); octx.translate(-b.x + margin, -b.y + margin);
      const prev = ctx; ctx = octx;
      for (const el of els) drawElement(el);
      ctx = prev;
      off.toBlob(resolve);
    });
  }

  // ---------- Tool & style UI ----------
  const toolButtons = [...document.querySelectorAll(".tool[data-tool]")];
  function setTool(t) {
    tool = t;
    toolButtons.forEach(b => b.classList.toggle("active", b.dataset.tool === t));
    canvas.style.cursor = (t === "hand") ? "grab" : (t === "select" ? "default" : "crosshair");
    updatePanel();
  }
  toolButtons.forEach(b => b.addEventListener("click", () => setTool(b.dataset.tool)));

  const lockBtn = document.getElementById("lockBtn");
  function toggleLock() { lockTool = !lockTool; lockBtn.classList.toggle("active", lockTool); }
  lockBtn.addEventListener("click", toggleLock);

  function buildSwatches(containerId, colors, key, customId) {
    const c = document.getElementById(containerId);
    colors.forEach(col => {
      const s = document.createElement("div");
      s.className = "swatch";
      s.style.background = col === "transparent"
        ? "linear-gradient(45deg,#fff 45%,#f44 46%,#f44 54%,#fff 55%)" : col;
      s.title = col;
      if (style[key] === col) s.classList.add("active");
      s.addEventListener("click", () => {
        style[key] = col;
        [...c.children].forEach(ch => ch.classList.remove("active"));
        s.classList.add("active");
        if (customId && col !== "transparent") document.getElementById(customId).value = col;
        applyStyleToSelection();
      });
      c.appendChild(s);
    });
  }
  buildSwatches("strokeSwatches", STROKE_COLORS, "stroke", "strokeColor");
  buildSwatches("fillSwatches", FILL_COLORS, "fill", "fillColor");

  document.getElementById("strokeColor").addEventListener("input", (e) => {
    style.stroke = e.target.value;
    document.querySelectorAll("#strokeSwatches .swatch").forEach(s => s.classList.remove("active"));
    applyStyleToSelection();
  });
  document.getElementById("fillColor").addEventListener("input", (e) => {
    style.fill = e.target.value;
    document.querySelectorAll("#fillSwatches .swatch").forEach(s => s.classList.remove("active"));
    applyStyleToSelection();
  });

  // Generic segmented control wiring
  function wireSeg(segId, key, parse = (v) => v) {
    document.querySelectorAll(`#${segId} button`).forEach(b => {
      b.addEventListener("click", () => {
        document.querySelectorAll(`#${segId} button`).forEach(x => x.classList.remove("active"));
        b.classList.add("active");
        style[key] = parse(b.dataset[Object.keys(b.dataset)[0]]);
        applyStyleToSelection();
      });
    });
  }
  wireSeg("widthSeg", "strokeWidth", Number);
  wireSeg("styleSeg", "strokeStyle");
  wireSeg("roughSeg", "roughness", Number);
  wireSeg("edgesSeg", "edges");
  wireSeg("fontFamilySeg", "fontFamily");
  wireSeg("fontSeg", "fontSize", Number);
  wireSeg("alignSeg", "textAlign");

  document.getElementById("opacity").addEventListener("input", (e) => {
    style.opacity = +e.target.value / 100; applyStyleToSelection();
  });

  function applyStyleToSelection() {
    if (!selectedIds.size) { render(); return; }
    for (const id of selectedIds) {
      const el = elements.find(x => x.id === id);
      if (!el) continue;
      if (el.type !== "image") el.stroke = style.stroke;
      el.opacity = style.opacity;
      if (el.type !== "text" && el.type !== "image") {
        el.strokeWidth = style.strokeWidth;
        el.strokeStyle = style.strokeStyle;
        el.roughness = style.roughness;
      }
      if (el.type === "rect") el.edges = style.edges;
      if (el.type !== "line" && el.type !== "arrow" && el.type !== "pen" && el.type !== "text" && el.type !== "image") el.fill = style.fill;
      if (el.type === "text") {
        el.fontSize = style.fontSize; el.fontFamily = style.fontFamily; el.textAlign = style.textAlign;
        remeasureText(el);
      }
    }
    snapshot(); render();
  }

  // Sync the panel controls to reflect the current style values.
  function syncPanelControls() {
    const setActive = (segId, dataKey, val) => {
      document.querySelectorAll(`#${segId} button`).forEach(b => b.classList.toggle("active", String(b.dataset[dataKey]) === String(val)));
    };
    setActive("widthSeg", "w", style.strokeWidth);
    setActive("styleSeg", "style", style.strokeStyle);
    setActive("roughSeg", "rough", style.roughness);
    setActive("edgesSeg", "edges", style.edges);
    setActive("fontFamilySeg", "font", style.fontFamily);
    setActive("fontSeg", "size", style.fontSize);
    setActive("alignSeg", "align", style.textAlign);
    document.getElementById("opacity").value = Math.round(style.opacity * 100);
  }

  function updatePanel() {
    const panel = document.getElementById("panel");
    const drawingTool = tool !== "select" && tool !== "hand" && tool !== "eraser";
    const show = drawingTool || selectedIds.size > 0;
    panel.classList.toggle("show", show);
    if (!show) return;
    // contextual: font group for text, edges for rect
    const selEls = elements.filter(e => selectedIds.has(e.id));
    const involvesText = tool === "text" || selEls.some(e => e.type === "text");
    const involvesRect = tool === "rect" || selEls.some(e => e.type === "rect");
    document.getElementById("fontGroup").style.display = involvesText ? "block" : "none";
    document.getElementById("edgesGroup").style.display = involvesRect ? "block" : "none";
    document.getElementById("layerGroup").style.display = selectedIds.size ? "block" : "none";
    document.getElementById("actionGroup").style.display = selectedIds.size ? "block" : "none";
    syncPanelControls();
  }

  // ---------- Footer / Layer / Action buttons ----------
  document.getElementById("zoomIn").onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, view.scale * 1.2);
  document.getElementById("zoomOut").onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, view.scale / 1.2);
  document.getElementById("zoomLevel").onclick = () => { zoomAt(innerWidth / 2, innerHeight / 2, 1); };
  document.getElementById("fit").onclick = zoomToFit;
  document.getElementById("undo").onclick = () => { undo(); updatePanel(); };
  document.getElementById("redo").onclick = () => { redo(); updatePanel(); };
  document.getElementById("clear").onclick = () => {
    if (elements.length && confirm("Clear the whole canvas?")) {
      elements = []; selectedIds.clear(); snapshot(); render(); updatePanel();
    }
  };
  document.getElementById("layerBack").onclick = () => reorder("back");
  document.getElementById("layerBackward").onclick = () => reorder("backward");
  document.getElementById("layerForward").onclick = () => reorder("forward");
  document.getElementById("layerFront").onclick = () => reorder("front");
  document.getElementById("dupBtn").onclick = duplicateSelection;
  document.getElementById("delBtn").onclick = deleteSelection;
  document.getElementById("copyImgBtn").onclick = copyToClipboardPNG;

  // ---------- Export PNG ----------
  document.getElementById("export").onclick = async () => {
    if (!elements.length) { alert("Nothing to export yet."); return; }
    const blob = await renderToBlob(elements);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "drawing.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- Save / Load ----------
  document.getElementById("save").onclick = () => {
    const data = JSON.stringify({ version: 2, elements }, null, 0);
    const blob = new Blob([data], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "drawing.draw";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const loadInput = document.createElement("input");
  loadInput.type = "file"; loadInput.accept = ".draw,.json,application/json"; loadInput.style.display = "none";
  document.body.appendChild(loadInput);
  document.getElementById("load").onclick = () => loadInput.click();
  loadInput.addEventListener("change", () => {
    const file = loadInput.files[0]; loadInput.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        elements = data.elements || [];
        selectedIds.clear(); snapshot(); render();
      } catch (err) { alert("Couldn't read that file."); }
    };
    reader.readAsText(file);
  });

  // ---------- Context menu ----------
  const ctxmenu = document.createElement("div");
  ctxmenu.className = "ctxmenu";
  document.body.appendChild(ctxmenu);

  function buildCtxMenu(hasSel) {
    const item = (label, sc, fn, disabled) =>
      `<button data-fn="${fn}" ${disabled ? "disabled" : ""}><span>${label}</span><span class="sc">${sc || ""}</span></button>`;
    const div = `<div class="divider"></div>`;
    let html = "";
    if (hasSel) {
      html += item("Duplicate", "⌘D", "dup");
      html += item("Copy", "⌘C", "copy");
      html += item("Copy to PNG", "", "png");
      html += item("Delete", "⌫", "del");
      html += div;
      html += item("Bring to front", "⌘]", "front");
      html += item("Bring forward", "", "forward");
      html += item("Send backward", "", "backward");
      html += item("Send to back", "⌘[", "back");
      html += div;
      html += item("Group", "⌘G", "group", selectedIds.size < 2);
      html += item("Ungroup", "⌘⇧G", "ungroup");
    } else {
      html += item("Paste", "⌘V", "paste", clipboard.length === 0);
      html += item("Select all", "⌘A", "all");
      html += div;
      html += item("Zoom to fit", "⇧1", "fit");
      html += item("Reset zoom", "", "reset");
    }
    ctxmenu.innerHTML = html;
  }

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    const hit = elementAt(w.x, w.y);
    if (hit && !selectedIds.has(hit.id)) { selectedIds = expandToGroups(new Set([hit.id])); render(); updatePanel(); }
    buildCtxMenu(selectedIds.size > 0);
    ctxmenu.style.left = Math.min(e.clientX, innerWidth - 220) + "px";
    ctxmenu.style.top = Math.min(e.clientY, innerHeight - 320) + "px";
    ctxmenu.classList.add("show");
  });

  ctxmenu.addEventListener("click", (e) => {
    const btn = e.target.closest("button"); if (!btn || btn.disabled) return;
    const fn = btn.dataset.fn;
    const ops = {
      dup: duplicateSelection, copy: copySelection, png: copyToClipboardPNG, del: deleteSelection,
      front: () => reorder("front"), forward: () => reorder("forward"),
      backward: () => reorder("backward"), back: () => reorder("back"),
      group: groupSelection, ungroup: ungroupSelection,
      paste: pasteClipboard, all: () => { selectedIds = new Set(elements.map(el => el.id)); render(); updatePanel(); },
      fit: zoomToFit, reset: () => zoomAt(innerWidth / 2, innerHeight / 2, 1),
    };
    (ops[fn] || (() => {}))();
    hideCtxMenu();
  });
  function hideCtxMenu() { ctxmenu.classList.remove("show"); }
  window.addEventListener("pointerdown", (e) => { if (!ctxmenu.contains(e.target)) hideCtxMenu(); });

  // ---------- Persistence ----------
  function persist() { try { localStorage.setItem("drawtool", JSON.stringify(elements)); } catch (e) {} }
  setInterval(persist, 2000);
  window.addEventListener("beforeunload", persist);

  // ---------- Init ----------
  try {
    const saved = localStorage.getItem("drawtool");
    if (saved) elements = JSON.parse(saved);
  } catch (e) {}
  // warm image cache
  for (const el of elements) if (el.type === "image" && el.src) loadImage(el.src);

  setTool("select");
  snapshot();
  resize();
  updateZoomLabel();

  // Debug / automation hook
  window.__draw = {
    elements: () => elements,
    selected: () => [...selectedIds],
    view, style,
    getTool: () => tool,
    setTool,
    selectionHandles,
    group: groupSelection,
    ungroup: ungroupSelection,
    reorder,
    fit: zoomToFit,
    reset() { elements = []; selectedIds.clear(); view.x = 0; view.y = 0; view.scale = 1; snapshot(); updateZoomLabel(); render(); },
    clipboardSize: () => clipboard.length,
    addImageEl(w = 100, h = 80) {
      const el = { id: uid(), seed: newSeed(), type: "image", src: "data:,", x: 100, y: 100, w, h, opacity: 1, stroke: "#000", strokeWidth: 1, fill: "transparent" };
      elements.push(el); snapshot(); render(); return el.id;
    },
  };
})();
