/* SD-PDF Annotate — pen thickness & colour, Acrobat-style text highlighting (press and drag across
 * the words), a real eraser, signature management, and saving drawings/highlights into the PDF.
 * Loaded after the main app, zoom and edit-text modules; uses their globals.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const LS = { get: (k, d) => { try { const v = localStorage.getItem('sdpdf.' + k); return v === null ? d : v; } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem('sdpdf.' + k, v); } catch (e) {} } };

  // ---------- Pen / highlighter settings (remembered) ----------
  state.drawWidth = parseFloat(LS.get('penWidth', '0.35'));          // % of page width (0.35% ≈ 2pt on A4)
  state.drawColor = LS.get('penColor', state.drawColor || '#E1251B');
  state.highlightColor = LS.get('hlColor', 'rgba(253, 224, 71, 0.45)');
  const HL_COLORS = [['Yellow', 'rgba(253, 224, 71, 0.45)'], ['Green', 'rgba(74, 222, 128, 0.40)'], ['Blue', 'rgba(96, 165, 250, 0.40)'], ['Pink', 'rgba(244, 114, 182, 0.40)'], ['Orange', 'rgba(251, 146, 60, 0.42)']];
  const PEN_COLORS = ['#E1251B', '#111827', '#2563EB', '#059669', '#7C3AED', '#F59E0B'];
  const DEFAULT_W = 0.4;

  const css = document.createElement('style');
  css.textContent = `
    .annotation-layer svg.live-stroke polyline { stroke-width: var(--pen, 3px) !important; vector-effect: non-scaling-stroke; }
    .annotation-layer svg:not(.live-stroke) polyline { vector-effect: non-scaling-stroke; }
    .annotation-layer.pl-erase { pointer-events:auto; cursor: cell; }
    .annotation-layer.pl-hl-text { cursor: text; }
    .pl-hl-prev { position:absolute; pointer-events:none; border-radius:2px; mix-blend-mode:multiply; }
    #pl-pen-bar { position:fixed; z-index:40; background:#fff; border:1px solid #e2e8f0; border-radius:16px; box-shadow:0 8px 22px rgba(15,23,42,.14);
      padding:8px; display:flex; flex-direction:column; gap:8px; font:600 11px system-ui; color:#334155; width:172px; }
    #pl-pen-bar .row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
    #pl-pen-bar .sw { width:22px; height:22px; border-radius:999px; border:2px solid #fff; box-shadow:0 0 0 1px #cbd5e1; }
    #pl-pen-bar .sw.on { box-shadow:0 0 0 2px #0f172a; }
    #pl-pen-bar input[type=range] { width:100%; accent-color:#2563eb; }
    #pl-pen-bar .th { display:flex; gap:4px; }
    #pl-pen-bar .th button { flex:1; height:26px; border-radius:8px; border:1px solid #e2e8f0; display:flex; align-items:center; justify-content:center; }
    #pl-pen-bar .th button.on { border-color:#2563eb; background:#eff6ff; }
    .pl-erase-hit { outline: 2px dashed #ef4444; outline-offset: 1px; }
    /* The tool banner floats over the page instead of pushing it down, so the toolbar never jumps */
    header { position: relative; }
    #active-tool-banner { position: absolute; left: 0; right: 0; top: 100%; z-index: 26; box-shadow: 0 2px 6px rgba(0,0,0,.12); }
    #floating-quick-tools { top: 44px !important; }
    #pl-pen-bar.strip { width:auto; flex-direction:row; flex-wrap:wrap; align-items:center; padding:6px 10px; gap:8px; }
    #pl-pen-bar.strip .lbl, #pl-pen-bar.strip .help { display:none; }
    #pl-pen-bar.strip .th { flex:1; min-width:140px; max-width:260px; }
    #pl-pen-bar.strip input[type=range] { width:auto; flex:1; min-width:120px; }
    @media (max-width: 700px) {
      #pl-pen-bar { left:8px !important; right:8px; top:auto !important; bottom:64px; width:auto; flex-direction:row; flex-wrap:wrap; align-items:center; padding:6px 8px; gap:6px; }
      #pl-pen-bar .lbl, #pl-pen-bar .help { display:none; }
      #pl-pen-bar .th { flex:1; min-width:120px; }
      #pl-pen-bar input[type=range] { width:100%; order:9; }
    }
  `;
  document.head.appendChild(css);

  // ---------- Helpers ----------
  const pageIndexOf = (el) => { const w = el.closest('[id^="pdf-page-wrap-"]'); return w ? +w.id.replace('pdf-page-wrap-', '') : -1; };
  const layers = () => Array.from(document.querySelectorAll('#pdf-pages-container .annotation-layer'));
  function parseColor(c) {
    const m = String(c).match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/i);
    if (m) return { r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255, a: m[4] != null ? +m[4] : 1 };
    const h = String(c || '#000').replace('#', '');
    return { r: parseInt(h.slice(0, 2), 16) / 255 || 0, g: parseInt(h.slice(2, 4), 16) / 255 || 0, b: parseInt(h.slice(4, 6), 16) / 255 || 0, a: 1 };
  }

  // Stroke widths follow the page size (so they zoom correctly and match the saved PDF)
  function styleLayer(layer) {
    const doc = getActiveDoc(), pIdx = pageIndexOf(layer);
    const page = doc && doc.pages[pIdx];
    const W = layer.clientWidth || 1;
    layer.style.setProperty('--pen', Math.max(1, (state.drawWidth / 100) * W) + 'px');
    if (!page) return;
    const strokes = (page.annotations || []).filter(a => a.type === 'stroke');
    const svg = layer.querySelector('svg:not(.live-stroke)');
    if (svg) svg.querySelectorAll('polyline').forEach((pl, i) => { const st = strokes[i]; if (st) pl.style.strokeWidth = Math.max(1, ((st.width || DEFAULT_W) / 100) * W) + 'px'; });
    layer.classList.toggle('pl-erase', state.cursorTool === 'erase');
  }
  const ro = new ResizeObserver(entries => entries.forEach(e => styleLayer(e.target)));
  function styleAll() { layers().forEach(l => { styleLayer(l); if (!l.dataset.plRo) { l.dataset.plRo = '1'; ro.observe(l); } }); }

  // New strokes get the chosen thickness
  document.addEventListener('pointerdown', (ev) => {
    if (state.cursorTool !== 'draw') return;
    const layer = ev.target.closest && ev.target.closest('.annotation-layer'); if (!layer) return;
    setTimeout(() => {
      const page = getActiveDoc().pages[pageIndexOf(layer)];
      const st = page && (page.annotations || []).filter(a => a.type === 'stroke').pop();
      if (st && st.width == null) st.width = state.drawWidth;
    }, 0);
  });

  // ---------------------------------------------------------------------------
  // Highlight: press and drag across the words (falls back to a box over pictures)
  // ---------------------------------------------------------------------------
  function linesOf(model) {
    if (model._lines) return model._lines;
    const L = [];
    model.blocks.forEach(b => b.lines.forEach(l => L.push({ x: l.x, right: l.right, top: l.base - l.size * 0.88, bottom: l.base + l.size * 0.26, base: l.base, size: l.size, len: Math.max(1, l.text.length), text: l.text })));
    L.sort((a, b) => (Math.abs(a.base - b.base) < Math.min(a.size, b.size) * 0.4 ? a.x - b.x : a.base - b.base));
    model._lines = L; return L;
  }
  function hitLine(lines, x, y, strict) {
    let best = -1, bd = 1e9;
    lines.forEach((l, i) => {
      const inY = y >= l.top - 2 && y <= l.bottom + 2, inX = x >= l.x - 8 && x <= l.right + 8;
      if (strict) { if (inY && inX) { const d = Math.abs(y - (l.top + l.bottom) / 2); if (d < bd) { bd = d; best = i; } } return; }
      const dy = inY ? 0 : Math.min(Math.abs(y - l.top), Math.abs(y - l.bottom));
      const dx = x < l.x ? l.x - x : x > l.right ? x - l.right : 0;
      const d = dy * 3 + dx * 0.2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const charAt = (l, x) => Math.max(0, Math.min(l.len, Math.round((x - l.x) / Math.max(1, l.right - l.x) * l.len)));
  const xOf = (l, c) => l.x + (l.right - l.x) * c / l.len;

  let hl = null;
  document.addEventListener('pointerdown', (ev) => {
    if (state.cursorTool !== 'highlight' || ev.button > 0) return;
    const layer = ev.target.closest && ev.target.closest('.annotation-layer'); if (!layer) return;
    const doc = getActiveDoc(), pIdx = pageIndexOf(layer);
    const model = window.sdpdfModelCached && window.sdpdfModelCached(doc, pIdx);
    if (!model) return;                                            // no text info: original box highlight
    const r = layer.getBoundingClientRect(), k = r.width / model.w;
    const x = (ev.clientX - r.left) / k, y = (ev.clientY - r.top) / (r.height / model.h);
    const lines = linesOf(model);
    const li = hitLine(lines, x, y, true);
    if (li < 0) return;                                            // started on a picture / empty area: box highlight
    ev.stopImmediatePropagation(); ev.preventDefault();
    try { layer.setPointerCapture(ev.pointerId); } catch (e) {}
    hl = { layer, doc, pIdx, model, lines, a: { li, c: charAt(lines[li], x) }, b: null, prev: [] };
    hl.b = hl.a;
    drawHl();
  }, true);
  document.addEventListener('pointermove', (ev) => {
    if (!hl) return;
    ev.preventDefault();
    const r = hl.layer.getBoundingClientRect();
    const x = (ev.clientX - r.left) / (r.width / hl.model.w), y = (ev.clientY - r.top) / (r.height / hl.model.h);
    const li = hitLine(hl.lines, x, y, false);
    if (li >= 0) { hl.b = { li, c: charAt(hl.lines[li], x) }; drawHl(); }
  }, true);
  function hlRects() {
    let a = hl.a, b = hl.b;
    if (b.li < a.li || (b.li === a.li && b.c < a.c)) [a, b] = [b, a];
    const out = [];
    for (let i = a.li; i <= b.li; i++) {
      const l = hl.lines[i];
      const x0 = i === a.li ? xOf(l, a.c) : l.x, x1 = i === b.li ? xOf(l, b.c) : l.right;
      if (x1 - x0 > 0.8) out.push({ x: x0, right: x1, top: l.top, bottom: l.bottom });
    }
    return out;
  }
  function drawHl() {
    hl.prev.forEach(e => e.remove()); hl.prev = [];
    const { model, layer } = hl;
    for (const r of hlRects()) {
      const d = document.createElement('div');
      d.className = 'pl-hl-prev';
      d.style.cssText = `left:${r.x / model.w * 100}%;top:${r.top / model.h * 100}%;width:${(r.right - r.x) / model.w * 100}%;height:${(r.bottom - r.top) / model.h * 100}%;background:${state.highlightColor}`;
      layer.appendChild(d); hl.prev.push(d);
    }
  }
  // hlRects uses the module-level hl; make it work after hl is cleared
  const _hlRects = hlRects;
  function hlRectsFor(h) { const saved = hl; hl = h; const r = _hlRects(); hl = saved; return r; }
  document.addEventListener('pointerup', (ev) => {
    if (!hl) return;
    const h = hl; const rects = hlRectsFor(h); hl = null;
    try { h.layer.releasePointerCapture(ev.pointerId); } catch (e) {}
    h.prev.forEach(e => e.remove());
    const page = h.doc.pages[h.pIdx];
    let rs = rects;
    if (!rs.length) {
      // simple tap: highlight the whole word under the finger
      const l = h.lines[h.a.li], t = l.text || '';
      let s0 = Math.min(h.a.c, t.length), e0 = s0;
      while (s0 > 0 && !/\s/.test(t[s0 - 1])) s0--;
      while (e0 < t.length && !/\s/.test(t[e0])) e0++;
      if (e0 <= s0) { s0 = Math.max(0, h.a.c - 3); e0 = Math.min(l.len, h.a.c + 3); }
      rs = [{ x: xOf(l, s0), right: xOf(l, e0), top: l.top, bottom: l.bottom }];
    }
    const group = 'hl' + Date.now().toString(36);
    rs.forEach(r => page.annotations.push({ id: group + Math.random().toString(36).slice(2, 6), group, type: 'highlight', x: r.x / h.model.w * 100, y: r.top / h.model.h * 100, w: (r.right - r.x) / h.model.w * 100, h: (r.bottom - r.top) / h.model.h * 100, color: state.highlightColor }));
    schedulePersist(); renderPages();
  }, true);
  document.addEventListener('pointercancel', () => { if (hl) { hl.prev.forEach(e => e.remove()); hl = null; } }, true);

  // Load the text layout of visible pages while Highlight is on
  function prefetchModels() {
    if (state.cursorTool !== 'highlight' || !window.sdpdfPageModel) return;
    const doc = getActiveDoc();
    layers().forEach(l => { const i = pageIndexOf(l); if (i >= 0) window.sdpdfPageModel(doc, i).catch(() => {}); l.classList.add('pl-hl-text'); });
  }

  // ---------------------------------------------------------------------------
  // Eraser: tap or drag over highlights, drawings, notes, signatures, redaction marks
  // ---------------------------------------------------------------------------
  function distSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  // Eraser radius in screen pixels (stays the same size on screen at any zoom, so zooming in = finer erasing)
  state.eraserR = parseFloat(LS.get('eraserR', '6'));
  const uidA = () => 'er' + Math.random().toString(36).slice(2, 9);

  function eraseAt(layer, page, clientX, clientY) {
    const r = layer.getBoundingClientRect();
    const px = clientX - r.left, py = clientY - r.top, W = r.width, H = r.height, R = state.eraserR;
    let changed = 0;
    const out = [];
    for (const a of (page.annotations || [])) {
      // ---- drawn lines: cut out only the part under the eraser
      if (a.type === 'stroke' && a.points && a.points.length) {
        const half = ((a.width || DEFAULT_W) / 100) * W / 2;
        const rr = R + half;
        const pts = a.points.map(p => [p.x / 100 * W, p.y / 100 * H]);
        let near = false;
        for (let i = 0; i < pts.length && !near; i++) {
          const b = pts[i + 1] || pts[i];
          near = distSeg(px, py, pts[i][0], pts[i][1], b[0], b[1]) < rr;
        }
        if (!near) { out.push(a); continue; }
        // add points only on the segments near the eraser, so the cut is exact
        const dense = [];
        const step = Math.max(0.75, R / 4);
        for (let i = 0; i < pts.length; i++) {
          dense.push(pts[i]);
          const b = pts[i + 1]; if (!b) break;
          if (distSeg(px, py, pts[i][0], pts[i][1], b[0], b[1]) > rr * 2.5) continue;
          // add extra points only in the short stretch around the eraser
          const dx = b[0] - pts[i][0], dy = b[1] - pts[i][1], d = Math.hypot(dx, dy);
          if (d < step * 2) continue;
          const t0 = ((px - pts[i][0]) * dx + (py - pts[i][1]) * dy) / (d * d), win = (rr * 2.5) / d;
          const ta = Math.max(0, t0 - win), tb = Math.min(1, t0 + win), dt = step / d;
          for (let t = Math.max(dt, Math.ceil(ta / dt) * dt); t < Math.min(1, tb); t += dt) dense.push([pts[i][0] + dx * t, pts[i][1] + dy * t]);
        }
        const segs = []; let seg = [];
        for (const q of dense) {
          if (Math.hypot(q[0] - px, q[1] - py) < rr) { if (seg.length) segs.push(seg); seg = []; }
          else seg.push(q);
        }
        if (seg.length) segs.push(seg);
        segs.filter(sg => sg.length >= 2).forEach(sg => out.push({ ...a, id: uidA(), points: sg.map(q => ({ x: q[0] / W * 100, y: q[1] / H * 100 })) }));
        changed++;
        continue;
      }
      // ---- highlights: remove only the slice under the eraser
      if (a.type === 'highlight' && a.w != null) {
        const x0 = a.x / 100 * W, x1 = (a.x + a.w) / 100 * W, y0 = a.y / 100 * H, y1 = (a.y + a.h) / 100 * H;
        const cx = Math.max(x0, Math.min(px, x1)), cy = Math.max(y0, Math.min(py, y1));
        if (Math.hypot(px - cx, py - cy) >= R) { out.push(a); continue; }
        const cutL = px - R, cutR = px + R;
        if (cutL - x0 > 1) out.push({ ...a, id: uidA(), w: (cutL - x0) / W * 100 });
        if (x1 - cutR > 1) out.push({ ...a, id: uidA(), x: cutR / W * 100, w: (x1 - cutR) / W * 100 });
        changed++;
        continue;
      }
      // ---- objects (redaction marks, notes, signatures): removed only when tapped exactly on them
      let hit = false;
      if (a.type === 'redact' && !a.applied && a.w != null) {
        hit = px >= a.x / 100 * W && px <= (a.x + a.w) / 100 * W && py >= a.y / 100 * H && py <= (a.y + a.h) / 100 * H;
      } else if (a.type === 'text' || a.type === 'sign') {
        const el = elementAtAnnotation(layer, a);
        if (el) { const b = el.getBoundingClientRect(); hit = clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom; }
      }
      if (hit) changed++; else out.push(a);
    }
    page.annotations = out;
    // text added with Edit Text: removed only when tapped exactly on it
    if (page.textEdits && page.textEdits.length) {
      const before = page.textEdits.length;
      page.textEdits = page.textEdits.filter(e => {
        if (!e.isNew) return true;
        const el = layer.parentElement && layer.parentElement.querySelector(`.pl-te-text[data-edit="${e.id}"]`);
        if (!el) return true;
        const b = el.getBoundingClientRect();
        return !(clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom);
      });
      changed += before - page.textEdits.length;
    }
    return changed;
  }
  // Placed notes/signatures are positioned by their top-left corner; find their element on screen
  function elementAtAnnotation(layer, a) {
    const items = Array.from(layer.querySelectorAll('.placed-item'));
    return items.find(el => Math.abs(parseFloat(el.style.left) - a.x) < 0.01 && Math.abs(parseFloat(el.style.top) - a.y) < 0.01) || null;
  }

  // Eraser circle that follows the finger / mouse
  function eraserCursor(x, y, show) {
    let c = $('pl-eraser-cursor');
    if (!c) {
      c = document.createElement('div'); c.id = 'pl-eraser-cursor';
      c.style.cssText = 'position:fixed;z-index:60;pointer-events:none;border:1.5px solid #ef4444;background:rgba(239,68,68,.12);border-radius:999px;transform:translate(-50%,-50%);display:none';
      document.body.appendChild(c);
    }
    const d = state.eraserR * 2;
    c.style.width = c.style.height = d + 'px';
    c.style.left = x + 'px'; c.style.top = y + 'px';
    c.style.display = show ? 'block' : 'none';
  }
  document.addEventListener('pointermove', (ev) => {
    if (state.cursorTool !== 'erase') { const c = $('pl-eraser-cursor'); if (c) c.style.display = 'none'; return; }
    const over = ev.target.closest && ev.target.closest('.annotation-layer');
    eraserCursor(ev.clientX, ev.clientY, !!over || !!erasing);
  }, true);

  let erasing = null;
  document.addEventListener('pointerdown', (ev) => {
    if (state.cursorTool !== 'erase') return;
    const layer = ev.target.closest && ev.target.closest('.annotation-layer'); if (!layer) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    const page = getActiveDoc().pages[pageIndexOf(layer)]; if (!page) return;
    try { layer.setPointerCapture(ev.pointerId); } catch (e) {}
    erasing = { layer, page, n: eraseAt(layer, page, ev.clientX, ev.clientY) };
    eraserCursor(ev.clientX, ev.clientY, true);
    if (erasing.n) liveHide(layer, page);
  }, true);
  document.addEventListener('pointermove', (ev) => {
    if (!erasing) return; ev.preventDefault();
    const n = eraseAt(erasing.layer, erasing.page, ev.clientX, ev.clientY);
    if (n) { erasing.n += n; liveHide(erasing.layer, erasing.page); }
  }, true);
  document.addEventListener('pointerup', (ev) => {
    if (!erasing) return;
    const n = erasing.n; erasing = null;
    if (ev.pointerType !== 'mouse') eraserCursor(0, 0, false);
    if (n) { schedulePersist(); if (state.leftDrawer === 'thumbnails') renderLeftDrawer(); }
  }, true);
  // Redraw just this page's drawings / highlights / marks in place (no page re-render, no flicker)
  let rafPending = false;
  function liveHide(layer, page) {
    if (rafPending) return; rafPending = true;
    requestAnimationFrame(() => { rafPending = false; redrawMarks(layer, page); });
  }
  function redrawMarks(layer, page) {
    const ann = page.annotations || [];
    // drawings
    layer.querySelectorAll('svg:not(.live-stroke)').forEach(e => e.remove());
    const strokes = ann.filter(a => a.type === 'stroke');
    if (strokes.length) {
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('class', 'absolute inset-0 w-full h-full pointer-events-none');
      strokes.forEach(st => {
        const pl = document.createElementNS(NS, 'polyline');
        pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', st.color || '#E1251B');
        pl.setAttribute('stroke-linecap', 'round'); pl.setAttribute('stroke-linejoin', 'round');
        pl.setAttribute('points', st.points.map(p => p.x + ',' + p.y).join(' '));
        svg.appendChild(pl);
      });
      layer.prepend(svg);
    }
    // highlights and unapplied redaction marks
    layer.querySelectorAll('.pl-mark, div.absolute.rounded-xs.pointer-events-none, .redact-preview').forEach(e => { if (!e.classList.contains('pl-hl-prev')) e.remove(); });
    ann.forEach(a => {
      if (a.type === 'highlight') {
        const d = document.createElement('div');
        d.className = 'pl-mark absolute rounded-xs pointer-events-none';
        d.style.cssText = `left:${a.x}%;top:${a.y}%;width:${a.w}%;height:${a.h}%;background:${a.color || 'rgba(253, 224, 71, 0.45)'}`;
        layer.appendChild(d);
      } else if (a.type === 'redact' && !a.applied) {
        const d = document.createElement('div');
        d.className = 'pl-mark absolute redact-preview flex items-center justify-center';
        d.style.cssText = `left:${a.x}%;top:${a.y}%;width:${a.w}%;height:${a.h}%`;
        d.innerHTML = '<span class="text-[9px] font-bold uppercase text-rose-700 bg-white/80 px-1 rounded">Redact</span>';
        layer.appendChild(d);
      }
    });
    // notes / signatures that were erased
    layer.querySelectorAll('.placed-item').forEach(el => {
      const keep = ann.some(a => (a.type === 'text' || a.type === 'sign') && Math.abs(parseFloat(el.style.left) - a.x) < 0.01 && Math.abs(parseFloat(el.style.top) - a.y) < 0.01);
      if (!keep) el.remove();
    });
    // added text (Edit Text) that was erased
    const host = layer.parentElement;
    if (host) host.querySelectorAll('.pl-te-text').forEach(el => { if (!(page.textEdits || []).some(e => e.id === el.dataset.edit)) el.remove(); });
    styleLayer(layer);
  }

  // ---------------------------------------------------------------------------
  // Quick tool buttons: add a real Eraser, make Redact's icon clear
  // ---------------------------------------------------------------------------
  function setupButtons() {
    const bar = $('floating-quick-tools'); if (!bar || $('pl-btn-erase')) return;
    const redact = bar.querySelector('[data-cursor="redact"]');
    if (redact) { redact.title = 'Redact: permanently black out private text (marks, then Apply)'; redact.innerHTML = '<i data-lucide="square-slash" class="w-4 h-4"></i>'; }
    const draw = bar.querySelector('[data-cursor="draw"]');
    const hlb = bar.querySelector('[data-cursor="highlight"]');
    if (hlb) hlb.title = 'Highlight: press and drag across the words';
    if (draw) draw.title = 'Draw: freehand pen (choose colour & thickness)';
    const b = document.createElement('button');
    b.id = 'pl-btn-erase'; b.dataset.cursor = 'erase'; b.title = 'Eraser: tap or drag over a highlight, drawing, note or signature';
    b.className = 'quick-tool-btn p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition';
    b.innerHTML = '<i data-lucide="eraser" class="w-4 h-4"></i>';
    b.addEventListener('click', () => { state.cursorTool = state.cursorTool === 'erase' ? 'select' : 'erase'; renderReaderHeader(); renderQuickTools(); renderPages(); });
    if (draw) draw.after(b); else bar.prepend(b);
    icons();
  }

  // ---------------------------------------------------------------------------
  // Floating pen bar (colour + thickness) for Draw and Highlight
  // ---------------------------------------------------------------------------
  function penBar() {
    let el = $('pl-pen-bar');
    const tool = state.cursorTool;
    if (tool !== 'draw' && tool !== 'highlight' && tool !== 'erase') { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'pl-pen-bar'; document.body.appendChild(el); }
    if (tool === 'draw') {
      const presets = [['Thin', 0.15], ['Medium', 0.35], ['Thick', 0.7], ['Marker', 1.4]];
      el.innerHTML = `<div class="lbl">Pen colour</div><div class="row">${PEN_COLORS.map(c => `<button class="sw ${c.toLowerCase() === String(state.drawColor).toLowerCase() ? 'on' : ''}" data-pc="${c}" style="background:${c}"></button>`).join('')}<input type="color" data-pcc value="${/^#/.test(state.drawColor) ? state.drawColor : '#e1251b'}" title="Any colour" style="width:24px;height:24px;border:0;padding:0;background:none"></div>
        <div style="display:flex;justify-content:space-between;gap:6px"><span class="lbl">Thickness</span><span id="pl-pen-pt">${(state.drawWidth * 5.95).toFixed(1)} pt</span></div>
        <div class="th">${presets.map(([n, w]) => `<button data-pw="${w}" title="${n}" class="${Math.abs(state.drawWidth - w) < 0.01 ? 'on' : ''}"><span style="display:block;width:70%;height:${Math.max(1, w * 4)}px;border-radius:9px;background:${state.drawColor}"></span></button>`).join('')}</div>
        <input type="range" min="0.08" max="2.5" step="0.01" value="${state.drawWidth}" data-pwr title="Thickness">`;
    } else if (tool === 'erase') {
      const sizes = [['Fine', 3], ['Small', 6], ['Medium', 12], ['Large', 24]];
      el.innerHTML = `<div class="lbl">Eraser size</div><div class="th">${sizes.map(([n, r]) => `<button data-er="${r}" title="${n}" class="${state.eraserR === r ? 'on' : ''}"><span style="display:block;width:${Math.min(20, r * 2)}px;height:${Math.min(20, r * 2)}px;border-radius:99px;border:1.5px solid #ef4444;background:rgba(239,68,68,.15)"></span></button>`).join('')}</div>
        <div class="help" style="font-weight:500;color:#64748b;line-height:1.35">Rub over any part of a line or highlight to erase just that part. Zoom in for very fine erasing.</div>`;
    } else {
      el.innerHTML = `<div class="lbl">Highlight colour</div><div class="row">${HL_COLORS.map(([n, c]) => `<button class="sw ${c === state.highlightColor ? 'on' : ''}" title="${n}" data-hc="${c}" style="background:${c.replace(/[\d.]+\)$/, '1)')}"></button>`).join('')}</div>
        <div class="help" style="font-weight:500;color:#64748b;line-height:1.35">Press and drag across the words. Tap a word to highlight it. Use the Eraser to rub out any part of a highlight.</div>`;
    }
    el.querySelectorAll('[data-pc]').forEach(b => b.onclick = () => { state.drawColor = b.dataset.pc; LS.set('penColor', state.drawColor); penBar(); });
    const pcc = el.querySelector('[data-pcc]'); if (pcc) pcc.oninput = (e) => { state.drawColor = e.target.value; LS.set('penColor', state.drawColor); };
    if (pcc) pcc.onchange = () => penBar();
    el.querySelectorAll('[data-pw]').forEach(b => b.onclick = () => { state.drawWidth = +b.dataset.pw; LS.set('penWidth', state.drawWidth); penBar(); styleAll(); });
    const rng = el.querySelector('[data-pwr]'); if (rng) rng.oninput = (e) => { state.drawWidth = +e.target.value; LS.set('penWidth', state.drawWidth); $('pl-pen-pt').textContent = (state.drawWidth * 5.95).toFixed(1) + ' pt'; styleAll(); };
    if (rng) rng.onchange = () => penBar();
    el.querySelectorAll('[data-er]').forEach(b => b.onclick = () => { state.eraserR = +b.dataset.er; LS.set('eraserR', state.eraserR); penBar(); });
    el.querySelectorAll('[data-hc]').forEach(b => b.onclick = () => { state.highlightColor = b.dataset.hc; LS.set('hlColor', state.highlightColor); penBar(); });
    placeBar();
  }
  // Put the colour / thickness bar where it can't cover the words you're marking: in the grey margin
  // beside the page (right side first — the tools usually sit on the left), or, when neither margin is
  // wide enough, as a slim strip along the bottom of the page area (as on phones).
  function placeBar() {
    const el = $('pl-pen-bar'); if (!el) return;
    if (window.innerWidth <= 700) { el.classList.remove('strip'); el.style.left = el.style.top = el.style.right = el.style.bottom = ''; return; }
    const vp = $('pdf-viewport'); if (!vp) return;
    const vr = vp.getBoundingClientRect();
    const card = [...document.querySelectorAll('#pdf-pages-container .pdf-page-card')].find(c => { const r = c.getBoundingClientRect(); return r.bottom > vr.top && r.top < vr.bottom; });
    const cr = card ? card.getBoundingClientRect() : vr;
    const W = el.offsetWidth || 172, need = W + 20;
    // the orange "Highlight / Draw …  Done" banner floats over the top of the page area: start below it
    const ban = $('active-tool-banner'), br = ban && ban.offsetParent ? ban.getBoundingClientRect() : null;
    const topY = Math.max(vr.top + 12, br && br.height ? br.bottom + 10 : 0);
    const qt = $('floating-quick-tools'), qr = qt && !document.documentElement.classList.contains('qt-docked') ? qt.getBoundingClientRect() : null;
    const rightGap = (vr.right - 16) - cr.right;                       // 16: scrollbar
    const leftStart = Math.max(vr.left, qr && qr.right < cr.left ? qr.right : vr.left);
    const leftGap = cr.left - leftStart;
    el.style.right = el.style.bottom = '';
    if (rightGap >= need) {
      el.classList.remove('strip');
      el.style.left = Math.round(cr.right + (rightGap - W) / 2) + 'px';
      el.style.top = Math.round(topY) + 'px';
    } else if (leftGap >= need) {
      el.classList.remove('strip');
      el.style.left = Math.round(leftStart + (leftGap - W) / 2) + 'px';
      el.style.top = Math.round(Math.max(topY, qr && qr.right >= leftStart - 1 && qr.left < leftStart ? qr.top : topY)) + 'px';
    } else {
      el.classList.add('strip');
      el.style.left = Math.round(vr.left + 8) + 'px';
      el.style.right = Math.round(window.innerWidth - vr.right + 24) + 'px';
      el.style.top = 'auto';
      el.style.bottom = Math.round(window.innerHeight - vr.bottom + 12) + 'px';
    }
  }
  window.addEventListener('resize', placeBar);
  // zoom, side panels and the docked/floating tools change the margins without a window resize
  try {
    let rafP = 0; const again = () => { if (rafP) return; rafP = requestAnimationFrame(() => { rafP = 0; placeBar(); }); };
    const ro2 = new ResizeObserver(again);
    const watch = () => { const vp = $('pdf-viewport'), pc = $('pdf-pages-container'); if (vp) ro2.observe(vp); if (pc) ro2.observe(pc); };
    watch(); document.addEventListener('DOMContentLoaded', watch);
    document.addEventListener('scroll', (e) => { if (e.target && e.target.id === 'pdf-viewport' && $('pl-pen-bar')) again(); }, true);
  } catch (e) {}

  // ---------------------------------------------------------------------------
  // Signatures: open the signature panel from the pen tool, allow deleting saved ones
  // ---------------------------------------------------------------------------
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('.quick-tool-btn[data-cursor="sign"]');
    if (!b) return;
    setTimeout(() => { if (state.cursorTool === 'sign' && state.activePanel !== 'sign') { state.activePanel = 'sign'; renderReaderHeader(); renderToolPanel(); } }, 0);
  });
  // Tapping the tool that is already on turns it off (back to the pointer)
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest && ev.target.closest('.quick-tool-btn[data-cursor]');
    if (!btn) return;
    const tool = btn.dataset.cursor;
    if (tool === 'text' || tool === 'erase' || tool === 'select') return;   // these handle their own toggling
    if (state.cursorTool === tool) {
      ev.stopImmediatePropagation(); ev.preventDefault();
      state.cursorTool = 'select';
      renderReaderHeader(); renderQuickTools(); renderPages();
    }
  }, true);

  // The Edit panel no longer repeats the toolbar's tools (which made one tool look selected twice).
  const TOOL_GUIDE = [
    ['select', 'mouse-pointer-2', 'Pointer', 'Scroll, select, tap links and form fields'],
    ['text', 'type', 'Edit / Add Text', 'Tap text to change it, or empty space to type'],
    ['highlight', 'highlighter', 'Highlight', 'Drag across words; pick the colour in the box'],
    ['draw', 'pencil', 'Draw', 'Freehand pen; colour and thickness in the box'],
    ['erase', 'eraser', 'Eraser', 'Rub out any part of a drawing or highlight'],
    ['comment', 'message-square-plus', 'Comment', 'Tap the page to add a note'],
    ['sign', 'pen-tool', 'Sign', 'Place your signature'],
    ['redact', 'square-slash', 'Redact', 'Black out private text permanently']
  ];
  function pickTool(tool) {
    // On phones the panel covers the page: close it so the tool can be used straight away
    if (window.innerWidth < 768 && state.activePanel) { state.activePanel = null; renderReaderHeader(); renderToolPanel(); }
    const btn = document.querySelector(`.quick-tool-btn[data-cursor="${tool}"]`);
    if (state.cursorTool === tool) return;
    if (btn) btn.click(); else { state.cursorTool = tool; renderReaderHeader(); renderQuickTools(); renderPages(); }
  }

  const prevPanel = renderToolPanel;
  renderToolPanel = function () {
    prevPanel.apply(this, arguments);
    if (state.activePanel === 'edit') {
      const body = $('tool-panel-body'); if (!body) return;
      const doc = getActiveDoc();
      body.innerHTML = `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">All editing tools are in the <b>toolbar on the left of the page</b>. The tool that is on is shown in blue there. Tap it again to turn it off.</div>
        <div class="space-y-1">${TOOL_GUIDE.map(([t, ic, n, d]) => `<button data-guide="${t}" class="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-slate-100 text-left"><span class="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0"><i data-lucide="${ic}" class="w-4 h-4"></i></span><span class="min-w-0"><span class="block font-semibold text-xs text-slate-900">${n}</span><span class="block text-[11px] text-slate-500">${d}</span></span></button>`).join('')}</div>
        <button id="pl-clear-page" class="w-full py-2 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-semibold">Clear all marks on page ${state.currentPage + 1}</button>`;
      body.querySelectorAll('[data-guide]').forEach(b => b.onclick = () => pickTool(b.dataset.guide));
      $('pl-clear-page').onclick = () => {
        const pg = doc.pages[state.currentPage]; if (!pg) return;
        if (!(pg.annotations || []).length) { showToast('No marks on this page'); return; }
        if (!confirm(`Remove all highlights, drawings, notes and signatures on page ${state.currentPage + 1}?`)) return;
        pg.annotations = []; schedulePersist(); renderPages(); showToast('Page marks cleared');
      };
      icons();
      return;
    }
    if (state.activePanel !== 'sign') return;
    const list = $('saved-sigs-list'); if (!list) return;
    const body = $('tool-panel-body');
    if (body && !body.querySelector('.pl-sig-help')) {
      const help = document.createElement('div');
      help.className = 'pl-sig-help p-3 rounded-xl bg-purple-50 border border-purple-200 text-xs text-purple-900 leading-relaxed';
      help.innerHTML = '<b>How to sign:</b> 1) Tap <b>Draw / Create New Signature</b> and draw or type yours. 2) Tap your signature in the list to make it Active. 3) Tap on the page where it should go. To remove a placed signature, use the <b>Eraser</b>. Delete saved signatures with ✕.';
      body.prepend(help);
    }
    Array.from(list.children).forEach((card, i) => {
      const sig = state.savedSignatures[i]; if (!sig || card.querySelector('.pl-sig-del')) return;
      const x = document.createElement('button');
      x.className = 'pl-sig-del ml-2 w-7 h-7 rounded-full hover:bg-rose-100 text-rose-600 font-bold';
      x.title = 'Delete this saved signature'; x.textContent = '✕';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        state.savedSignatures = state.savedSignatures.filter(s => s.id !== sig.id);
        if (state.selectedSignatureId === sig.id) state.selectedSignatureId = state.savedSignatures[0] ? state.savedSignatures[0].id : null;
        schedulePersist(); renderToolPanel(); showToast('Signature deleted');
      });
      card.appendChild(x);
    });
  };

  // ---------------------------------------------------------------------------
  // Banner text and re-render hooks
  // ---------------------------------------------------------------------------
  const prevHeader = renderReaderHeader;
  renderReaderHeader = function () {
    prevHeader.apply(this, arguments);
    const t = $('active-tool-banner-text'); if (!t) return;
    const map = {
      draw: 'Draw: drag to draw · choose colour and thickness in the pen box',
      highlight: 'Highlight: press and drag across the words · tap a word to highlight it',
      erase: 'Eraser: rub over the part of a line or highlight you want to remove · tap a note or signature to delete it',
      redact: 'Redact: drag a box over private text, then tap Apply to black it out permanently',
      sign: 'Sign: tap on the page to place your active signature'
    };
    if (map[state.cursorTool]) t.textContent = map[state.cursorTool];
  };
  const prevQuick = renderQuickTools;
  renderQuickTools = function () { prevQuick.apply(this, arguments); setupButtons(); penBar(); };
  const prevPages = renderPages;
  renderPages = function () {
    prevPages.apply(this, arguments);
    styleAll(); prefetchModels(); penBar();
    if (state.cursorTool === 'erase') layers().forEach(l => l.classList.add('pl-erase'));
  };

  // ---------------------------------------------------------------------------
  // Saving: write drawings (with their thickness) and highlights (with their colour) into the PDF
  // ---------------------------------------------------------------------------
  const isVec = (a) => a.type === 'stroke' || a.type === 'highlight';
  function stripDoc(doc) {
    return { ...doc, pages: doc.pages.map(p => ({ ...p, annotations: (p.annotations || []).filter(a => !isVec(a)) })) };
  }
  const prevBuild = buildRealPdfBytes;
  buildRealPdfBytes = async function (doc, options) {
    const has = doc.pages.some(p => (p.annotations || []).some(isVec));
    if (!has) return prevBuild.apply(this, arguments);
    const bytes = await prevBuild.call(this, stripDoc(doc), options);
    const lib = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = lib.getPages();
    doc.pages.forEach((p, i) => {
      const pg = pages[i]; if (!pg) return;
      const { width: pw, height: ph } = pg.getSize();
      for (const a of (p.annotations || [])) {
        if (a.type === 'highlight') {
          const c = parseColor(a.color || 'rgba(253,224,71,0.45)');
          pg.drawRectangle({ x: a.x / 100 * pw, y: ph - (a.y + a.h) / 100 * ph, width: a.w / 100 * pw, height: a.h / 100 * ph, color: PDFLib.rgb(c.r, c.g, c.b), opacity: a.mark ? Math.min(1, c.a) : Math.min(0.6, Math.max(0.3, c.a)), blendMode: PDFLib.BlendMode && PDFLib.BlendMode.Multiply });
        } else if (a.type === 'stroke' && a.points && a.points.length) {
          const c = parseColor(a.color || '#E1251B');
          const pts = a.points.length === 1 ? [a.points[0], { x: a.points[0].x + 0.01, y: a.points[0].y }] : a.points;
          const d = pts.map((pt, k) => `${k ? 'L' : 'M'}${(pt.x / 100 * pw).toFixed(2)} ${(pt.y / 100 * ph).toFixed(2)}`).join(' ');
          pg.drawSvgPath(d, { x: 0, y: ph, borderColor: PDFLib.rgb(c.r, c.g, c.b), borderWidth: Math.max(0.3, (a.width || DEFAULT_W) / 100 * pw), borderLineCap: PDFLib.LineCapStyle && PDFLib.LineCapStyle.Round });
        }
      }
    });
    return await lib.save({ useObjectStreams: true });
  };

  // Image exports (PNG/JPG, OCR): draw strokes with their real thickness and highlights with their colour
  const prevRaster = renderPageToOffscreenCanvas;
  renderPageToOffscreenCanvas = async function (doc, page, pageIndex, scale) {
    const vec = (page.annotations || []).filter(isVec);
    if (!vec.length) return prevRaster.apply(this, arguments);
    const canvas = await prevRaster.call(this, doc, { ...page, annotations: (page.annotations || []).filter(a => !isVec(a)) }, pageIndex, scale);
    const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
    for (const a of vec) {
      if (a.type === 'highlight') {
        ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = a.color || 'rgba(253,224,71,0.45)';
        ctx.fillRect(a.x / 100 * W, a.y / 100 * H, a.w / 100 * W, a.h / 100 * H); ctx.restore();
      } else if (a.points && a.points.length) {
        ctx.save(); ctx.strokeStyle = a.color || '#E1251B'; ctx.lineWidth = Math.max(1, (a.width || DEFAULT_W) / 100 * W);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
        a.points.forEach((pt, k) => { const x = pt.x / 100 * W, y = pt.y / 100 * H; if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
        if (a.points.length === 1) ctx.lineTo(a.points[0].x / 100 * W + 0.1, a.points[0].y / 100 * H);
        ctx.stroke(); ctx.restore();
      }
    }
    return canvas;
  };

  function init() { setupButtons(); renderQuickTools(); styleAll(); penBar(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
