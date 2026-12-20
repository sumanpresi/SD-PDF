/* SD-PDF Zoom — pinch to zoom on touch screens, Ctrl + mouse wheel / Ctrl +/-/0 on computers,
 * double-tap to zoom, and sharp re-rendering of pages at the new size.
 * Loaded after the main app script; uses its globals (state, renderPages, renderPdfJsPageIntoSlot,
 * pdfJsRegistry, getActiveDoc).
 */
(function () {
  'use strict';
  const MIN = 0.5, MAX = 4;
  const vp = () => document.getElementById('pdf-viewport');
  const ct = () => document.getElementById('pdf-pages-container');
  const isTouch = matchMedia('(pointer: coarse)').matches;

  // ---------- Layout ----------
  function baseWidth() {
    const v = vp();
    const w = (v && v.clientWidth) || window.innerWidth;
    // use the page area's real side padding (it follows the window width, not the area's width,
    // so guessing from the area width over-sized the page whenever a side panel was open)
    let pad = w < 640 ? 24 : 64;
    if (v) { const cs = getComputedStyle(v); const p = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0); if (p > 0) pad = p; }
    return Math.max(220, Math.min(740, w - pad));
  }
  function pageWidth() { return Math.round(baseWidth() * state.zoom); }

  function applyZoomLayout() {
    const v = vp(), c = ct();
    if (!v || !c) return;
    const W = pageWidth();
    v.style.alignItems = 'flex-start';
    v.style.touchAction = 'pan-x pan-y';          // we handle pinch ourselves
    c.style.maxWidth = 'none';
    c.style.width = W + 'px';
    c.style.marginLeft = c.style.marginRight = 'auto';
    c.querySelectorAll('.pdf-page-card').forEach(card => {
      card.style.maxWidth = 'none';
      card.style.width = W + 'px';
      card.style.minHeight = Math.round(Math.min(480, W * 0.65)) + 'px';
    });
    c.querySelectorAll('[id^="pdf-page-wrap-"] > div:first-child:not(.pdf-page-card)').forEach(bar => { bar.style.maxWidth = W + 'px'; });
    const ind = document.getElementById('zoom-indicator');
    if (ind) ind.textContent = Math.round(state.zoom * 100) + '%';
  }

  // Keep layout after every normal re-render of the pages.
  const origRenderPages = renderPages;
  renderPages = function () { origRenderPages.apply(this, arguments); applyZoomLayout(); };

  // ---------- Sharp rendering ----------
  const origRenderSlot = renderPdfJsPageIntoSlot;
  async function desiredScale(pageObj, slot) {
    const proxy = pdfJsRegistry[pageObj.sourcePdfDocId];
    const pg = await proxy.getPage(pageObj.sourcePageNumber);
    const vp1 = pg.getViewport({ scale: 1 });
    const cssW = (slot && slot.clientWidth) || pageWidth();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    let s = Math.ceil((cssW * dpr / vp1.width) * 2) / 2;              // steps of 0.5 to limit re-renders
    const cap = (isTouch ? 3000 : 4096) / Math.max(vp1.width, vp1.height); // memory limit per page
    return Math.max(1, Math.min(s, cap));
  }
  // Last rendered image of each page: shown instantly when the pages are rebuilt, so nothing flickers
  const snapCache = new Map();
  const snapKey = (pageObj) => pageObj.sourcePdfDocId + ':' + pageObj.sourcePageNumber;
  function showSnapshot(pageObj, slotEl) {
    const src = snapCache.get(snapKey(pageObj));
    if (!src || !src.width || slotEl.querySelector('canvas')) return false;   // width 0: let go to save memory
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height; c.className = src.className;
    c.getContext('2d').drawImage(src, 0, 0);
    slotEl.replaceChildren(c);
    return true;
  }
  function remember(pageObj, slotEl) {
    const cv = slotEl.querySelector('canvas');
    if (!cv) return;
    snapCache.delete(snapKey(pageObj)); snapCache.set(snapKey(pageObj), cv);
    // Each kept picture is up to ~20 MB, and these stay in memory even after the page is gone:
    // keep only the few needed to redraw the screen without flicker (was 40, about 800 MB).
    while (snapCache.size > SNAP_KEEP) snapCache.delete(snapCache.keys().next().value);
    if (window.sdpdfCanvasBudget) window.sdpdfCanvasBudget.schedule();
  }
  const SNAP_KEEP = isTouch ? 6 : 12;
  renderPdfJsPageIntoSlot = async function (doc, pageObj, slotEl, scale) {
    if (pageObj && pageObj.sourcePdfDocId && slotEl && !slotEl.dataset.renderedScale) showSnapshot(pageObj, slotEl);   // instantly, before any waiting
    let s = scale;
    try { if (pageObj && pageObj.sourcePdfDocId && pdfJsRegistry[pageObj.sourcePdfDocId]) s = await desiredScale(pageObj, slotEl); } catch (e) {}
    if (!pageObj || !pageObj.sourcePdfDocId || !slotEl || slotEl.dataset.renderedScale === String(s)) return origRenderSlot(doc, pageObj, slotEl, s);
    showSnapshot(pageObj, slotEl);
    // Render off-screen, then swap in: the page never goes blank
    const tmp = document.createElement('div');
    tmp.className = slotEl.className;
    tmp.style.width = (slotEl.clientWidth || pageWidth()) + 'px';
    const r = await origRenderSlot(doc, pageObj, tmp, s);
    if (slotEl.isConnected && tmp.childNodes.length) {
      slotEl.replaceChildren(...Array.from(tmp.childNodes));
      if (tmp.dataset.renderedScale) slotEl.dataset.renderedScale = tmp.dataset.renderedScale;
      remember(pageObj, slotEl);
    }
    return r;
  };

  let sharpenTimer = null, sharpening = false;
  function scheduleSharpen(delay) { clearTimeout(sharpenTimer); sharpenTimer = setTimeout(sharpenVisible, delay == null ? 300 : delay); }
  async function sharpenVisible() {
    if (sharpening) { scheduleSharpen(400); return; }
    sharpening = true;
    try {
      const doc = getActiveDoc(), v = vp(), c = ct();
      if (!doc || !v || !c) return;
      const r = v.getBoundingClientRect();
      for (const slot of c.querySelectorAll('[data-page-index]')) {
        const sr = slot.getBoundingClientRect();
        if (sr.bottom < r.top - 200 || sr.top > r.bottom + 200 || sr.right < r.left - 200 || sr.left > r.right + 200) continue;
        if (!slot.dataset.renderedScale) continue;                     // not rendered yet: lazy loader will use the right size
        const page = doc.pages[+slot.dataset.pageIndex];
        if (!page || !page.sourcePdfDocId || !pdfJsRegistry[page.sourcePdfDocId]) continue;
        const s = await desiredScale(page, slot);
        if (String(s) === slot.dataset.renderedScale) continue;
        // Render off-screen, then swap in, so the page never flashes or jumps.
        const tmp = document.createElement('div');
        tmp.className = slot.className;
        tmp.style.width = slot.clientWidth + 'px';
        await origRenderSlot(doc, page, tmp, s);
        if (tmp.querySelector('canvas') && slot.isConnected) {
          slot.replaceChildren(...Array.from(tmp.childNodes));
          slot.dataset.renderedScale = String(s);
          remember(page, slot);
        }
      }
    } catch (e) { console.warn('sharpen', e); } finally { sharpening = false; }
  }

  // ---------- Zoom with a fixed focal point ----------
  function setZoom(z, fx, fy) {
    const v = vp(), c = ct();
    if (!v || !c) return;
    z = Math.min(MAX, Math.max(MIN, Math.round(z * 1000) / 1000));
    if (Math.abs(z - state.zoom) < 0.002) return;
    const r = v.getBoundingClientRect();
    if (fx == null) { fx = r.left + r.width / 2; fy = r.top + r.height / 3; }
    const px = fx - r.left, py = fy - r.top;
    const relX = (v.scrollLeft + px - c.offsetLeft) / Math.max(1, c.offsetWidth);
    const relY = (v.scrollTop + py - c.offsetTop) / Math.max(1, c.offsetHeight);
    state.zoom = z;
    applyZoomLayout();
    v.scrollLeft = c.offsetLeft + relX * c.offsetWidth - px;
    v.scrollTop = c.offsetTop + relY * c.offsetHeight - py;
    showBadge();
    scheduleSharpen();
  }
  window.sdpdfSetZoom = setZoom;

  // ---------- Small zoom badge (phones have no zoom buttons) ----------
  let badgeTimer = null;
  function showBadge() {
    let b = document.getElementById('pl-zoom-badge');
    if (!b) {
      b = document.createElement('button');
      b.id = 'pl-zoom-badge';
      b.title = 'Tap to fit page width';
      b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:76px;z-index:45;padding:6px 14px;border-radius:999px;background:rgba(15,23,42,.85);color:#fff;font:600 12px system-ui;opacity:0;transition:opacity .2s;pointer-events:none';
      b.onclick = () => setZoom(1);
      document.body.appendChild(b);
    }
    b.textContent = Math.round(state.zoom * 100) + '%' + (Math.abs(state.zoom - 1) > 0.01 ? '  ·  Fit' : '');
    b.style.opacity = '1'; b.style.pointerEvents = 'auto';
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { b.style.opacity = '0'; b.style.pointerEvents = 'none'; }, 1600);
  }

  // ---------- Wire up input ----------
  function bind() {
    const v = vp(), c = ct();
    if (!v || !c || v.dataset.zoomBound) return;
    v.dataset.zoomBound = '1';

    // Ctrl / ⌘ + mouse wheel (also laptop trackpad pinch, which Chrome sends as ctrl+wheel)
    v.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 1 : 0.0022;
      setZoom(state.zoom * Math.exp(-e.deltaY * unit), e.clientX, e.clientY);
    }, { passive: false });

    // Two-finger pinch: live preview with a CSS transform, then commit on release.
    let pinch = null, pinchEndedAt = 0;
    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
    // Listen on the whole document so a pinch still zooms the page when one finger lands on the
    // floating tools or the page margin; it only starts when at least one finger is on the PDF area.
    const onPdf = (t) => { const el = t && t.target; return !!(el && el.closest && el.closest('#pdf-viewport')); };
    document.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2 || !v.isConnected || !v.offsetParent) return;
      if (!Array.from(e.touches).some(onPdf)) return;
      const [a, b] = e.touches, m = mid(a, b), r = v.getBoundingClientRect();
      pinch = { d0: Math.max(10, dist(a, b)), z0: state.zoom, m0: m, s: 1, dx: 0, dy: 0 };
      const ox = v.scrollLeft + (m.x - r.left) - c.offsetLeft;
      const oy = v.scrollTop + (m.y - r.top) - c.offsetTop;
      c.style.transition = 'none';
      c.style.transformOrigin = `${ox}px ${oy}px`;
      c.style.willChange = 'transform';
      e.preventDefault();
    }, { passive: false });
    document.addEventListener('touchmove', (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const [a, b] = e.touches, m = mid(a, b);
      let s = dist(a, b) / pinch.d0;
      s = Math.min(MAX / pinch.z0, Math.max(MIN / pinch.z0, s));
      pinch.s = s; pinch.dx = m.x - pinch.m0.x; pinch.dy = m.y - pinch.m0.y;
      c.style.transform = `translate(${pinch.dx}px, ${pinch.dy}px) scale(${s})`;
    }, { passive: false });
    const endPinch = (e) => {
      if (!pinch || (e.touches && e.touches.length >= 2)) return;
      const p = pinch; pinch = null;
      c.style.transform = ''; c.style.transformOrigin = ''; c.style.willChange = '';
      setZoom(p.z0 * p.s, p.m0.x, p.m0.y);
      v.scrollLeft -= p.dx; v.scrollTop -= p.dy;
      lastTap = 0; pinchEndedAt = Date.now();
    };
    document.addEventListener('touchend', endPinch);
    document.addEventListener('touchcancel', endPinch);

    // Double-tap (touch) or double-click (mouse) in Select mode: zoom to 200% / back to fit
    let lastTap = 0, lastX = 0, lastY = 0;
    const isSelect = () => !state.cursorTool || state.cursorTool === 'select';
    const blocked = (t) => t.closest && t.closest('input,select,textarea,button,a,.acroform-overlay-field,[contenteditable]');
    v.addEventListener('touchend', (e) => {
      if (pinch || Date.now() - pinchEndedAt < 400 || e.changedTouches.length !== 1 || e.touches.length || !isSelect() || blocked(e.target)) return;
      const t = e.changedTouches[0], now = Date.now();
      if (now - lastTap < 300 && Math.hypot(t.clientX - lastX, t.clientY - lastY) < 30) {
        e.preventDefault();
        setZoom(state.zoom > 1.05 ? 1 : 2, t.clientX, t.clientY);
        lastTap = 0;
      } else { lastTap = now; lastX = t.clientX; lastY = t.clientY; }
    });
    v.addEventListener('dblclick', (e) => {
      if (isTouch || !isSelect() || blocked(e.target)) return;
      setZoom(state.zoom > 1.05 ? 1 : 2, e.clientX, e.clientY);
    });

    // Upgrade sharpness of pages scrolled into view after zooming
    v.addEventListener('scroll', () => { if (Math.abs(state.zoom - 1) > 0.01 || (window.devicePixelRatio || 1) > 1.5) scheduleSharpen(450); }, { passive: true });
  }

  // Keyboard: Ctrl/⌘ + plus / minus / 0
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (state.view === 'home' || !vp() || vp().offsetParent === null) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(state.zoom * 1.2); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); setZoom(state.zoom / 1.2); }
    else if (e.key === '0') { e.preventDefault(); setZoom(1); }
  });

  // Replace the old +/- buttons (limited to 55–180%) with the new zoom
  function rewireButtons() {
    [['btn-zoom-in', 1.25], ['btn-zoom-out', 0.8]].forEach(([id, f]) => {
      const b = document.getElementById(id);
      if (!b || b.dataset.zoomWired) return;
      const n = b.cloneNode(true); n.dataset.zoomWired = '1';
      b.replaceWith(n);
      n.addEventListener('click', () => setZoom(state.zoom * f));
    });
    const ind = document.getElementById('zoom-indicator');
    if (ind && !ind.dataset.zoomWired) { ind.dataset.zoomWired = '1'; ind.style.cursor = 'pointer'; ind.title = 'Fit page width'; ind.addEventListener('click', () => setZoom(1)); }
  }

  // Folding / unfolding the phone or resizing the window: re-fit pages
  let resizeTimer = null;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { applyZoomLayout(); scheduleSharpen(200); }, 150); });
  // Side panels (Tools, comment box, left drawer) change the page area without a window resize:
  // re-fit then too. Watch the outer (border-box) width so a scrollbar appearing can't loop.
  try {
    let lastW = 0;
    const ro = new ResizeObserver((entries) => {
      const e = entries[0], w = Math.round((e.borderBoxSize && e.borderBoxSize[0] ? e.borderBoxSize[0].inlineSize : e.contentRect.width));
      if (!w || Math.abs(w - lastW) < 3) return;
      const first = !lastW; lastW = w;
      if (first) return;
      clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { applyZoomLayout(); scheduleSharpen(200); }, 120);
    });
    const watch = () => { const v = vp(); if (v && !v.dataset.plFitRo) { v.dataset.plFitRo = '1'; ro.observe(v, { box: 'border-box' }); } };
    watch(); document.addEventListener('DOMContentLoaded', watch);
  } catch (e) {}

  function init() {
    bind(); rewireButtons(); applyZoomLayout();
    try { if (window.lucide) lucide.createIcons(); } catch (e) {}
    scheduleSharpen(800);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
