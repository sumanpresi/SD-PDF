/* SD-PDF Organize — Acrobat-style page grid.
   See every page as a thumbnail, select one or many, drag to rearrange, rotate left/right,
   delete, extract to a new PDF, insert blank pages. Also keeps rotated pages (90°/270°)
   from overlapping their neighbours in the reader. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const css = document.createElement('style');
  css.textContent = `
  #pl-org{position:fixed;inset:0;z-index:80;background:#f1f5f9;display:flex;flex-direction:column;font-family:inherit}
  #pl-org .og-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#fff;border-bottom:1px solid #e2e8f0}
  #pl-org .og-title{flex:1;min-width:0;font-weight:700;font-size:14px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #pl-org .og-sub{font-size:11px;font-weight:500;color:#64748b}
  #pl-org .og-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:36px;padding:0 11px;border-radius:10px;border:1px solid #e2e8f0;background:#fff;color:#334155;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer}
  #pl-org .og-btn:disabled{opacity:.35;cursor:default}
  #pl-org .og-btn.primary{background:#dc2626;border-color:#dc2626;color:#fff}
  #pl-org .og-btn.danger{color:#e11d48;border-color:#fecdd3}
  #pl-org .og-btn svg{width:16px;height:16px}
  #pl-org .og-bar{display:flex;gap:6px;padding:8px 12px;background:#fff;border-bottom:1px solid #e2e8f0;overflow-x:auto;scrollbar-width:none}
  #pl-org .og-bar::-webkit-scrollbar{display:none}
  #pl-org .og-scroll{flex:1;overflow-y:auto;padding:14px 12px 90px;position:relative;-webkit-overflow-scrolling:touch}
  #pl-org .og-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--og-size,140px),1fr));gap:16px 12px;position:relative}
  #pl-org .og-tile{position:relative;display:flex;flex-direction:column;align-items:center;gap:6px;user-select:none;-webkit-user-select:none;touch-action:pan-y;-webkit-touch-callout:none;cursor:pointer}
  #pl-org .og-thumb{position:relative;width:100%;aspect-ratio:1/1.2;display:flex;align-items:center;justify-content:center;border-radius:10px;border:2px solid transparent;transition:border-color .12s,background .12s}
  #pl-org .og-tile.sel .og-thumb{border-color:#2563eb;background:rgba(37,99,235,.08)}
  #pl-org .og-page{background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.18),0 0 0 1px rgba(15,23,42,.06);transition:transform .2s;max-width:86%;max-height:86%;overflow:hidden;position:relative;pointer-events:none}
  #pl-org .og-page img,#pl-org .og-page canvas{display:block;width:100%;height:auto}
  #pl-org .og-ph{width:100%;aspect-ratio:1/1.3;background:linear-gradient(90deg,#f8fafc,#eef2f7,#f8fafc);background-size:200% 100%;animation:ogsh 1.2s infinite}
  @keyframes ogsh{to{background-position:-200% 0}}
  #pl-org .og-check{position:absolute;top:6px;left:6px;width:22px;height:22px;border-radius:50%;border:2px solid #94a3b8;background:#fff;display:flex;align-items:center;justify-content:center;z-index:2}
  #pl-org .og-tile.sel .og-check{background:#2563eb;border-color:#2563eb}
  #pl-org .og-tile.sel .og-check::after{content:'';width:6px;height:11px;border:solid #fff;border-width:0 2.5px 2.5px 0;transform:rotate(45deg) translate(-1px,-1px)}
  #pl-org .og-rot{position:absolute;top:6px;right:6px;font-size:10px;font-weight:700;color:#0369a1;background:#e0f2fe;border-radius:6px;padding:1px 5px;z-index:2}
  #pl-org .og-num{font-size:12px;font-weight:600;color:#475569}
  #pl-org .og-tile.cur .og-num{color:#dc2626}
  #pl-org .og-tile.dragging{opacity:.3}
  #pl-org .og-ins{position:absolute;width:4px;border-radius:2px;background:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.2);pointer-events:none;display:none;z-index:5}
  #pl-org-ghost{position:fixed;z-index:90;pointer-events:none;width:96px;transform:translate(-50%,-60%) rotate(-3deg);filter:drop-shadow(0 10px 18px rgba(15,23,42,.3))}
  #pl-org-ghost .og-page{position:absolute;left:50%;top:50%;max-width:none;max-height:none;margin:0;background:#fff;overflow:hidden;box-shadow:0 1px 3px rgba(15,23,42,.18),0 0 0 1px rgba(15,23,42,.06);transform-origin:50% 50%}
  #pl-org-ghost .og-page img,#pl-org-ghost .og-page canvas{display:block;width:100%;height:auto}
  #pl-org-ghost .og-count{position:absolute;top:-8px;right:-8px;background:#2563eb;color:#fff;font-size:12px;font-weight:700;border-radius:999px;min-width:24px;height:24px;display:flex;align-items:center;justify-content:center;padding:0 6px}
  #pl-org .og-help{font-size:11px;color:#64748b;padding:0 2px 10px}
  #pl-org .og-zoom{display:flex;align-items:center;gap:4px}
  #pl-org .og-n{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:currentColor;font-size:10px;font-weight:700}
  #pl-org .og-n[hidden]{display:none}
  #pl-org .og-n>span{color:#fff}
  #pl-org .og-btn.primary .og-n>span{color:#dc2626}
  #pl-org .og-cm{position:absolute;bottom:6px;right:6px;font-size:10px;font-weight:700;color:#92400e;background:#fef3c7;border-radius:6px;padding:1px 5px;z-index:2}
  /* Narrow screens (Fold cover screen, split screen): wrap the actions instead of hiding them off the edge */
  @media (max-width:600px){
    #pl-org .og-head{padding:8px 10px;gap:6px}
    #pl-org .og-head .og-btn{padding:0 9px}
    #pl-org .og-bar{flex-wrap:wrap;overflow-x:visible;padding:8px 10px;gap:6px}
    #pl-org .og-bar .og-btn{flex:1 1 auto;padding:0 9px}
  }
  `;
  document.head.appendChild(css);

  const icon = n => ({
    rl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    rr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
    del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>',
    add: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    all: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/></svg>'
  }[n]);

  let root = null, selected = new Set(), lastTapped = null, thumbIO = null;
  const thumbCache = new Map();   // page.id -> dataURL / HTMLElement source
  let tileSize = parseInt(localStorage.getItem('sdpdf.orgSize') || '0', 10) || (innerWidth < 500 ? 120 : 150);

  function doc() { return getActiveDoc(); }

  // ---------------------------------------------------------------- thumbnails
  let queue = [], running = 0;
  function enqueue(job) { queue.push(job); pump(); }
  function pump() {
    while (running < 2 && queue.length) {
      const job = queue.shift(); running++;
      job().catch(() => {}).finally(() => { running--; pump(); });
    }
  }
  // Cache key changes when the page's marks change, so a new highlight shows up in the grid.
  function thumbKey(p) {
    const a = p.annotations || [];
    if (!a.length) return p.id;
    const j = JSON.stringify(a); let h = 0;
    for (let i = 0; i < j.length; i += 3) h = (h * 31 + j.charCodeAt(i)) | 0;
    return p.id + ':' + a.length + ':' + j.length + ':' + h;
  }
  async function makeThumb(d, p) {
    const key = thumbKey(p);
    if (thumbCache.has(key)) return thumbCache.get(key);
    let out = null;
    // Pages with highlights, drawings, notes, signatures or redactions: draw them the way they will be
    // saved, so the grid shows what you marked.
    if ((p.annotations || []).length && typeof renderPageToOffscreenCanvas === 'function') {
      try {
        let scale = 0.5;
        if (p.sourcePdfDocId && p.sourcePageNumber && pdfJsRegistry[p.sourcePdfDocId]) {
          const v1 = (await pdfJsRegistry[p.sourcePdfDocId].getPage(p.sourcePageNumber)).getViewport({ scale: 1 });
          scale = Math.min(3, (260 * Math.min(2, devicePixelRatio || 1)) / Math.max(v1.width, v1.height));
        } else if (p.blank) scale = (260 * Math.min(2, devicePixelRatio || 1)) / Math.max(p.blank.w, p.blank.h);
        const cv = await renderPageToOffscreenCanvas(d, p, Math.max(0, d.pages.indexOf(p)), scale);
        if (cv && cv.width) out = { kind: 'img', src: cv.toDataURL('image/jpeg', 0.82), w: cv.width, h: cv.height };
      } catch (e) { out = null; }
    }
    if (out) { thumbCache.set(key, out); return out; }
    if (p.sourcePdfDocId && p.sourcePageNumber && pdfJsRegistry[p.sourcePdfDocId]) {
      const pg = await pdfJsRegistry[p.sourcePdfDocId].getPage(p.sourcePageNumber);
      const v1 = pg.getViewport({ scale: 1 });
      const scale = Math.min(3, (260 * Math.min(2, devicePixelRatio || 1)) / Math.max(v1.width, v1.height));
      const vp = pg.getViewport({ scale });
      const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
      await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      out = { kind: 'img', src: cv.toDataURL('image/jpeg', 0.82), w: vp.width, h: vp.height };
    } else if (p.imageDataUrl) {
      out = { kind: 'img', src: p.imageDataUrl };
    } else {
      out = { kind: 'html', html: p.html || '' };
    }
    thumbCache.set(key, out);
    return out;
  }
  function paintThumb(box, t) {
    box.innerHTML = '';
    if (t.kind === 'img') {
      const img = new Image(); img.src = t.src; img.alt = ''; img.draggable = false; box.appendChild(img);
    } else {
      // Mini copy of an HTML page (built-in samples / blank pages), scaled down from 740px.
      box.style.width = '86%';
      const inner = document.createElement('div');
      inner.style.cssText = 'width:740px;transform-origin:0 0;pointer-events:none;background:#fff';
      inner.innerHTML = t.html;
      box.appendChild(inner);
      requestAnimationFrame(() => {
        const k = box.clientWidth / 740; inner.style.transform = `scale(${k})`;
        box.style.height = Math.min(inner.scrollHeight * k, box.parentElement.clientHeight * 0.86) + 'px';
      });
    }
  }
  function fitRotation(box, rot) {
    // Rotate the page picture inside its square-ish slot, shrinking it so a sideways page still fits.
    const r = ((rot % 360) + 360) % 360;
    if (r === 90 || r === 270) {
      const w = box.offsetWidth, h = box.offsetHeight, slot = box.parentElement;
      const k = Math.min(1, (slot.clientWidth * 0.86) / (h || 1), (slot.clientHeight * 0.86) / (w || 1));
      box.style.transform = `rotate(${r}deg) scale(${k})`;
    } else box.style.transform = r ? `rotate(${r}deg)` : '';
  }

  // ---------------------------------------------------------------- blank pages
  // A blank page takes the size of the page before it (A4 if there is none), and is saved as a
  // real empty page of that size — not a short strip with placeholder text.
  const blankHtml = (w, h) => `<div class="sdpdf-blank" style="width:100%;aspect-ratio:${w}/${h};background:#fff"></div>`;
  function makeBlank(w, h) {
    return { id: uid('p-blank'), rotation: 0, annotations: [], textExtracted: true, plainText: '', blank: { w, h }, html: blankHtml(w, h) };
  }
  async function pageSize(p) {
    if (!p) return null;
    if (p.blank) return { w: p.blank.w, h: p.blank.h };
    if (p.sourcePdfDocId && p.sourcePageNumber && pdfJsRegistry[p.sourcePdfDocId]) {
      const pg = await pdfJsRegistry[p.sourcePdfDocId].getPage(p.sourcePageNumber);
      const v = pg.getViewport({ scale: 1 });
      return { w: Math.round(v.width * 100) / 100, h: Math.round(v.height * 100) / 100 };
    }
    return null;
  }
  async function blankPageFor(d, refIdx) {
    let size = null;
    const n = d.pages.length;
    // the page before the insert point, else the one after, else any sized page
    const order = [refIdx, refIdx + 1, ...d.pages.map((_, i) => i)].filter(i => i >= 0 && i < n);
    for (const i of order) { try { size = await pageSize(d.pages[i]); } catch (e) {} if (size) break; }
    if (!size) size = { w: 595, h: 842 };
    return makeBlank(size.w, size.h);
  }
  // Blank pages made by older versions were a short strip with "New Blank Page" written on it.
  function upgradeOldBlank(p) {
    if (p && !p.blank && /^p-blank/.test(p.id || '') && /min-h-\[420px\]/.test(p.html || '')) {
      p.blank = { w: 595, h: 842 }; p.html = blankHtml(595, 842);
      if (/^Blank page added by user\.?$/.test(p.plainText || '')) p.plainText = '';
      return true;
    }
    return false;
  }
  window.sdpdfBlankPage = blankPageFor;
  window.sdpdfUpgradeOldBlank = upgradeOldBlank;

  // ---------------------------------------------------------------- render
  function open() {
    if (root) { render(); return; }
    selected = new Set(); lastTapped = null;
    root = document.createElement('div'); root.id = 'pl-org';
    root.innerHTML = `
      <div class="og-head">
        <div class="og-title"><span id="og-name"></span><div class="og-sub" id="og-sub"></div></div>
        <div class="og-zoom"><button class="og-btn" id="og-zo" title="Smaller thumbnails">${icon('minus')}</button><button class="og-btn" id="og-zi" title="Bigger thumbnails">${icon('add')}</button></div>
        <button class="og-btn" id="og-undo" title="Undo">${icon('undo')}</button>
        <button class="og-btn primary" id="og-done">Done</button>
      </div>
      <div class="og-bar">
        <button class="og-btn" id="og-all">${icon('all')}<span id="og-all-l">Select all</span></button>
        <button class="og-btn" id="og-rl" title="Rotate left">${icon('rl')}Left</button>
        <button class="og-btn" id="og-rr" title="Rotate right">${icon('rr')}Right</button>
        <button class="og-btn danger" id="og-del">${icon('del')}Delete<span class="og-n" id="og-del-n" hidden><span></span></span></button>
        <button class="og-btn" id="og-ext">${icon('ext')}Extract<span class="og-n" id="og-ext-n" hidden><span></span></span></button>
        <button class="og-btn" id="og-add">${icon('add')}Blank page</button>
      </div>
      <div class="og-scroll" id="og-scroll">
        <div class="og-help" id="og-help"></div>
        <div class="og-grid" id="og-grid"></div>
        <div class="og-ins" id="og-ins"></div>
      </div>`;
    document.body.appendChild(root);
    $('og-done').onclick = close;
    $('og-undo').onclick = () => { if (window.sdpdfUndo) { window.sdpdfUndo(); selected.clear(); setTimeout(render, 30); } };
    $('og-all').onclick = () => { const d = doc(); if (selected.size === d.pages.length) selected.clear(); else d.pages.forEach(p => selected.add(p.id)); refreshSel(); };
    $('og-rl').onclick = () => rotateSel(-90);
    $('og-rr').onclick = () => rotateSel(90);
    $('og-del').onclick = deleteSel;
    $('og-ext').onclick = extractSel;
    $('og-add').onclick = addBlank;
    $('og-zi').onclick = () => setSize(tileSize + 30);
    $('og-zo').onclick = () => setSize(tileSize - 30);
    bindDrag();
    render();
  }
  function close() {
    if (!root) return;
    root.remove(); root = null; if (thumbIO) thumbIO.disconnect();
    try { renderAll(); } catch (e) {}
    const t = $(`pdf-page-wrap-${state.currentPage}`); if (t) t.scrollIntoView({ block: 'start' });
  }
  function setSize(n) {
    tileSize = Math.max(80, Math.min(320, n)); localStorage.setItem('sdpdf.orgSize', String(tileSize));
    $('og-grid').style.setProperty('--og-size', tileSize + 'px');
    document.querySelectorAll('#og-grid .og-page').forEach(b => { const p = doc().pages[+b.closest('.og-tile').dataset.i]; if (p) requestAnimationFrame(() => fitRotation(b, p.rotation || 0)); });
  }

  function render() {
    if (!root) return;
    const d = doc();
    const ids = new Set(d.pages.map(p => p.id));
    [...selected].forEach(id => { if (!ids.has(id)) selected.delete(id); });
    $('og-name').textContent = d.name;
    $('og-help').textContent = (matchMedia('(pointer:coarse)').matches
      ? 'Tap pages to select. Press and hold a page, then drag to move it. Double-tap to open.'
      : 'Click a page to select it (Ctrl-click to add or remove, Shift-click for a range). Drag pages to move them. Double-click to open.');
    const grid = $('og-grid');
    grid.style.setProperty('--og-size', tileSize + 'px');
    grid.innerHTML = '';
    if (thumbIO) thumbIO.disconnect();
    thumbIO = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return; thumbIO.unobserve(e.target);
      const i = +e.target.dataset.i, p = doc().pages[i]; if (!p) return;
      const box = e.target.querySelector('.og-page');
      enqueue(async () => { const t = await makeThumb(doc(), p); if (!box.isConnected) return; paintThumb(box, t); const done = () => fitRotation(box, p.rotation || 0); const im = box.querySelector('img'); if (im && !im.complete) im.onload = done; else requestAnimationFrame(done); });
    }), { root: $('og-scroll'), rootMargin: '400px 0px' });
    d.pages.forEach((p, i) => {
      const t = document.createElement('div');
      t.className = 'og-tile' + (selected.has(p.id) ? ' sel' : '') + (i === state.currentPage ? ' cur' : '');
      t.dataset.i = i; t.dataset.id = p.id;
      const r = ((p.rotation || 0) % 360 + 360) % 360;
      const nc = (d.comments || []).filter(c => c.pageIndex === i).length;
      t.innerHTML = `<div class="og-thumb"><div class="og-check"></div>${r ? `<div class="og-rot">${r}°</div>` : ''}${nc ? `<div class="og-cm" title="${nc} comment${nc === 1 ? '' : 's'}">${nc} note${nc === 1 ? '' : 's'}</div>` : ''}<div class="og-page"><div class="og-ph"></div></div></div><div class="og-num">${i + 1}</div>`;
      grid.appendChild(t);
      const cached = thumbCache.get(thumbKey(p));
      if (cached) { const box = t.querySelector('.og-page'); paintThumb(box, cached); requestAnimationFrame(() => fitRotation(box, r)); }
      else thumbIO.observe(t);
    });
    refreshSel();
  }
  function refreshSel() {
    if (!root) return;
    const d = doc(), n = selected.size;
    document.querySelectorAll('#og-grid .og-tile').forEach(t => t.classList.toggle('sel', selected.has(t.dataset.id)));
    $('og-sub').textContent = `${d.pages.length} page${d.pages.length === 1 ? '' : 's'}` + (n ? ` · ${n} selected` : '');
    $('og-all-l').textContent = n === d.pages.length ? 'Select none' : 'Select all';
    ['og-rl', 'og-rr', 'og-del', 'og-ext'].forEach(id => { $(id).disabled = !n; });
    // Show how many pages Delete / Extract will act on, so pages selected earlier (maybe scrolled out
    // of view) are never removed by surprise.
    ['og-del-n', 'og-ext-n'].forEach(id => { const b = $(id); b.hidden = n < 1; b.firstChild.textContent = n; });
    $('og-del').title = n ? `Delete ${n} selected page${n === 1 ? '' : 's'}` : 'Delete';
  }

  // ---------------------------------------------------------------- page operations
  // Keep comments and bookmarks attached to the right page after pages move or are deleted.
  function remap(d, oldPages) {
    const newIdx = new Map(d.pages.map((p, i) => [p.id, i]));
    const map = oldPages.map(p => newIdx.has(p.id) ? newIdx.get(p.id) : -1);
    if (Array.isArray(d.comments)) d.comments = d.comments.filter(c => map[c.pageIndex] !== -1 && map[c.pageIndex] !== undefined).map(c => ({ ...c, pageIndex: map[c.pageIndex] }));
    if (Array.isArray(d.bookmarks)) d.bookmarks = d.bookmarks.filter(b => map[b.pageIndex] !== -1 && map[b.pageIndex] !== undefined).map(b => ({ ...b, pageIndex: map[b.pageIndex] }));
    const cur = oldPages[state.currentPage];
    state.currentPage = cur && newIdx.has(cur.id) ? newIdx.get(cur.id) : Math.min(state.currentPage, d.pages.length - 1);
  }
  function commit(msg) {
    try { schedulePersist(); } catch (e) {}
    try { renderPages(); renderReaderHeader(); } catch (e) {}
    render();
    if (msg) showToast(msg, 'success');
  }
  function rotateSel(delta) {
    const d = doc(); let n = 0;
    d.pages.forEach(p => { if (selected.has(p.id)) { p.rotation = (((p.rotation || 0) + delta) % 360 + 360) % 360; n++; } });
    if (!n) return;
    try { schedulePersist(); } catch (e) {}
    try { renderPages(); } catch (e) {}
    // Update tiles in place so the grid doesn't jump.
    document.querySelectorAll('#og-grid .og-tile').forEach(t => {
      const p = d.pages[+t.dataset.i]; if (!p || !selected.has(p.id)) return;
      const box = t.querySelector('.og-page'); fitRotation(box, p.rotation);
      let b = t.querySelector('.og-rot');
      if (p.rotation) { if (!b) { b = document.createElement('div'); b.className = 'og-rot'; t.querySelector('.og-thumb').appendChild(b); } b.textContent = p.rotation + '°'; } else if (b) b.remove();
    });
    showToast(`Rotated ${n} page${n === 1 ? '' : 's'} ${delta < 0 ? 'left' : 'right'}`, 'success');
  }
  function deleteSel() {
    const d = doc(), n = selected.size; if (!n) return;
    if (n >= d.pages.length) { showToast('A PDF needs at least one page — leave one page unselected', 'error'); return; }
    const old = d.pages.slice();
    d.pages = d.pages.filter(p => !selected.has(p.id));
    remap(d, old); selected.clear();
    commit(`Deleted ${n} page${n === 1 ? '' : 's'} — tap ↶ to undo`);
  }
  function movePages(ids, beforeIdx) {
    const d = doc(), old = d.pages.slice();
    const moving = old.filter(p => ids.has(p.id));
    if (!moving.length) return;
    let pos = 0; for (let i = 0; i < beforeIdx && i < old.length; i++) if (!ids.has(old[i].id)) pos++;
    const rest = old.filter(p => !ids.has(p.id));
    rest.splice(pos, 0, ...moving);
    if (rest.every((p, i) => p === old[i])) { render(); return; }
    d.pages = rest; remap(d, old);
    commit(moving.length === 1 ? `Moved page to position ${rest.indexOf(moving[0]) + 1}` : `Moved ${moving.length} pages`);
  }
  async function extractSel() {
    const d = doc(); if (!selected.size) return;
    const idxs = d.pages.map((p, i) => selected.has(p.id) ? i : -1).filter(i => i >= 0);
    const label = idxs.length === 1 ? `_Page${idxs[0] + 1}` : `_Pages${idxs[0] + 1}-${idxs[idxs.length - 1] + 1}`;
    const tempDoc = {
      id: uid('doc-extract'), name: d.name.replace(/\.pdf$/i, '') + label + '.pdf',
      metadata: { ...(d.metadata || {}) },
      comments: (d.comments || []).filter(c => idxs.includes(c.pageIndex)).map(c => ({ ...c, pageIndex: idxs.indexOf(c.pageIndex) })),
      pages: idxs.map(i => JSON.parse(JSON.stringify(d.pages[i]))), sourceFormDocId: d.id
    };
    close();
    await materializeAndOpenBinaryPdf(tempDoc, `Extracted ${idxs.length} page${idxs.length === 1 ? '' : 's'}`);
  }
  async function addBlank() {
    const d = doc(), old = d.pages.slice();
    const idxs = d.pages.map((p, i) => selected.has(p.id) ? i : -1).filter(i => i >= 0);
    const at = idxs.length ? idxs[idxs.length - 1] + 1 : d.pages.length;
    const p = await blankPageFor(d, at - 1);
    if (doc() !== d) return;
    d.pages.splice(at, 0, p); remap(d, old);
    selected.clear(); selected.add(p.id);
    commit(`Blank page added as page ${at + 1}`);
    const t = document.querySelector(`#og-grid .og-tile[data-id="${p.id}"]`); if (t) t.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function openPage(i) { state.currentPage = i; close(); }

  // ---------------------------------------------------------------- select + drag
  function bindDrag() {
    const scroll = $('og-scroll'), grid = $('og-grid'), ins = $('og-ins');
    let s = null;   // gesture state
    let lastTap = { t: 0, i: -1 };

    const tileAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest && el.closest('#og-grid .og-tile'); };
    function dropIndex(x, y) {
      const tiles = [...grid.children]; if (!tiles.length) return 0;
      let best = null, bestD = Infinity;
      tiles.forEach((t, i) => {
        const r = t.getBoundingClientRect();
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dd = dy * 4 + dx;
        if (dd < bestD) { bestD = dd; best = { i, r }; }
      });
      return best.i + (x > best.r.left + best.r.width / 2 ? 1 : 0);
    }
    function showIns(idx) {
      const tiles = grid.children, sr = scroll.getBoundingClientRect(), gap = 6;
      let r, left;
      if (idx < tiles.length) { r = tiles[idx].getBoundingClientRect(); left = r.left - gap; }
      else { r = tiles[tiles.length - 1].getBoundingClientRect(); left = r.right + gap - 4; }
      ins.style.display = 'block';
      ins.style.left = (left - sr.left + scroll.scrollLeft) + 'px';
      ins.style.top = (r.top - sr.top + scroll.scrollTop) + 'px';
      ins.style.height = r.height * 0.82 + 'px';
    }
    function startDrag() {
      const d = doc(), p = d.pages[s.i];
      s.dragging = true;
      if (!selected.has(p.id)) { s.ids = new Set([p.id]); } else s.ids = new Set(selected);
      grid.querySelectorAll('.og-tile').forEach(t => { if (s.ids.has(t.dataset.id)) t.classList.add('dragging'); });
      const g = document.createElement('div'); g.id = 'pl-org-ghost';
      // The ghost lives on <body>, outside #pl-org, so it must carry its own size: copy the
      // thumbnail's exact layout box (HTML pages are a 740px-wide inner scaled down, so a plain
      // innerHTML copy grows to full page height), then shrink the whole copy to a small preview.
      const src = s.tile.querySelector('.og-page');
      const bw = src.offsetWidth || 100, bh = src.offsetHeight || 130;
      const rot = (((p.rotation || 0) % 360) + 360) % 360, side = rot === 90 || rot === 270;
      const vw = side ? bh : bw, vh = side ? bw : bh;
      const f = Math.min(1, 110 / Math.max(vw, vh, 1));
      g.style.width = Math.round(vw * f) + 'px'; g.style.height = Math.round(vh * f) + 'px';
      const pg = src.cloneNode(true);
      pg.style.width = bw + 'px'; pg.style.height = bh + 'px';
      pg.style.transform = `translate(-50%,-50%) scale(${f}) rotate(${rot}deg)`;
      g.appendChild(pg);
      if (s.ids.size > 1) { const c = document.createElement('div'); c.className = 'og-count'; c.textContent = s.ids.size; g.appendChild(c); }
      document.body.appendChild(g); s.ghost = g;
      try { navigator.vibrate && navigator.vibrate(15); } catch (e) {}
      moveDrag(s.x, s.y);
    }
    function moveDrag(x, y) {
      s.x = x; s.y = y;
      s.ghost.style.left = x + 'px'; s.ghost.style.top = y + 'px';
      s.target = dropIndex(x, y); showIns(s.target);
      // auto-scroll near the edges
      const r = scroll.getBoundingClientRect(), edge = 70;
      s.vy = y < r.top + edge ? -Math.ceil((r.top + edge - y) / 6) : y > r.bottom - edge ? Math.ceil((y - (r.bottom - edge)) / 6) : 0;
      if (s.vy && !s.raf) { const tick = () => { if (!s || !s.dragging || !s.vy) { if (s) s.raf = 0; return; } scroll.scrollTop += s.vy; s.target = dropIndex(s.x, s.y); showIns(s.target); s.raf = requestAnimationFrame(tick); }; s.raf = requestAnimationFrame(tick); }
    }
    function endDrag(commitIt) {
      if (!s) return;
      clearTimeout(s.timer);
      if (s.dragging) {
        if (s.ghost) s.ghost.remove(); ins.style.display = 'none';
        grid.querySelectorAll('.og-tile.dragging').forEach(t => t.classList.remove('dragging'));
        if (commitIt && s.target != null) movePages(s.ids, s.target);
      }
      s = null;
    }
    function tap(i, e, touch) {
      const d = doc(), p = d.pages[i]; if (!p) return;
      const now = Date.now();
      if (lastTap.i === i && now - lastTap.t < 330) { lastTap = { t: 0, i: -1 }; openPage(i); return; }
      lastTap = { t: now, i };
      if (e.shiftKey && lastTapped != null) {
        const a = Math.min(lastTapped, i), b = Math.max(lastTapped, i);
        if (!(e.ctrlKey || e.metaKey)) selected.clear();
        for (let k = a; k <= b; k++) selected.add(d.pages[k].id);
      } else if (touch || e.ctrlKey || e.metaKey) {
        // Phones: tapping toggles, so several pages can be picked one by one. Desktop: Ctrl/⌘-click.
        if (selected.has(p.id)) selected.delete(p.id); else selected.add(p.id);
      } else {
        // Desktop: a plain click selects just this page (click it again to clear), as in Acrobat
        const only = selected.size === 1 && selected.has(p.id);
        selected.clear(); if (!only) selected.add(p.id);
      }
      lastTapped = i; refreshSel();
    }

    grid.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      const tile = e.target.closest('.og-tile'); if (!tile) return;
      s = { id: e.pointerId, tile, i: +tile.dataset.i, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', dragging: false, moved: false };
      if (s.touch) s.timer = setTimeout(() => { if (s && !s.moved) startDrag(); }, 280);
    });
    window.addEventListener('pointermove', e => {
      if (!s || e.pointerId !== s.id) return;
      const dist = Math.hypot(e.clientX - s.sx, e.clientY - s.sy);
      if (s.dragging) { e.preventDefault(); moveDrag(e.clientX, e.clientY); return; }
      if (dist > 8) {
        s.moved = true; clearTimeout(s.timer);
        if (!s.touch) { s.x = e.clientX; s.y = e.clientY; startDrag(); }
        else s = null;            // a finger moving before the hold = scrolling
      }
    }, { passive: false });
    // While a finger drag is active, stop the page from scrolling under it.
    window.addEventListener('touchmove', e => { if (s && s.dragging) e.preventDefault(); }, { passive: false });
    window.addEventListener('pointerup', e => {
      if (!s || e.pointerId !== s.id) return;
      if (s.dragging) { endDrag(true); return; }
      const wasMoved = s.moved, i = s.i; clearTimeout(s.timer); s = null;
      if (!wasMoved) tap(i, e, e.pointerType !== 'mouse');
    });
    window.addEventListener('pointercancel', e => { if (s && e.pointerId === s.id) endDrag(!!(s && s.dragging)); });
    grid.addEventListener('contextmenu', e => e.preventDefault());
    root.addEventListener('keydown', e => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) { e.preventDefault(); deleteSel(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); doc().pages.forEach(p => selected.add(p.id)); refreshSel(); }
    });
    root.tabIndex = -1; root.focus();
  }

  // ---------------------------------------------------------------- hook into the app
  // "Organize" (top pill), "Pages" (bottom bar) and the Organize Pages tool all open the grid.
  const prevPanel = renderToolPanel;
  renderToolPanel = function () {
    if (state.activePanel === 'organize') { state.activePanel = null; prevPanel.apply(this, arguments); try { renderReaderHeader(); } catch (e) {} open(); return; }
    return prevPanel.apply(this, arguments);
  };
  window.sdpdfOpenOrganizer = open;
  window.sdpdfCloseOrganizer = close;
  window.sdpdfOrganizerOpen = () => !!root;

  // ---------------------------------------------------------------- reader: sideways pages
  // A page turned 90°/270° used to spill over its neighbours. Shrink it to the column width
  // and pull the gap closed so it sits in the page list like a landscape page.
  const ro = new ResizeObserver(entries => entries.forEach(en => fixCard(en.target)));
  function fixCard(card) {
    const wrap = card.parentElement; if (!wrap) return;
    const r = ((parseInt(card.dataset.rot || '0', 10) % 360) + 360) % 360;
    if (r !== 90 && r !== 270) return;
    const w = card.offsetWidth, h = card.offsetHeight; if (!w || !h) return;
    const k = Math.min(1, w / h);
    card.style.transform = `rotate(${r}deg) scale(${k})`;
    const visualH = w * k, extra = (h - visualH) / 2;
    card.style.marginTop = card.style.marginBottom = (-extra) + 'px';
  }
  const prevPages = renderPages;
  renderPages = function () {
    try { const d0 = getActiveDoc(); if (d0 && d0.pages.some(upgradeOldBlank)) { try { schedulePersist(); } catch (e) {} } } catch (e) {}
    const out = prevPages.apply(this, arguments);
    try {
      const d = getActiveDoc();
      d.pages.forEach((p, i) => {
        const wrap = document.getElementById(`pdf-page-wrap-${i}`); if (!wrap) return;
        const card = wrap.querySelector('.pdf-page-card'); if (!card) return;
        const r = ((p.rotation || 0) % 360 + 360) % 360;
        card.dataset.rot = r;
        if (r === 90 || r === 270) { ro.observe(card); fixCard(card); }
      });
    } catch (e) {}
    return out;
  };
})();
