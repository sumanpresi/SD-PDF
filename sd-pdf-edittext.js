/* SD-PDF Edit Text — Acrobat-style editing of the PDF's own text.
 *  • Tap/click on existing text: a blinking cursor appears at that spot, as tall as the text; type to change it.
 *  • Tap/click on empty space: a cursor appears there; just type (no box to draw first).
 *  • Select text with drag / double-tap / Shift+arrows; copy, cut, paste work as usual.
 *  • Drag the ✥ handle (or the block's frame) to move the text block; arrow keys + Alt nudge it.
 *  • On Save/Export the old text is covered and the new text is written into the PDF
 *    (Hindi/Devanagari with Noto Sans Devanagari, English with Helvetica/Times).
 * Loaded after the main app and the zoom module; uses their globals.
 */
(function () {
  'use strict';

  const MODE = 'edittext';
  const DEV_RE = /[ऀ-ॿ꣠-ꣿ᳐-᳿]/;
  const LINE_FACTOR = 1.22;               // default line spacing for new text
  const $ = (id) => document.getElementById(id);
  const uidE = () => 'te' + Math.random().toString(36).slice(2, 9);
  const isEditMode = () => state.cursorTool === MODE;

  // PDFs store Hindi in display order: the ि matra and the reph (र्) are written where they are drawn,
  // so extracted text comes out as "भूवैज्ञािनक" instead of "भूवैज्ञानिक". Put them back in logical order.
  const C = '[\u0915-\u0939\u0958-\u095F]\u093C?';
  const CLUSTER = `(?:${C}\u094D)*${C}`;
  const RE_I = new RegExp(`\u093F(${CLUSTER})`, 'g');
  const RE_REPH = new RegExp(`(${CLUSTER}[\u093E-\u094C\u0901\u0902]*)\u0930\u094D(?![\u0915-\u0939])`, 'g');
  function fixDevanagari(t) {
    if (!DEV_RE.test(t)) return t;
    return t.replace(/([\u0900-\u097F]) (?=\u093F)/g, '$1')            // stray space before ि
      .replace(RE_I, '$1\u093F').replace(RE_REPH, '\u0930\u094D$1');
  }

  // Fonts used on screen (and the same Noto font is embedded on export for Hindi)
  const fontCss = document.createElement('style');
  fontCss.textContent = `
    @font-face { font-family: 'SDPDF Noto Devanagari'; src: url('/fonts/NotoSansDevanagari-Regular.ttf') format('truetype'); font-weight: 400; font-display: swap; }
    @font-face { font-family: 'SDPDF Noto Devanagari'; src: url('/fonts/NotoSansDevanagari-Bold.ttf') format('truetype'); font-weight: 700; font-display: swap; }
    .pl-te-layer { position:absolute; inset:0; z-index:12; pointer-events:none; }
    .pl-te-layer.on { pointer-events:auto; cursor:text; z-index:18; }
    .pl-te-hit { position:absolute; border:1px solid transparent; border-radius:2px; cursor:text; }
    .pl-te-layer.on .pl-te-hit:hover { border-color: rgba(37,99,235,.55); background: rgba(37,99,235,.04); }
    .pl-te-cover { position:absolute; pointer-events:none; }
    .pl-te-text { position:absolute; white-space:pre; outline:none; color:#000; transform-origin:0 0;
      font-kerning:normal; caret-color:#1d4ed8; padding:0; margin:0; min-width:2px; }
    .pl-te-text:empty::before { content:'\\200b'; }
    .pl-te-layer.on .pl-te-text { cursor:text; }
    .pl-te-text.active { outline:1.5px solid #2563eb; outline-offset:2px; background:transparent; z-index:3; }
    .pl-te-text::selection, .pl-te-text *::selection { background: rgba(37,99,235,.28); }
    .pl-te-handle { position:absolute; width:26px; height:26px; margin:-30px 0 0 -30px; border-radius:6px; background:#2563eb; color:#fff;
      display:flex; align-items:center; justify-content:center; font:700 15px system-ui; cursor:move; touch-action:none; z-index:4; box-shadow:0 1px 4px rgba(0,0,0,.25); user-select:none; }
    #pl-te-bar { position:fixed; z-index:70; display:flex; gap:2px; padding:4px; border-radius:12px; background:#0f172a; color:#fff; box-shadow:0 6px 18px rgba(0,0,0,.25); font:600 12px system-ui; align-items:center; }
    #pl-te-bar button { min-width:30px; height:30px; border-radius:8px; padding:0 7px; color:#fff; background:transparent; }
    #pl-te-bar button:hover, #pl-te-bar button.on { background:rgba(255,255,255,.16); }
    #pl-te-bar input[type=color] { width:28px; height:28px; border:0; background:transparent; padding:0; }
    #pl-te-bar .sep { width:1px; height:20px; background:rgba(255,255,255,.2); margin:0 2px; }
  `;
  document.head.appendChild(fontCss);

  function familyCss(e) {
    const dev = "'SDPDF Noto Devanagari'";
    if (e.family === 'serif') return `"Times New Roman", Tinos, "Liberation Serif", Times, ${dev}, serif`;
    if (e.family === 'mono') return `"Courier New", Cousine, "Liberation Mono", Courier, ${dev}, monospace`;
    return `Arial, Helvetica, Arimo, "Liberation Sans", ${dev}, sans-serif`;
  }

  // ---------------------------------------------------------------------------
  // Read the page's text into lines and blocks (paragraphs)
  // ---------------------------------------------------------------------------
  const modelCache = new Map();
  async function pageModel(doc, pIdx) {
    const page = doc.pages[pIdx];
    if (!page || !page.sourcePdfDocId || !pdfJsRegistry[page.sourcePdfDocId]) return null;
    const key = page.sourcePdfDocId + ':' + page.sourcePageNumber;
    if (modelCache.has(key)) return modelCache.get(key);
    const pdfPage = await pdfJsRegistry[page.sourcePdfDocId].getPage(page.sourcePageNumber);
    const vp = pdfPage.getViewport({ scale: 1 });
    const tc = await pdfPage.getTextContent();
    let fontNames = {};
    try {
      await pdfPage.getOperatorList();
      const ids = new Set(tc.items.map(i => i.fontName));
      ids.forEach(id => { try { if (pdfPage.commonObjs.has(id)) fontNames[id] = pdfPage.commonObjs.get(id).name || ''; } catch (e) {} });
    } catch (e) {}

    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim() && !it.str.length) continue;
      const t = pdfjsLib.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (size < 2) continue;
      if (Math.abs(t[1]) > 0.01 * Math.abs(t[0]) + 0.01 || t[0] <= 0) continue;   // skip rotated / vertical text
      const style = tc.styles[it.fontName] || {};
      const fname = (fontNames[it.fontName] || '') + ' ' + (style.fontFamily || '');
      items.push({
        str: it.str, x: t[4], base: t[5], size, w: it.width * vp.scale, eol: it.hasEOL,
        family: /mono|courier/i.test(fname) ? 'mono' : /serif|times|roman|georgia|garamond|cambria|book/i.test(fname) && !/sans/i.test(fname) ? 'serif' : 'sans',
        bold: /bold|black|heavy|semibold|demi/i.test(fname), italic: /italic|oblique/i.test(fname)
      });
    }
    items.sort((a, b) => (Math.abs(a.base - b.base) < Math.min(a.size, b.size) * 0.35 ? a.x - b.x : a.base - b.base));

    // Lines: same baseline, close together. A wide gap starts a separate run (separate block).
    const lines = [];
    let cur = null;
    for (const it of items) {
      if (!it.str.trim()) { if (cur) cur.pendingSpace = true; continue; }
      const gap = cur ? it.x - cur.right : 0;
      if (cur && Math.abs(it.base - cur.base) < cur.size * 0.35 && gap < cur.size * 1.6 && gap > -cur.size) {
        const needSpace = (cur.pendingSpace || gap > cur.size * 0.18) && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
        cur.text += (needSpace ? ' ' : '') + it.str;
        cur.right = Math.max(cur.right, it.x + it.w);
        cur.size = Math.max(cur.size, it.size);
        cur.bold = cur.bold && it.bold;
        cur.pendingSpace = false;
      } else {
        cur = { text: it.str, x: it.x, base: it.base, right: it.x + it.w, size: it.size, family: it.family, bold: it.bold, italic: it.italic, pendingSpace: false };
        lines.push(cur);
      }
    }
    lines.forEach(l => {
      l.broken = /[\u0000\uFFFD]/.test(l.text);                     // letters the PDF stores with no readable text
      l.text = fixDevanagari(l.text.replace(/[\u0000\uFFFD]/g, '').replace(/\s+$/, ''));
      l.top = l.base - l.size * 0.95; l.bottom = l.base + l.size * 0.3;
    });

    // Blocks: lines with same left edge, similar size, regular spacing
    const blocks = [];
    const sorted = lines.filter(l => l.text).sort((a, b) => a.base - b.base || a.x - b.x);
    for (const l of sorted) {
      const b = blocks.find(b => {
        const last = b.lines[b.lines.length - 1];
        const gap = l.base - last.base;
        return Math.abs(l.x - b.x) < l.size * 0.8 && Math.abs(l.size - b.size) < b.size * 0.15 && gap > b.size * 0.8 && gap < b.size * 1.9 &&
          l.family === b.family && !b.closed && !l.broken && !b.broken && (b.lines.length < 2 || Math.abs(gap - b.gap) < b.size * 0.35);
      });
      if (b) { if (b.lines.length === 1) b.gap = l.base - b.lines[0].base; b.lines.push(l); b.right = Math.max(b.right, l.right); }
      else blocks.push({ x: l.x, size: l.size, family: l.family, bold: l.bold, italic: l.italic, lines: [l], right: l.right, gap: l.size * LINE_FACTOR, broken: l.broken });
    }
    blocks.forEach((b, k) => {
      b.id = 'b' + k;
      b.base = b.lines[0].base;
      b.top = b.base - b.size * 0.95;
      b.bottom = b.lines[b.lines.length - 1].base + b.size * 0.3;
      b.text = b.lines.map(l => l.text).join('\n');
      b.lineRects = b.lines.map(l => ({ x: l.x, right: l.right, top: l.top, bottom: l.bottom }));
    });
    const model = { w: vp.width, h: vp.height, view: pdfPage.view, rotate: pdfPage.rotate || 0, blocks };
    modelCache.set(key, model);
    return model;
  }

  // ---------------------------------------------------------------------------
  // Colours from the rendered page
  // ---------------------------------------------------------------------------
  function sampleColors(slot, model, rect) {
    const cv = slot.querySelector('canvas');
    const out = { bg: '#ffffff', fg: '#000000' };
    if (!cv) return out;
    try {
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      const k = cv.width / model.w;
      const px = (x, y) => { const d = ctx.getImageData(Math.max(0, Math.min(cv.width - 1, Math.round(x * k))), Math.max(0, Math.min(cv.height - 1, Math.round(y * k))), 1, 1).data; return [d[0], d[1], d[2]]; };
      const pad = 2;
      const pts = [[rect.x - pad, rect.top - pad], [rect.right + pad, rect.top - pad], [rect.x - pad, rect.bottom + pad], [rect.right + pad, rect.bottom + pad], [rect.x - pad, (rect.top + rect.bottom) / 2], [rect.right + pad, (rect.top + rect.bottom) / 2]];
      const bgs = pts.map(p => px(p[0], p[1])).sort((a, b) => (b[0] + b[1] + b[2]) - (a[0] + a[1] + a[2]));
      const bg = bgs[Math.floor(bgs.length / 3)];
      out.bg = '#' + bg.map(v => v.toString(16).padStart(2, '0')).join('');
      let dark = [255, 255, 255], dl = 999;
      for (let i = 0; i <= 14; i++) for (let j = 0; j <= 4; j++) {
        const c = px(rect.x + (rect.right - rect.x) * i / 14, rect.top + (rect.bottom - rect.top) * (0.25 + j * 0.12));
        const l = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
        if (l < dl) { dl = l; dark = c; }
      }
      if (dl < 160) out.fg = '#' + dark.map(v => v.toString(16).padStart(2, '0')).join('');
    } catch (e) {}
    return out;
  }

  // ---------------------------------------------------------------------------
  // Geometry helpers (all edit data is stored in PDF points, page top-left origin)
  // ---------------------------------------------------------------------------
  // Distance from the top of a CSS line box to the text baseline
  const baselineOffset = (e) => { const L = e.gap; return (L - 1.15 * e.size) / 2 + 0.93 * e.size; };
  const pct = (v, total) => (v / total * 100) + '%';

  function layerFor(slot) {
    const host = slot.parentElement;
    if (!host) return null;
    let layer = host.querySelector(':scope > .pl-te-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'pl-te-layer';
      host.style.position = host.style.position || 'relative';
      host.appendChild(layer);
      new ResizeObserver(() => scaleLayer(layer)).observe(layer);
    }
    return layer;
  }
  function scaleLayer(layer) {
    const w = layer.clientWidth, mw = +layer.dataset.pw;
    if (!w || !mw) return;
    const k = w / mw;
    layer.style.setProperty('--k', k);
    layer.querySelectorAll('.pl-te-text').forEach(el => {
      const size = +el.dataset.size, gap = +el.dataset.gap;
      el.style.fontSize = (size * k) + 'px';
      el.style.lineHeight = (gap * k) + 'px';
      el.style.minHeight = (gap * k) + 'px';
    });
  }

  // ---------------------------------------------------------------------------
  // Draw the edit layer for one page
  // ---------------------------------------------------------------------------
  let active = null;   // { el, edit, page, doc, pIdx, layer, model, orig }

  async function buildLayer(doc, pIdx, slot) {
    const page = doc.pages[pIdx];
    if (!page || !page.sourcePdfDocId) return;
    const edits = page.textEdits || [];
    if (!isEditMode() && !edits.length) {
      const old = slot.parentElement && slot.parentElement.querySelector(':scope > .pl-te-layer');
      if (old) old.remove();
      return;
    }
    const model = await pageModel(doc, pIdx);
    if (!model || !slot.isConnected) return;
    const layer = layerFor(slot);
    if (!layer) return;
    if (active && active.layer === layer) return;     // don't redraw under the user's cursor
    layer.dataset.pw = model.w; layer.dataset.ph = model.h;
    layer.classList.toggle('on', isEditMode() && !page.rotation && !model.rotate);
    layer.innerHTML = '';

    const editedBlocks = new Set(edits.map(e => e.blockId).filter(Boolean));
    // Existing edits: cover the old text, show the new text
    for (const e of edits) {
      for (const r of coversOf(e)) layer.appendChild(coverEl(r, e, model));
      layer.appendChild(makeTextEl(e, model, false));
    }
    // Clickable areas for text that hasn't been edited yet
    if (isEditMode()) {
      for (const b of model.blocks) {
        if (editedBlocks.has(b.id)) continue;
        const hit = document.createElement('div');
        hit.className = 'pl-te-hit';
        hit.dataset.block = b.id;
        hit.style.cssText = `left:${pct(b.x - 2, model.w)};top:${pct(b.top - 1, model.h)};width:${pct(b.right - b.x + 4, model.w)};height:${pct(b.bottom - b.top + 2, model.h)}`;
        layer.appendChild(hit);
      }
    }
    scaleLayer(layer);

    if (!layer.dataset.bound) {
      layer.dataset.bound = '1';
      layer.addEventListener('click', (ev) => onLayerPointerDown(ev, layer));
    }
    layer._ctx = { doc, pIdx, model, slot };
  }

  // Which original lines are hidden, and which new lines are drawn
  function coversOf(e) { return e.coverRects || (e.cover ? [e.cover] : []); }
  function coverEl(r, e, model, tmp) {
    const c = document.createElement('div');
    c.className = 'pl-te-cover' + (tmp ? ' tmp' : '');
    c.style.cssText = `left:${pct(r.x - 1, model.w)};top:${pct(r.top - 1, model.h)};width:${pct(r.right - r.x + 2, model.w)};height:${pct(r.bottom - r.top + 2, model.h)};background:${e.bg || '#fff'}`;
    return c;
  }
  function makeTextEl(e, model, editing) {
    const el = document.createElement('div');
    el.className = 'pl-te-text';
    el.dataset.edit = e.id;
    el.dataset.size = e.size; el.dataset.gap = e.gap;
    if (editing || !e.drawLines) el.textContent = e.text;
    else {
      // Only changed lines are visible; unchanged lines keep the PDF's original look underneath
      e.text.split('\n').forEach((line, j) => {
        const d = document.createElement('div');
        d.textContent = line || '\u200b';
        if (!e.drawLines.includes(j)) d.style.visibility = 'hidden';
        if (e.lineX && e.lineX[j] != null && e.lineX[j] !== e.x) d.style.marginLeft = `calc(var(--k) * ${e.lineX[j] - e.x}px)`;
        el.appendChild(d);
      });
    }
    const top = e.base + (e.dy || 0) - baselineOffset(e);
    el.style.left = pct(e.x + (e.dx || 0), model.w);
    el.style.top = pct(top, model.h);
    el.style.color = e.color || '#000';
    el.style.fontFamily = familyCss(e);
    el.style.fontWeight = e.bold ? '700' : '400';
    el.style.fontStyle = e.italic ? 'italic' : 'normal';
    return el;
  }

  // ---------------------------------------------------------------------------
  // Clicking: start editing at the exact spot
  // ---------------------------------------------------------------------------
  function onLayerPointerDown(ev, layer) {
    if (!isEditMode() || !layer.classList.contains('on')) return;
    if (ev.target.closest('.pl-te-handle')) return;
    const textEl = ev.target.closest('.pl-te-text');
    if (textEl && active && active.el === textEl) return;           // normal caret / selection inside the active block
    const { doc, pIdx, model, slot } = layer._ctx || {};
    if (!doc) return;
    const page = doc.pages[pIdx];
    const x = ev.clientX, y = ev.clientY;
    if (active) finish();                                           // commit the previous block first

    if (textEl) {                                                   // re-open an edited block
      ev.preventDefault();
      const e = (page.textEdits || []).find(t => t.id === textEl.dataset.edit);
      if (e) activate(doc, pIdx, layer, model, e, x, y);
      return;
    }
    const hit = ev.target.closest('.pl-te-hit');
    ev.preventDefault();
    if (hit) {                                                      // edit the PDF's own text
      const b = model.blocks.find(b => b.id === hit.dataset.block);
      if (!b) return;
      const rect = { x: b.x, right: b.right, top: b.top, bottom: b.bottom };
      const col = sampleColors(slot, model, rect);
      const e = {
        id: uidE(), blockId: b.id, original: b.text, text: b.text, x: b.x, base: b.base, size: b.size, gap: b.gap,
        family: b.family, bold: b.bold, italic: b.italic, color: col.fg, bg: col.bg, cover: rect, lineRects: b.lineRects,
        lineX: b.lines.map(l => l.x), dx: 0, dy: 0
      };
      (page.textEdits = page.textEdits || []).push(e);
      hit.remove();
      if (b.broken) setTimeout(() => showToast('Some Hindi letters in this line are not stored as readable text in the PDF. Check the spelling and retype missing letters before tapping Done.', 'error'), 50);
      activate(doc, pIdx, layer, model, e, x, y);
    } else {                                                        // empty space: new text right here
      const r = layer.getBoundingClientRect(), k = r.width / model.w;
      const px = (x - r.left) / k, py = (y - r.top) / k;
      const near = nearestBlock(model, px, py);
      const size = near ? near.size : 12;
      const e = {
        id: uidE(), isNew: true, text: '', x: px, base: py + size * 0.35, size, gap: size * LINE_FACTOR,
        family: near ? near.family : 'sans', bold: false, italic: false, color: '#000000', dx: 0, dy: 0
      };
      (page.textEdits = page.textEdits || []).push(e);
      activate(doc, pIdx, layer, model, e, null, null);
    }
  }
  function nearestBlock(model, x, y) {
    let best = null, bd = 1e9;
    for (const b of model.blocks) { const d = Math.abs(y - (b.top + b.bottom) / 2) + Math.max(0, b.x - x, x - b.right) * 0.3; if (d < bd) { bd = d; best = b; } }
    return bd < 200 ? best : null;
  }

  function placeCaret(el, x, y) {
    el.focus({ preventScroll: true });
    const sel = window.getSelection();
    let range = null;
    if (x != null) {
      if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
      else if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); } }
      if (range && !el.contains(range.startContainer)) range = null;
    }
    if (!range) { range = document.createRange(); range.selectNodeContents(el); range.collapse(false); }
    range.collapse(true);
    sel.removeAllRanges(); sel.addRange(range);
  }

  function activate(doc, pIdx, layer, model, e, x, y) {
    let old = layer.querySelector(`.pl-te-text[data-edit="${e.id}"]`);
    if (e.cover) layer.appendChild(coverEl(e.cover, e, model, true));
    const el = makeTextEl(e, model, true);
    if (old) old.replaceWith(el); else layer.appendChild(el);
    scaleLayer(layer);
    el.classList.add('active');
    try { el.contentEditable = 'plaintext-only'; } catch (err) {}
    if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
    el.spellcheck = false;
    active = { el, edit: e, doc, pIdx, layer, model, orig: { text: e.text, dx: e.dx, dy: e.dy } };
    addHandle();
    placeCaret(el, x, y);
    showBar();
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKey);
    el.addEventListener('focusout', onFocusOut);
    el.addEventListener('paste', onPaste);
  }

  function onInput() { if (active) { positionHandle(); positionBar(); } }
  function onPaste(ev) {
    if (active && active.el.contentEditable === 'true') {
      ev.preventDefault();
      document.execCommand('insertText', false, (ev.clipboardData || window.clipboardData).getData('text/plain'));
    }
  }
  function onKey(ev) {
    if (!active) return;
    if (ev.key === 'Escape') { ev.preventDefault(); finish(); return; }
    if (ev.altKey && ev.key.startsWith('Arrow')) {                       // Alt + arrows nudge the block
      ev.preventDefault();
      const st = ev.shiftKey ? 5 : 1;
      if (ev.key === 'ArrowLeft') active.edit.dx -= st;
      if (ev.key === 'ArrowRight') active.edit.dx += st;
      if (ev.key === 'ArrowUp') active.edit.dy -= st;
      if (ev.key === 'ArrowDown') active.edit.dy += st;
      moveEl();
    }
  }
  function onFocusOut(ev) {
    const to = ev.relatedTarget;
    if (to && (to.closest('#pl-te-bar') || to.closest('.pl-te-handle'))) return;
    setTimeout(() => { if (active && document.activeElement !== active.el && !(document.activeElement && document.activeElement.closest('#pl-te-bar'))) finish(); }, 120);
  }

  // Save the block's text and close it
  function finish() {
    if (!active) return;
    const { el, edit, doc, pIdx, layer } = active;
    const page = doc.pages[pIdx];
    let text = el.innerText.replace(/ /g, ' ');
    if (text.endsWith('\n') && !edit.text.endsWith('\n')) text = text.replace(/\n$/, '');
    edit.text = text;
    el.removeEventListener('input', onInput); el.removeEventListener('keydown', onKey);
    el.removeEventListener('focusout', onFocusOut); el.removeEventListener('paste', onPaste);
    el.contentEditable = 'false'; el.classList.remove('active');
    const unchanged = !edit.isNew && edit.text === edit.original && !edit.dx && !edit.dy && !edit.styled;
    if (!edit.isNew && edit.lineRects) {
      const oldL = edit.original.split('\n'), newL = edit.text.split('\n');
      if (edit.dx || edit.dy || edit.styled || oldL.length !== newL.length) { edit.coverRects = edit.lineRects; edit.drawLines = null; }
      else {
        const changed = newL.map((l, j) => (l !== oldL[j] ? j : -1)).filter(j => j >= 0);
        edit.coverRects = changed.map(j => edit.lineRects[j]); edit.drawLines = changed;
      }
    }
    if ((edit.isNew && !edit.text.trim()) || unchanged) page.textEdits = (page.textEdits || []).filter(t => t !== edit);
    active = null;
    removeHandle(); hideBar();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    schedulePersist();
    const slot = layer.parentElement && layer.parentElement.querySelector('[data-page-index]');
    if (slot) buildLayer(doc, pIdx, slot);
  }

  // ---------------------------------------------------------------------------
  // Move handle
  // ---------------------------------------------------------------------------
  let handle = null;
  function addHandle() {
    removeHandle();
    handle = document.createElement('div');
    handle.className = 'pl-te-handle';
    handle.title = 'Drag to move text';
    handle.textContent = '✥';
    active.layer.appendChild(handle);
    positionHandle();
    let start = null;
    handle.addEventListener('pointerdown', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      handle.setPointerCapture(ev.pointerId);
      const k = active.layer.clientWidth / active.model.w;
      start = { x: ev.clientX, y: ev.clientY, dx: active.edit.dx, dy: active.edit.dy, k };
    });
    handle.addEventListener('pointermove', (ev) => {
      if (!start || !active) return;
      active.edit.dx = start.dx + (ev.clientX - start.x) / start.k;
      active.edit.dy = start.dy + (ev.clientY - start.y) / start.k;
      moveEl();
    });
    const end = () => { if (start && active) { start = null; active.el.focus({ preventScroll: true }); } };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  function removeHandle() { if (handle) { handle.remove(); handle = null; } }
  function moveEl() {
    const { el, edit, model } = active;
    el.style.left = pct(edit.x + edit.dx, model.w);
    el.style.top = pct(edit.base + edit.dy - baselineOffset(edit), model.h);
    positionHandle(); positionBar();
  }
  function positionHandle() {
    if (!handle || !active) return;
    handle.style.left = active.el.style.left;
    handle.style.top = active.el.style.top;
  }

  // ---------------------------------------------------------------------------
  // Small toolbar: size, bold, italic, colour, delete, done
  // ---------------------------------------------------------------------------
  let bar = null;
  function showBar() {
    hideBar();
    bar = document.createElement('div');
    bar.id = 'pl-te-bar';
    const e = active.edit;
    bar.innerHTML = `
      <button data-a="smaller" title="Smaller text">A−</button>
      <span data-a="size" style="min-width:34px;text-align:center">${Math.round(e.size)}pt</span>
      <button data-a="bigger" title="Bigger text">A+</button><span class="sep"></span>
      <button data-a="bold" class="${e.bold ? 'on' : ''}" title="Bold" style="font-weight:800">B</button>
      <button data-a="italic" class="${e.italic ? 'on' : ''}" title="Italic" style="font-style:italic;font-family:Georgia,serif">I</button>
      <input data-a="color" type="color" value="${/^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#000000'}" title="Text colour" /><span class="sep"></span>
      <button data-a="delete" title="Delete this text">🗑</button>
      <button data-a="done" title="Done" style="background:#2563eb">Done</button>`;
    document.body.appendChild(bar);
    bar.addEventListener('pointerdown', (ev) => { if (ev.target.tagName !== 'INPUT') ev.preventDefault(); });
    bar.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-a]'); if (!b || !active) return;
      const a = b.dataset.a, ed = active.edit;
      if (a === 'smaller' || a === 'bigger') {
        const f = a === 'bigger' ? 1.1 : 1 / 1.1;
        ed.size = Math.max(4, Math.min(144, ed.size * f)); ed.gap *= f; ed.styled = true;
        active.el.dataset.size = ed.size; active.el.dataset.gap = ed.gap; scaleLayer(active.layer); moveEl();
        bar.querySelector('[data-a=size]').textContent = Math.round(ed.size) + 'pt';
      } else if (a === 'bold') { ed.bold = !ed.bold; ed.styled = true; active.el.style.fontWeight = ed.bold ? '700' : '400'; b.classList.toggle('on', ed.bold); }
      else if (a === 'italic') { ed.italic = !ed.italic; ed.styled = true; active.el.style.fontStyle = ed.italic ? 'italic' : 'normal'; b.classList.toggle('on', ed.italic); }
      else if (a === 'delete') { active.el.textContent = ''; ed.text = ''; ed.isNew = ed.isNew || false; ed.deleted = true; ed.styled = true; finish(); return; }
      else if (a === 'done') { finish(); return; }
      positionBar();
      active.el.focus({ preventScroll: true });
    });
    bar.querySelector('[data-a=color]').addEventListener('input', (ev) => {
      if (!active) return; active.edit.color = ev.target.value; active.edit.styled = true; active.el.style.color = ev.target.value;
    });
    positionBar();
  }
  function positionBar() {
    if (!bar || !active) return;
    const r = active.el.getBoundingClientRect();
    const bw = bar.offsetWidth || 320, bh = bar.offsetHeight || 38;
    let left = Math.max(6, Math.min(window.innerWidth - bw - 6, r.left));
    let top = r.top - bh - 40;
    if (top < 60) top = r.bottom + 12;
    if (window.visualViewport) top = Math.min(top, window.visualViewport.height - bh - 6);
    bar.style.left = left + 'px'; bar.style.top = top + 'px';
  }
  function hideBar() { if (bar) { bar.remove(); bar = null; } }
  document.addEventListener('scroll', () => positionBar(), true);
  window.addEventListener('resize', () => positionBar());

  // ---------------------------------------------------------------------------
  // Hook into rendering: every rendered page gets its edit layer
  // ---------------------------------------------------------------------------
  const prevRenderSlot = renderPdfJsPageIntoSlot;
  renderPdfJsPageIntoSlot = async function (doc, pageObj, slotEl, scale) {
    const r = await prevRenderSlot.apply(this, arguments);
    try {
      if (slotEl && slotEl.isConnected && slotEl.dataset.pageIndex != null) await buildLayer(doc, +slotEl.dataset.pageIndex, slotEl);
    } catch (e) { console.warn('edit layer', e); }
    return r;
  };
  const prevRenderPages = renderPages;
  renderPages = function () {
    if (active) finish();
    prevRenderPages.apply(this, arguments);
    const doc = getActiveDoc();
    document.querySelectorAll('#pdf-pages-container [data-page-index]').forEach(slot => {
      if (slot.dataset.renderedScale) buildLayer(doc, +slot.dataset.pageIndex, slot).catch(() => {});
    });
  };

  // ---------------------------------------------------------------------------
  // Tool buttons: the "T" tool now edits/adds text directly (no box)
  // ---------------------------------------------------------------------------
  function setEditMode(on) {
    if (active) finish();
    const doc = getActiveDoc();
    if (on && doc && !doc.pages.some(p => p.sourcePdfDocId && pdfJsRegistry[p.sourcePdfDocId])) {
      showToast('This is a built-in sample page, not a real PDF. Open a PDF (Open button or Google Drive) to edit its text.', 'error');
      return;
    }
    state.cursorTool = on ? MODE : 'select';
    renderReaderHeader(); renderQuickTools(); renderPages();
    if (typeof renderToolPanel === 'function' && state.activePanel === 'edit') renderToolPanel();
    if (on) showToast('Tap any text to edit it, or tap empty space to type new text');
  }
  window.sdpdfSetEditText = setEditMode;
  window.sdpdfPageModel = pageModel;
  window.sdpdfModelCached = (doc, i) => { const p = doc && doc.pages[i]; return p && p.sourcePdfDocId ? modelCache.get(p.sourcePdfDocId + ':' + p.sourcePageNumber) || null : null; };

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-cursor="text"], [data-pick-cursor="text"]');
    if (!b) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    setEditMode(!isEditMode());
  }, true);

  const prevQuick = renderQuickTools;
  renderQuickTools = function () {
    prevQuick.apply(this, arguments);
    const b = document.querySelector('.quick-tool-btn[data-cursor="text"]');
    if (b) {
      b.title = 'Edit text: tap text to change it, tap empty space to add text';
      b.className = isEditMode() ? 'quick-tool-btn p-2 rounded-xl bg-blue-600 text-white shadow-sm transition' : 'quick-tool-btn p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition';
    }
  };
  const prevHeader = renderReaderHeader;
  renderReaderHeader = function () {
    prevHeader.apply(this, arguments);
    if (isEditMode()) {
      const t = $('active-tool-banner-text');
      if (t) t.textContent = 'Edit text: tap text to change it · tap empty space to type · drag ✥ to move';
    }
  };

  // The Edit panel: relabel "Add Text"
  const prevPanel = renderToolPanel;
  renderToolPanel = function () {
    prevPanel.apply(this, arguments);
    const b = document.querySelector('#tool-panel-body [data-pick-cursor="text"]');
    if (b) {
      const lbl = b.querySelector('.font-bold'); if (lbl) lbl.textContent = 'Edit / Add Text';
      b.className = `p-3 rounded-xl border ${isEditMode() ? 'border-blue-600 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'} text-left`;
    }
  };

  // Undo button: while editing, use the browser's text undo; otherwise undo the last text edit
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#btn-undo-annot')) return;
    const doc = getActiveDoc(), page = doc.pages[state.currentPage];
    if (active) { ev.stopImmediatePropagation(); active.el.focus(); document.execCommand('undo'); return; }
    if (isEditMode() && page && page.textEdits && page.textEdits.length) {
      ev.stopImmediatePropagation();
      page.textEdits.pop(); schedulePersist(); renderPages(); showToast('Text edit undone');
    }
  }, true);

  // ---------------------------------------------------------------------------
  // Export: write the edits into the real PDF
  // ---------------------------------------------------------------------------
  function loadScript(src) {
    return new Promise((res, rej) => {
      if (document.querySelector(`script[src="${src}"]`)) return res();
      const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }
  let fontBytes = {};
  async function devFont(bold) {
    const k = bold ? 'b' : 'r';
    if (!fontBytes[k]) fontBytes[k] = new Uint8Array(await (await fetch(bold ? '/fonts/NotoSansDevanagari-Bold.ttf' : '/fonts/NotoSansDevanagari-Regular.ttf')).arrayBuffer());
    return fontBytes[k];
  }
  function hexRgb(hex) {
    const h = (hex || '#000000').replace('#', '');
    return PDFLib.rgb(parseInt(h.slice(0, 2), 16) / 255 || 0, parseInt(h.slice(2, 4), 16) / 255 || 0, parseInt(h.slice(4, 6), 16) / 255 || 0);
  }

  async function bakeTextEdits(doc, bytes) {
    const work = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const p = doc.pages[i];
      if (!p.textEdits || !p.textEdits.length) continue;
      const model = p.sourcePdfDocId ? await pageModel(doc, i) : null;
      if (model) work.push({ i, edits: p.textEdits, model });
    }
    if (!work.length) return bytes;
    const needDev = work.some(w => w.edits.some(e => DEV_RE.test(e.text)));
    const lib = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    if (needDev) {
      await loadScript('/vendor/regenerator-runtime.js');
      await loadScript('/vendor/fontkit.umd.min.js');
      lib.registerFontkit(window.fontkit);
    }
    const fonts = {};
    const std = async (fam, bold, italic) => {
      const S = PDFLib.StandardFonts;
      const name = fam === 'serif' ? (bold && italic ? S.TimesRomanBoldItalic : bold ? S.TimesRomanBold : italic ? S.TimesRomanItalic : S.TimesRoman)
        : fam === 'mono' ? (bold && italic ? S.CourierBoldOblique : bold ? S.CourierBold : italic ? S.CourierOblique : S.Courier)
          : (bold && italic ? S.HelveticaBoldOblique : bold ? S.HelveticaBold : italic ? S.HelveticaOblique : S.Helvetica);
      return fonts[name] || (fonts[name] = await lib.embedFont(name));
    };
    const dev = async (bold) => { const k = 'dev' + (bold ? 'b' : 'r'); return fonts[k] || (fonts[k] = await lib.embedFont(await devFont(bold), { subset: true })); };

    const pages = lib.getPages();
    for (const { i, edits, model } of work) {
      const page = pages[i]; if (!page) continue;
      const v = model.view;                                  // [x0, y0, x1, y1] in PDF units
      const X = (x) => x + v[0], Y = (y) => v[3] - y;        // page-top coords -> PDF coords
      for (const e of edits) {
        for (const r of coversOf(e)) {
          page.drawRectangle({ x: X(r.x - 1), y: Y(r.bottom + 1), width: r.right - r.x + 2, height: r.bottom - r.top + 2, color: hexRgb(e.bg || '#ffffff'), borderWidth: 0 });
        }
        if (!e.text || !e.text.trim()) continue;
        const color = hexRgb(e.color);
        const lines = e.text.split('\n');
        for (let j = 0; j < lines.length; j++) {
          const line = lines[j]; if (!line) continue;
          if (e.drawLines && !e.drawLines.includes(j)) continue;
          const lx = e.drawLines && e.lineX && e.lineX[j] != null ? e.lineX[j] : e.x;
          const opts = { x: X(lx + (e.dx || 0)), y: Y(e.base + (e.dy || 0) + j * e.gap), size: e.size, color };
          let font = DEV_RE.test(line) ? await dev(e.bold) : await std(e.family, e.bold, e.italic);
          try { page.drawText(line, { ...opts, font }); }
          catch (err) {                                     // characters the standard font can't encode
            if (!window.fontkit) { await loadScript('/vendor/regenerator-runtime.js'); await loadScript('/vendor/fontkit.umd.min.js'); lib.registerFontkit(window.fontkit); }
            page.drawText(line, { ...opts, font: await dev(e.bold) });
          }
        }
      }
    }
    return await lib.save({ useObjectStreams: true });
  }

  const prevBuild = buildRealPdfBytes;
  buildRealPdfBytes = async function (doc, options) {
    if (active) finish();
    const bytes = await prevBuild.apply(this, arguments);
    try { return await bakeTextEdits(doc, bytes); }
    catch (e) { console.error('text edits', e); showToast('Could not write edited text: ' + e.message, 'error'); return bytes; }
  };

  // Leaving edit mode by other means (Done in the banner, other tools) closes the open block
  document.addEventListener('click', (ev) => {
    if (active && ev.target.closest('#btn-banner-done, .quick-tool-btn, [data-panel], [data-nav]')) finish();
  }, true);
})();
