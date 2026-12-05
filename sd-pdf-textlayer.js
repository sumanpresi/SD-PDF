/* SD-PDF text layer — select and copy the PDF's own text, like Acrobat.
   Pages are drawn as a picture (canvas), so on their own nothing on them can be selected.
   This lays the page's real text over the picture as invisible words, in the right places:
   - mouse: press and drag across the words, then Ctrl+C or right-click › Copy
   - touch (phones, Galaxy Z Fold cover and inner screen): press and hold a word, drag the
     handles, then Copy / Share / Select all from the phone's own menu
   Only in Select mode, so drawing, highlighting and the other tools work as before.
   Scanned pages get their layer from Recognize Text (sd-pdf-ocr.js) instead. */
(function () {
  'use strict';

  const css = document.createElement('style');
  css.textContent = `
  .pl-tl{position:absolute;inset:0;overflow:hidden;line-height:1;pointer-events:none;
    -webkit-user-select:none;user-select:none;-webkit-touch-callout:default;text-size-adjust:none;-webkit-text-size-adjust:none}
  .pl-tl.sel{pointer-events:auto;-webkit-user-select:text;user-select:text}
  .pl-tl span{position:absolute;white-space:pre;color:transparent;transform-origin:0 0;cursor:text;
    font-size:calc(var(--s, 1) * var(--fs) * 1px)}
  .pl-tl.sel span{-webkit-user-select:text;user-select:text}
  .pl-tl span::selection{background:rgba(37,99,235,.35);color:transparent}
  .pl-tl br::selection{background:transparent}
  /* Built-in pages (welcome, invoice, forms made in the app) are real text: allow selecting it too. */
  body.pl-sel .pdf-page-card > .relative{-webkit-user-select:text;user-select:text;-webkit-touch-callout:default}
  body.pl-sel .pdf-page-card > .relative :is(button,input,select,textarea,canvas){-webkit-user-select:none;user-select:none}
  `;
  document.head.appendChild(css);

  const isSelect = () => !state.cursorTool || state.cursorTool === 'select';
  const meas = document.createElement('canvas').getContext('2d');
  const cache = new WeakMap();      // pdf.js document -> Map(page number -> { w, h, items })

  async function textOf(proxy, pageNumber) {
    let m = cache.get(proxy); if (!m) { m = new Map(); cache.set(proxy, m); }
    if (m.has(pageNumber)) return m.get(pageNumber);
    const pg = await proxy.getPage(pageNumber);
    const vp = pg.getViewport({ scale: 1 });
    const tc = await pg.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str) { if (it.hasEOL && items.length) items[items.length - 1].eol = true; continue; }
      const t = pdfjsLib.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (size < 1) continue;
      const angle = Math.atan2(t[1], t[0]);
      const style = tc.styles[it.fontName] || {};
      const family = style.fontFamily || 'sans-serif';
      const top = t[5] - size * (style.ascent || 0.8);
      const width = (style.vertical ? it.height : it.width) * vp.scale;
      meas.font = `100px ${family}`;
      const nat = meas.measureText(it.str).width / 100 * size;
      items.push({ str: it.str, x: t[4], top, size, angle, family, wpx: width, sx: nat > 0 && width > 0 ? width / nat : 1, eol: !!it.hasEOL });
    }
    const out = { w: vp.width, h: vp.height, items };
    m.set(pageNumber, out);
    return out;
  }

  function scaleLayer(slot, layer) {
    const W = slot.clientWidth;
    if (W && layer._w) layer.style.setProperty('--s', String(W / layer._w));
  }
  const ro = new ResizeObserver(es => es.forEach(e => { const l = e.target.querySelector(':scope > .pl-tl'); if (l) scaleLayer(e.target, l); }));

  async function build(slot) {
    if (slot._plTl) return;
    const canvas = slot.querySelector(':scope > canvas'); if (!canvas) return;
    const doc = getActiveDoc(); if (!doc) return;
    const pIdx = +slot.dataset.pageIndex, page = doc.pages[pIdx];
    if (!page || !page.sourcePdfDocId) return;
    if (page.ocrLayer && page.ocrLayer.lines && page.ocrLayer.lines.length) return;   // OCR layer covers it
    const proxy = pdfJsRegistry[page.sourcePdfDocId]; if (!proxy) return;
    slot._plTl = true;
    try {
      const data = await textOf(proxy, page.sourcePageNumber);
      if (!slot.isConnected || !slot.contains(canvas) || slot.querySelector(':scope > .pl-tl')) return;
      const layer = document.createElement('div');
      layer.className = 'pl-tl' + (isSelect() ? ' sel' : '');
      layer._w = data.w;
      const frag = document.createDocumentFragment();
      data.items.forEach((it, i) => {
        const s = document.createElement('span');
        s.textContent = it.str;
        s.style.left = (it.x / data.w * 100) + '%';
        s.style.top = (it.top / data.h * 100) + '%';
        s.style.setProperty('--fs', it.size.toFixed(2));
        s.style.fontFamily = it.family;
        let tf = '';
        if (Math.abs(it.angle) > 0.001) tf += `rotate(${it.angle}rad) `;
        if (Math.abs(it.sx - 1) > 0.01) tf += `scaleX(${it.sx})`;
        if (tf) s.style.transform = tf;
        frag.appendChild(s);
        // line breaks so copied text keeps its lines
        const next = data.items[i + 1];
        if (it.eol || (next && Math.abs(next.top - it.top) > it.size * 0.5)) frag.appendChild(document.createElement('br'));
        else if (next && !/\s$/.test(it.str) && !/^\s/.test(next.str) && next.x - (it.x + it.wpx) > it.size * 0.15) s.textContent += ' ';   // a gap on the same line copies as a space
      });
      layer.appendChild(frag);
      // Under the form fields (added after the canvas), over the page picture.
      canvas.after(layer);
      scaleLayer(slot, layer);
      ro.observe(slot);
    } catch (e) {
      console.warn('text layer', e);
    } finally {
      slot._plTl = false;
    }
  }

  function refresh() {
    const c = document.getElementById('pdf-pages-container') || document;
    const on = isSelect();
    document.body.classList.toggle('pl-sel', on);
    c.querySelectorAll('[data-page-index]').forEach(slot => {
      const l = slot.querySelector(':scope > .pl-tl');
      if (l) { l.classList.toggle('sel', on); scaleLayer(slot, l); }
      else if (slot.querySelector(':scope > canvas')) build(slot);
    });
  }

  // Pages are drawn lazily, re-drawn sharper after zooming, and rebuilt when tools change:
  // watch for new page pictures and give each one its text.
  let queued = false;
  const queue = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; try { refresh(); } catch (e) {} }); };
  new MutationObserver(muts => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeName === 'CANVAS' || (n.querySelector && n.querySelector('canvas'))) { queue(); return; }
  }).observe(document.body, { childList: true, subtree: true });

  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); queue(); return r; };
  const prevQuick = typeof renderQuickTools === 'function' ? renderQuickTools : null;
  if (prevQuick) renderQuickTools = function () { const r = prevQuick.apply(this, arguments); queue(); return r; };

  // ---- Selecting from empty space -------------------------------------------------------------
  // The text layer is a set of absolutely-placed invisible words. When a mouse drag starts in a gap
  // (beside a line, between lines, above a paragraph) the browser has to guess a caret position and
  // picks the previous word in document order — often a label far away (e.g. a flowchart above the
  // paragraph on a scanned slide), so the selection swallowed unrelated text. For drags that start in
  // a gap we place the caret ourselves at the nearest word by position and follow the pointer.
  // Drags starting on a word keep the browser's own selection (double / triple click still work).
  const layerOf = (el) => (el && el.classList && el.classList.contains('pl-tl') && el.classList.contains('sel')) ? el : null;
  function layerAt(x, y) {
    for (const l of document.querySelectorAll('#pdf-pages-container .pl-tl.sel')) {
      const r = l.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return l;
    }
    return null;
  }
  function caretAt(layer, x, y) {
    const hit = document.elementFromPoint(x, y);
    if (hit && hit.tagName === 'SPAN' && hit.parentElement === layer && document.caretRangeFromPoint) {
      const cr = document.caretRangeFromPoint(x, y);
      if (cr && cr.startContainer.nodeType === 3 && hit.contains(cr.startContainer)) return { node: cr.startContainer, off: cr.startOffset };
    }
    // nearest word: being on the same line matters more than horizontal distance
    let best = null, bd = Infinity;
    for (const s of layer.children) {
      if (s.tagName !== 'SPAN' || !s.firstChild || !s.textContent.trim()) continue;
      const r = s.getBoundingClientRect(); if (r.width < 1) continue;
      const dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      const dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
      const d = dy * 4 + dx;
      if (d < bd) { bd = d; best = { s, r }; }
    }
    if (!best) return null;
    const t = best.s.firstChild, r = best.r;
    const atStart = y < r.top || (y <= r.bottom && x < r.left + r.width / 2);
    return { node: t, off: atStart ? 0 : t.length };
  }
  let gapDrag = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !isSelect()) return;
    const layer = layerOf(e.target); if (!layer) return;        // on a word -> the browser handles it
    const c = caretAt(layer, e.clientX, e.clientY); if (!c) return;
    e.preventDefault();
    const sel = window.getSelection();
    if (e.shiftKey && sel.rangeCount && !sel.isCollapsed) { sel.extend(c.node, c.off); return; }
    sel.setBaseAndExtent(c.node, c.off, c.node, c.off);
    gapDrag = { id: e.pointerId, a: c, layer };
    try { layer.setPointerCapture(e.pointerId); } catch (er) {}
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!gapDrag || e.pointerId !== gapDrag.id) return;
    const vp = document.getElementById('pdf-viewport');
    if (vp) {                                                   // scroll while dragging near the edges
      const vr = vp.getBoundingClientRect();
      if (e.clientY > vr.bottom - 28) vp.scrollTop += 18; else if (e.clientY < vr.top + 28) vp.scrollTop -= 18;
    }
    const L = layerAt(e.clientX, e.clientY) || gapDrag.layer;
    const f = caretAt(L, e.clientX, e.clientY); if (!f) return;
    try { window.getSelection().setBaseAndExtent(gapDrag.a.node, gapDrag.a.off, f.node, f.off); } catch (er) {}
  }, true);
  const endGap = (e) => { if (gapDrag && e.pointerId === gapDrag.id) { try { gapDrag.layer.releasePointerCapture(e.pointerId); } catch (er) {} gapDrag = null; } };
  document.addEventListener('pointerup', endGap, true);
  document.addEventListener('pointercancel', endGap, true);

  queue();
  window.sdpdfTextLayerRefresh = refresh;
})();
