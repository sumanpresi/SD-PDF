/* SD-PDF Layout — makes the app fit every Galaxy Z Fold window:
 *  • cover screen (narrow), inner screen (almost square), split screen, pop-up window, landscape,
 *    Flex mode (half folded) — via classes on <html> that the CSS below reacts to;
 *  • folding quick-tools bar so it never covers the page on narrow windows;
 *  • page controls in the sub-bar that never scroll out of reach;
 *  • drag & drop: drop PDFs / photos from other apps to open them, drag tabs to reorder;
 *  • two SD-PDF windows side by side stay in sync instead of overwriting each other.
 * Loaded last; uses the core app's globals (state, renderAll, renderTabs, renderQuickTools, …).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const toast = (m, t) => { try { showToast(m, t); } catch (e) {} };
  const pref = (k, d) => { try { const v = localStorage.getItem('sdpdf.' + k); return v === null ? d : v; } catch (e) { return d; } };

  // ---------------------------------------------------------------------------
  // 1. Window classification
  // ---------------------------------------------------------------------------
  const mq = (q) => { try { return matchMedia(q).matches; } catch (e) { return false; } };
  let info = {};
  function classify() {
    const w = window.innerWidth, h = window.innerHeight;
    const sw = screen.width, sh = screen.height;   // CSS px of the whole display
    const fullW = Math.max(sw, sh), fullS = Math.min(sw, sh);
    // A window clearly smaller than the display = split screen or pop-up window
    const partial = (w * h) < (sw * sh) * 0.8 && !(Math.abs(w - sh) < 40 && Math.abs(h - sw) < 120);
    const compact = w < 600, medium = w >= 600 && w < 1024, wide = w >= 1024, short = h < 500;
    const flex = mq('(vertical-viewport-segments: 2)');
    const book = mq('(horizontal-viewport-segments: 2)');
    const squareDisplay = fullW / Math.max(1, fullS) < 1.35;   // Fold inner screen is nearly square
    let label;
    if (flex) label = 'Flex mode (half folded)';
    else if (book) label = 'Book posture (two halves)';
    else if (partial) label = 'Split screen or pop-up window';
    else if (fullS < 600) label = w > h ? 'Cover screen — landscape' : 'Cover screen';
    else if (squareDisplay) label = 'Inner screen (unfolded)';
    else if (wide) label = 'Large screen';
    else label = w > h ? 'Landscape' : 'Tablet';
    let reader = false; try { reader = state.view === 'reader'; } catch (e) {}
    const set = { 'lay-reader': reader && w < 768, 'lay-compact': compact, 'lay-medium': medium, 'lay-wide': wide, 'lay-short': short, 'win-partial': partial, 'fold-flex': flex, 'fold-book': book, 'lay-landscape': w > h };
    Object.entries(set).forEach(([c, on]) => root.classList.toggle(c, !!on));
    info = { w, h, label, mode: compact ? 'compact' : medium ? 'medium' : 'wide', partial, flex, book };
    applyQuickTools();
    const sz = $('sd-w-size'), md = $('sd-w-mode');
    if (sz) sz.textContent = `${w} × ${h}`;
    if (md) md.textContent = label;
  }
  let rT = null;
  const onResize = () => { clearTimeout(rT); rT = setTimeout(classify, 80); };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  if (window.visualViewport) visualViewport.addEventListener('resize', onResize);
  try { matchMedia('(vertical-viewport-segments: 2)').addEventListener('change', classify); matchMedia('(horizontal-viewport-segments: 2)').addEventListener('change', classify); } catch (e) {}
  try { if (navigator.devicePosture) navigator.devicePosture.addEventListener('change', classify); } catch (e) {}

  // ---------------------------------------------------------------------------
  // 2. Quick-tools bar: fold it on small windows, with a toggle to open it
  // ---------------------------------------------------------------------------
  let userQt = null;   // what the person chose with the toggle this session
  function effectiveQt() {
    const p = root.dataset.quickTools || pref('ui.quickTools', 'auto');
    if (p === 'hidden') return 'hidden';
    if (root.classList.contains('qt-docked')) return 'expanded';
    if (userQt) return userQt;
    if (p === 'expanded' || p === 'collapsed') return p;
    return (root.classList.contains('lay-compact') || root.classList.contains('lay-short')) ? 'collapsed' : 'expanded';
  }
  function ensureQtToggle() {
    const bar = $('floating-quick-tools'); if (!bar) return null;
    let t = $('qt-toggle');
    if (!t) {
      t = document.createElement('button');
      t.id = 'qt-toggle'; t.type = 'button';
      t.className = 'p-2 rounded-xl text-slate-500 hover:bg-slate-100 transition';
      t.addEventListener('click', () => { userQt = effectiveQt() === 'collapsed' ? 'expanded' : 'collapsed'; applyQuickTools(); });
      bar.insertBefore(t, bar.firstChild);
    }
    return t;
  }
  function markActiveTool() {
    let cur = 'select'; try { cur = state.cursorTool; } catch (e) {}
    document.querySelectorAll('#floating-quick-tools .quick-tool-btn').forEach(b => b.classList.toggle('qt-active', b.dataset.cursor === cur));
  }
  // Grip at the top of the quick-tools bar: drag it to move the bar anywhere over the page.
  // Position is kept (px from the reader's top-left) and clamped back on screen on resize.
  // Double-click / double-tap the grip to put the bar back in its default place.
  const QT_POS_KEY = 'sdpdf.qtPos';
  function qtSavedPos() { try { const v = JSON.parse(localStorage.getItem(QT_POS_KEY) || 'null'); return v && isFinite(v.x) && isFinite(v.y) ? v : null; } catch (e) { return null; } }
  function placeQt(x, y, save) {
    const bar = $('floating-quick-tools'); if (!bar) return;
    const host = bar.offsetParent || bar.parentElement; if (!host) return;
    // Keep the bar inside the visible page area: never under the right Tools panel, the left
    // drawer / comment box, or off screen. (The saved spot is kept, so it returns when they close.)
    const hr = host.getBoundingClientRect(), vp = $('pdf-viewport');
    const vr = vp && vp.offsetWidth ? vp.getBoundingClientRect() : hr;
    const minX = Math.max(4, vr.left - hr.left + 4), minY = Math.max(4, vr.top - hr.top + 4);
    const maxX = Math.max(minX, vr.right - hr.left - bar.offsetWidth - 16);   // 16: room for the scrollbar
    const maxY = Math.max(minY, vr.bottom - hr.top - bar.offsetHeight - 4);
    x = Math.round(Math.min(Math.max(minX, x), maxX)); y = Math.round(Math.min(Math.max(minY, y), maxY));
    bar.style.setProperty('left', x + 'px', 'important');
    bar.style.setProperty('top', y + 'px', 'important');
    if (save) try { localStorage.setItem(QT_POS_KEY, JSON.stringify({ x, y })); } catch (e) {}
  }
  function restoreQt() {
    if (qtDocked()) return;
    const p = qtSavedPos(), bar = $('floating-quick-tools'); if (!p || !bar || !bar.offsetWidth) return;
    // while the comment box is open the bar waits at the page's left edge, right beside the box
    placeQt(document.body.classList.contains('pl-cmt-open') ? -1e9 : p.x, p.y, false);
  }

  // Dock: put the quick tools into the left icon column (below Inspect & Strip) instead of floating
  // over the page. Desktop / wide windows only — on phones that column is hidden, so it floats there.
  const QT_DOCK_KEY = 'sdpdf.qtDock';
  const wide = matchMedia('(min-width: 768px)');
  const dockPref = () => { try { return localStorage.getItem(QT_DOCK_KEY) === '1'; } catch (e) { return false; } };
  function qtDocked() { return root.classList.contains('qt-docked'); }
  function railEl() { const r = document.querySelector('#view-reader > aside .left-rail-btn'); return r && r.parentElement; }
  function applyDock() {
    const bar = $('floating-quick-tools'), rail = railEl(); if (!bar || !rail) return;
    const want = dockPref() && wide.matches;
    const changed = want !== qtDocked() || (want && bar.parentElement !== rail) || (!want && bar.parentElement === rail);
    if (want && bar.parentElement !== rail) {
      let sep = $('qt-dock-sep');
      if (!sep) { sep = document.createElement('div'); sep.id = 'qt-dock-sep'; }
      rail.appendChild(sep); rail.appendChild(bar);
      bar.style.removeProperty('left'); bar.style.removeProperty('top');
    } else if (!want && bar.parentElement === rail) {
      const vp = $('pdf-viewport'); vp.parentElement.insertBefore(bar, vp);
      const sep = $('qt-dock-sep'); if (sep) sep.remove();
    }
    root.classList.toggle('qt-docked', want);
    const b = $('qt-dock');
    if (b) {
      b.title = want ? 'Float the tools over the page' : 'Dock the tools in the left column';
      const icon = want ? 'panel-left-open' : 'panel-left-dashed';
      if (b.dataset.icon !== icon) { b.dataset.icon = icon; b.innerHTML = `<i data-lucide="${icon}" class="w-4 h-4"></i>`; try { lucide.createIcons(); } catch (e) {} }
      b.style.display = wide.matches ? '' : 'none';
    }
    if (!changed) return;   // applyQuickTools runs on every resize/re-render: do nothing unless the bar moved
    if (!want && qtSavedPos()) requestAnimationFrame(restoreQt);
    // let the pen-colour bar re-place itself next to the tools — once, on the next frame (a synchronous
    // resize here would re-enter applyQuickTools via the layout classifier and loop forever)
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
  function ensureDockBtn() {
    const bar = $('floating-quick-tools'); if (!bar || $('qt-dock')) return;
    const b = document.createElement('button');
    b.id = 'qt-dock'; b.type = 'button';
    b.className = 'p-2 rounded-xl text-slate-500 hover:bg-slate-100 transition';
    b.addEventListener('click', (e) => { e.stopPropagation(); try { localStorage.setItem(QT_DOCK_KEY, dockPref() ? '0' : '1'); } catch (er) {} applyDock(); });
    bar.appendChild(b);
  }
  try { wide.addEventListener('change', applyDock); } catch (e) {}
  window.sdpdfQtDock = (on) => { try { localStorage.setItem(QT_DOCK_KEY, on ? '1' : '0'); } catch (e) {} applyDock(); };
  function resetQt() {
    const bar = $('floating-quick-tools'); if (!bar) return;
    bar.style.removeProperty('left'); bar.style.removeProperty('top');
    try { localStorage.removeItem(QT_POS_KEY); } catch (e) {}
    window.dispatchEvent(new Event('resize'));
  }
  function ensureQtGrip() {
    const bar = $('floating-quick-tools'); if (!bar) return;
    if ($('qt-grip')) return;
    const g = document.createElement('div');
    g.id = 'qt-grip'; g.title = 'Drag to move the tools · double-click to reset';
    g.setAttribute('role', 'separator'); g.setAttribute('aria-label', 'Move tools');
    g.innerHTML = '<svg viewBox="0 0 24 10" width="22" height="10" fill="currentColor"><circle cx="6" cy="3" r="1.6"/><circle cx="12" cy="3" r="1.6"/><circle cx="18" cy="3" r="1.6"/><circle cx="6" cy="8" r="1.6"/><circle cx="12" cy="8" r="1.6"/><circle cx="18" cy="8" r="1.6"/></svg>';
    bar.insertBefore(g, bar.firstChild);
    let d = null, lastTap = 0;
    g.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      if (qtDocked()) return;
      e.preventDefault(); e.stopPropagation();
      const now = Date.now(); if (now - lastTap < 320) { lastTap = 0; resetQt(); return; } lastTap = now;
      const host = bar.offsetParent || bar.parentElement, hr = host.getBoundingClientRect(), br = bar.getBoundingClientRect();
      d = { id: e.pointerId, dx: e.clientX - br.left, dy: e.clientY - br.top, hx: hr.left, hy: hr.top, moved: false, sx: e.clientX, sy: e.clientY };
      try { g.setPointerCapture(e.pointerId); } catch (er) {}
    });
    g.addEventListener('pointermove', e => {
      if (!d || e.pointerId !== d.id) return;
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
      if (!d.moved) { d.moved = true; bar.classList.add('qt-dragging'); }
      e.preventDefault();
      placeQt(e.clientX - d.hx - d.dx, e.clientY - d.hy - d.dy, false);
    });
    const end = e => {
      if (!d || e.pointerId !== d.id) return;
      if (d.moved) { lastTap = 0; const host = bar.offsetParent || bar.parentElement, hr = host.getBoundingClientRect(), br = bar.getBoundingClientRect(); placeQt(br.left - hr.left, br.top - hr.top, true); window.dispatchEvent(new Event('resize')); }
      bar.classList.remove('qt-dragging'); d = null;
    };
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    g.addEventListener('click', e => e.stopPropagation());
  }
  window.addEventListener('resize', () => { if (qtSavedPos()) requestAnimationFrame(restoreQt); });
  // Side panels opening/closing change the page area without a window resize: follow it.
  try {
    let qtRo = null;
    const watchVp = () => { const vp = $('pdf-viewport'); if (!vp || qtRo) return; qtRo = new ResizeObserver(() => { if (qtSavedPos()) requestAnimationFrame(restoreQt); }); qtRo.observe(vp); };
    watchVp(); document.addEventListener('DOMContentLoaded', watchVp);
  } catch (e) {}

  function applyQuickTools() {
    const t = ensureQtToggle();
    ensureQtGrip();
    ensureDockBtn(); applyDock();
    const q = effectiveQt();
    root.dataset.qt = q;
    markActiveTool();
    if (t) {
      const want = q === 'collapsed' ? 'chevron-down' : 'chevron-up';
      if (t.dataset.icon !== want) { t.dataset.icon = want; t.innerHTML = `<i data-lucide="${want}" class="w-4 h-4"></i>`; try { lucide.createIcons(); } catch (e) {} }
      t.title = q === 'collapsed' ? 'Show all quick tools' : 'Fold quick tools';
      t.setAttribute('aria-expanded', q !== 'collapsed');
    }
    if (qtSavedPos()) requestAnimationFrame(restoreQt);
    scheduleReserveQt();
  }
  // Keep the floating tools off the page itself: while the bar sits in its default place (not moved by
  // hand, not docked), widen the page area's left padding just enough that pages start to its right.
  // Phones (< 480px wide) keep the full width — there the bar is folded to two small buttons over
  // the page margin.
  let qtReserve = -1, qtReserveRaf = 0;
  function reserveQt() {
    qtReserveRaf = 0;
    const bar = $('floating-quick-tools'), v = $('pdf-viewport'); if (!bar || !v) return;
    let need = 0;
    const floating = !qtDocked() && root.dataset.qt !== 'hidden' && !qtSavedPos() && !document.body.classList.contains('pl-cmt-open');
    if (floating && innerWidth >= 480 && bar.offsetWidth && v.offsetWidth) {
      const br = bar.getBoundingClientRect(), vr = v.getBoundingClientRect();
      if (br.right > vr.left && br.left < vr.right) need = Math.ceil(br.right - vr.left + 10);
    }
    v.style.paddingLeft = '';
    const base = parseFloat(getComputedStyle(v).paddingLeft) || 0;
    const want = need > base ? need : 0;
    if (want) v.style.paddingLeft = want + 'px';
    if (want !== qtReserve) {
      qtReserve = want;
      // re-fit the pages to the new width (once; same value next time, so no loop)
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }
  }
  function scheduleReserveQt() { if (!qtReserveRaf) qtReserveRaf = requestAnimationFrame(reserveQt); }
  // The bar slides to its new place (CSS transition) when the screen changes size, e.g. unfolding a
  // Galaxy Z Fold. Measured mid-slide it still looked like the phone layout, so no space was kept and
  // the tools covered the page until the app was reopened. Measure again once it has arrived.
  let qtSettleTimer = 0;
  window.addEventListener('resize', () => { scheduleReserveQt(); clearTimeout(qtSettleTimer); qtSettleTimer = setTimeout(scheduleReserveQt, 450); });
  try {
    const watchSlide = () => { const b = $('floating-quick-tools'); if (b && !b.dataset.plSlide) { b.dataset.plSlide = '1'; b.addEventListener('transitionend', (e) => { if (e.target === b) scheduleReserveQt(); }); } };
    watchSlide(); document.addEventListener('DOMContentLoaded', watchSlide);
  } catch (e) {}
  try {
    const mo = new MutationObserver(scheduleReserveQt);
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    mo.observe(root, { attributes: true, attributeFilter: ['class', 'data-qt'] });
    const watchBar = () => { const b = $('floating-quick-tools'); if (b && !b.dataset.plReserve) { b.dataset.plReserve = '1'; mo.observe(b, { attributes: true, attributeFilter: ['style'] }); } };
    watchBar(); document.addEventListener('DOMContentLoaded', watchBar);
  } catch (e) {}
  window.sdpdfReserveQt = reserveQt;

  try {
    const prevAll = renderAll;
    renderAll = function () { const r = prevAll.apply(this, arguments); try { root.classList.toggle('lay-reader', state.view === 'reader' && innerWidth < 768); } catch (e) {} return r; };
  } catch (e) {}
  try {
    const prevQuick = renderQuickTools;
    renderQuickTools = function () { const r = prevQuick.apply(this, arguments); applyQuickTools(); return r; };
  } catch (e) {}

  // ---------------------------------------------------------------------------
  // 3. Drag & drop files from other apps (split screen, pop-up, desktop)
  // ---------------------------------------------------------------------------
  const isFileDrag = (e) => { const t = e.dataTransfer && e.dataTransfer.types; return !!t && Array.from(t).includes('Files'); };
  let depth = 0;
  function overlay(show) {
    let o = $('sd-drop');
    if (show && !o) {
      o = document.createElement('div'); o.id = 'sd-drop';
      o.innerHTML = '<div class="sd-drop-card"><i data-lucide="file-down" class="w-10 h-10"></i><div class="sd-drop-t">Drop to open in SD-PDF</div><div class="sd-drop-s">PDFs open as tabs · photos become PDFs</div></div>';
      document.body.appendChild(o); try { lucide.createIcons(); } catch (e) {}
    }
    if (o) o.classList.toggle('on', !!show);
  }
  window.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault(); depth++;
    if (pref('dnd.enabled', '1') === '1') overlay(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = pref('dnd.enabled', '1') === '1' ? 'copy' : 'none';
  });
  window.addEventListener('dragleave', (e) => { if (!isFileDrag(e)) return; depth = Math.max(0, depth - 1); if (!depth) overlay(false); });
  window.addEventListener('drop', async (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault(); depth = 0; overlay(false);   // never let the browser replace the app with the file
    if (pref('dnd.enabled', '1') !== '1') { toast('Drag and drop is turned off in Settings › Window & multitasking'); return; }
    const files = Array.from(e.dataTransfer.files || []);
    await openFiles(files);
  });
  async function openFiles(files) {
    const pdfs = files.filter(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name));
    const imgs = files.filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|heic)$/i.test(f.name));
    const skipped = files.length - pdfs.length - imgs.length;
    if (!pdfs.length && !imgs.length) { toast(files.length ? 'Only PDFs and photos can be opened' : 'Nothing to open', 'error'); return; }
    for (const f of pdfs) { try { await handleLocalPdfUpload(f); } catch (err) { toast(`Could not open ${f.name}: ${err.message}`, 'error'); } }
    for (const f of imgs) { try { await handleScanImageUpload(f); } catch (err) { toast(`Could not open ${f.name}: ${err.message}`, 'error'); } }
    if (skipped > 0) toast(`${skipped} file${skipped > 1 ? 's were' : ' was'} skipped (not a PDF or photo)`);
  }
  window.sdpdfOpenFiles = openFiles;

  // Paste a PDF or picture (e.g. copied from Gallery / Files) to open it
  document.addEventListener('paste', (e) => {
    const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const files = Array.from((e.clipboardData && e.clipboardData.files) || []);
    if (files.length) { e.preventDefault(); openFiles(files); }
  });

  // ---------------------------------------------------------------------------
  // 4. Reorder document tabs by dragging (mouse/S Pen: native drag; finger: press and hold)
  // ---------------------------------------------------------------------------
  const finePointer = mq('(any-pointer: fine)');
  function tabId(el) { const b = el && el.querySelector('[data-close-tab]'); return b ? b.dataset.closeTab : null; }
  function moveTab(id, toIndex) {
    const ids = state.openTabIds.slice(), from = ids.indexOf(id); if (from < 0) return;
    ids.splice(from, 1); ids.splice(Math.max(0, Math.min(toIndex, ids.length)), 0, id);
    if (ids.join() === state.openTabIds.join()) return;
    state.openTabIds = ids; try { schedulePersist(); } catch (e) {}
    try { renderTabs(); lucide.createIcons(); } catch (e) {}
  }
  function indexAt(bar, x, dragged) {
    const tabs = Array.from(bar.children).filter(c => c !== dragged && tabId(c));
    for (let i = 0; i < tabs.length; i++) { const r = tabs[i].getBoundingClientRect(); if (x < r.left + r.width / 2) return i; }
    return tabs.length;
  }
  function decorateTabs() {
    const bar = $('doc-tabs-bar'); if (!bar) return;
    Array.from(bar.children).forEach(tab => {
      const id = tabId(tab); if (!id || tab.dataset.dnd) return;
      tab.dataset.dnd = '1';
      tab.addEventListener('contextmenu', (e) => e.preventDefault());
      if (finePointer) {
        tab.draggable = true;
        tab.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-sdpdf-tab', id); e.dataTransfer.effectAllowed = 'move'; tab.classList.add('sd-tab-dragging'); });
        tab.addEventListener('dragend', () => tab.classList.remove('sd-tab-dragging'));
      }
      // Finger: press and hold ~0.4 s, then slide
      let timer = null, dragging = false, startX = 0, startY = 0, pid = null;
      tab.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' || e.target.closest('[data-close-tab]')) return;
        startX = e.clientX; startY = e.clientY; pid = e.pointerId;
        timer = setTimeout(() => { dragging = true; tab.classList.add('sd-tab-dragging'); try { navigator.vibrate && navigator.vibrate(15); } catch (er) {} }, 420);
      });
      tab.addEventListener('pointermove', (e) => {
        if (e.pointerId !== pid) return;
        if (!dragging) { if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) { clearTimeout(timer); timer = null; } return; }
        const bar2 = $('doc-tabs-bar'); const r = bar2.getBoundingClientRect();
        if (e.clientX < r.left + 24) bar2.scrollLeft -= 12; else if (e.clientX > r.right - 24) bar2.scrollLeft += 12;
        const idx = indexAt(bar2, e.clientX, tab);
        const tabs = Array.from(bar2.children).filter(c => c !== tab && tabId(c));
        bar2.insertBefore(tab, tabs[idx] || null);   // live preview
      });
      const end = (e) => {
        if (e.pointerId !== pid) return;
        clearTimeout(timer); timer = null; pid = null;
        if (!dragging) return;
        dragging = false; tab.classList.remove('sd-tab-dragging');
        const order = Array.from($('doc-tabs-bar').children).map(tabId).filter(Boolean);
        moveTab(id, order.indexOf(id));
        tab.dataset.justDragged = '1'; setTimeout(() => delete tab.dataset.justDragged, 300);
      };
      tab.addEventListener('pointerup', end); tab.addEventListener('pointercancel', end);
      // Don't open the tab when a drag just finished
      tab.addEventListener('click', (e) => { if (tab.dataset.justDragged) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
    });
  }
  // While a finger-drag is active, stop the tab strip from scrolling instead
  document.addEventListener('touchmove', (e) => { if (document.querySelector('#doc-tabs-bar .sd-tab-dragging')) e.preventDefault(); }, { passive: false });
  function wireTabBar() {
    const bar = $('doc-tabs-bar'); if (!bar || bar.dataset.dnd) return;
    bar.dataset.dnd = '1';
    bar.addEventListener('dragover', (e) => { if (Array.from(e.dataTransfer.types).includes('text/x-sdpdf-tab')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } });
    bar.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('text/x-sdpdf-tab'); if (!id) return;
      e.preventDefault();
      const dragged = Array.from(bar.children).find(c => tabId(c) === id);
      moveTab(id, indexAt(bar, e.clientX, dragged));
    });
  }
  try {
    const prevTabs = renderTabs;
    renderTabs = function () { const r = prevTabs.apply(this, arguments); decorateTabs(); return r; };
  } catch (e) {}

  // ---------------------------------------------------------------------------
  // 5. Two SD-PDF windows (split screen) share one saved workspace. When the other window
  //    saves, this one reloads the workspace the next time it is used, instead of later
  //    overwriting the other window's changes with its own stale copy.
  // ---------------------------------------------------------------------------
  const WIN = Math.random().toString(36).slice(2);
  let stale = false, syncing = false;
  try {
    const prevPersist = persistStateNow;
    persistStateNow = async function () {
      const ok = await prevPersist.apply(this, arguments);
      try { if (ok && !state.ephemeralMode) localStorage.setItem('sdpdf.lastSave', JSON.stringify({ w: WIN, t: Date.now() })); } catch (e) {}
      return ok;
    };
  } catch (e) {}
  window.addEventListener('storage', (e) => {
    if (e.key !== 'sdpdf.lastSave' || !e.newValue) return;
    try { if (JSON.parse(e.newValue).w === WIN) return; } catch (err) { return; }
    stale = true;
    if (document.visibilityState === 'visible' && document.hasFocus()) resync();
  });
  window.addEventListener('focus', () => { if (stale) resync(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && stale) resync(); });
  document.addEventListener('pointerdown', (e) => { if (stale && !(e.target.closest && e.target.closest('#pdf-viewport, #sd-settings'))) resync(); }, true);
  async function resync() {
    if (!stale || syncing) return;
    try { if (state.ephemeralMode) { stale = false; return; } } catch (e) { return; }
    syncing = true; stale = false;
    try {
      const saved = await idbGet(IDB_META_STORE, 'workspace_state');
      if (!saved || !Array.isArray(saved.docs)) return;
      const old = {}; state.docs.forEach(d => old[d.id] = d);
      for (const d of saved.docs) {
        if (d.type !== 'pdf-binary') continue;
        const o = old[d.id];
        const changed = !rawBytesRegistry[d.id] || !o || o.sizeLabel !== d.sizeLabel || o.pages.length !== d.pages.length || o.modified !== d.modified;
        if (!changed) continue;
        try {
          const bytes = await idbGet(IDB_PDF_STORE, d.id);
          if (bytes && bytes.byteLength) {
            const u8 = new Uint8Array(bytes); rawBytesRegistry[d.id] = u8;
            if (window.pdfjsLib) pdfJsRegistry[d.id] = await pdfjsLib.getDocument({ data: u8.slice(0) }).promise;
          }
        } catch (e) {}
      }
      state.docs = saved.docs;
      if (Array.isArray(saved.openTabIds)) state.openTabIds = saved.openTabIds.filter(id => state.docs.some(d => d.id === id));
      if (saved.theme) state.theme = saved.theme;
      if (Array.isArray(saved.savedSignatures)) state.savedSignatures = saved.savedSignatures;
      if (saved.selectedSignatureId) state.selectedSignatureId = saved.selectedSignatureId;
      if (saved.formValues && typeof saved.formValues === 'object') state.formValues = saved.formValues;
      if (!state.docs.some(d => d.id === state.activeDocId)) { state.activeDocId = state.openTabIds[0] || (state.docs[0] && state.docs[0].id); state.currentPage = 0; }
      if (!state.openTabIds.length && state.view === 'reader') state.view = 'home';
      renderAll();
      toast('Updated with changes from your other SD-PDF window');
    } catch (e) {
      console.warn('window sync', e);
    } finally { syncing = false; }
  }

  // ---------------------------------------------------------------------------
  // 5b. Pinch with two fingers zooms only the PDF page, never the whole app.
  //     Android's "Force enable zoom" accessibility option ignores user-scalable=no, so the
  //     browser's own pinch-zoom is also switched off with touch-action (CSS below) and any
  //     two-finger gesture that the page-zoom code does not handle is cancelled here.
  // ---------------------------------------------------------------------------
  const inViewport = (t) => !!(t && t.closest && t.closest('#pdf-viewport'));
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length > 1 && e.cancelable && !e.defaultPrevented) e.preventDefault();
  }, { passive: false });
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1 && e.cancelable && !inViewport(e.target)) e.preventDefault();
  }, { passive: false });
  ['gesturestart', 'gesturechange'].forEach(t => document.addEventListener(t, (e) => e.preventDefault(), { passive: false }));
  // If the app is already zoomed (e.g. from before this fix), snap it back to normal size.
  function resetAppZoom() {
    const vv = window.visualViewport; if (!vv || vv.scale <= 1.01) return;
    const m = document.querySelector('meta[name=viewport]'); if (!m) return;
    const c = m.getAttribute('content');
    m.setAttribute('content', c.replace(/initial-scale=[\d.]+/, 'initial-scale=1.01'));
    requestAnimationFrame(() => m.setAttribute('content', c));
  }
  if (window.visualViewport) visualViewport.addEventListener('resize', () => setTimeout(resetAppZoom, 250));
  setTimeout(resetAppZoom, 500);

  // ---------------------------------------------------------------------------
  // 6. Styles
  // ---------------------------------------------------------------------------
  const css = document.createElement('style');
  css.textContent = `
  /* No browser pinch-zoom of the app; pinch on the PDF is handled by the page-zoom code */
  html,body{touch-action:pan-x pan-y;-ms-touch-action:pan-x pan-y}

  /* Safe areas (camera cut-out on the cover screen, gesture bar) */
  body{padding-left:env(safe-area-inset-left);padding-right:env(safe-area-inset-right)}
  body>header{padding-top:env(safe-area-inset-top)}
  body>nav.fixed{height:calc(3.5rem + env(safe-area-inset-bottom));padding-bottom:env(safe-area-inset-bottom)}

  /* Sub-bar: mode pills scroll, page / zoom / save controls always stay visible */
  #reader-subbar{overflow:hidden!important}
  #reader-subbar>div:first-child{flex:1 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 18px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 18px),transparent);padding-right:14px}
  #reader-subbar>div:first-child::-webkit-scrollbar{display:none}
  #reader-subbar>div:last-child{flex-shrink:0}
  #reader-subbar .mode-pill,#reader-subbar [data-plus-pill]{white-space:nowrap;flex-shrink:0}

  /* Header: give document tabs room on narrower windows */
  html.lay-compact #btn-liquid-top{display:none!important}
  /* Local Save / RAM-only switch: icon only on medium windows instead of vanishing */
  html.lay-medium #ephemeral-badge-label,html.lay-compact #ephemeral-badge-label{display:none!important}
  html.lay-medium #btn-ephemeral-badge{padding:6px!important}
  html.lay-compact #doc-tabs-bar>div{max-width:128px}
  html.lay-compact.lay-reader #btn-brand-home{display:none!important}   /* Home is in the bottom bar */
  /* Save status: just the icon on narrow phones (text was being cut mid-word) */
  @media (max-width:440px){ #pl-save-state .ss-t{display:none} #pl-save-state{padding-left:6px!important;padding-right:6px!important} }
  #doc-tabs-bar>div.sd-tab-dragging{opacity:.75;transform:scale(1.06);box-shadow:0 4px 14px rgba(0,0,0,.18);outline:2px solid #2563eb;z-index:5}

  /* Quick tools: folded state shows only the active tool + the toggle */
  html[data-qt="collapsed"] #floating-quick-tools>:not(#qt-toggle):not(#qt-grip):not(.qt-active){display:none!important}
  #qt-grip{display:flex;align-items:center;justify-content:center;height:14px;margin:-2px 0 0;color:#94a3b8;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;border-radius:8px}
  #qt-grip:hover{color:#475569;background:#f1f5f9}
  #floating-quick-tools.qt-dragging{transition:none!important;cursor:grabbing;box-shadow:0 12px 28px rgba(15,23,42,.22)}
  #floating-quick-tools.qt-dragging #qt-grip{cursor:grabbing;color:#2563eb}
  html[data-qt="hidden"] #floating-quick-tools{display:none!important}
  /* Docked in the left icon column */
  html.qt-docked #floating-quick-tools{position:static!important;left:auto!important;top:auto!important;transform:none!important;background:transparent!important;border:0!important;box-shadow:none!important;backdrop-filter:none!important;padding:0!important;max-height:none!important;overflow:visible!important;align-items:center}
  html.qt-docked #floating-quick-tools #qt-grip,html.qt-docked #floating-quick-tools #qt-toggle{display:none!important}
  html.qt-docked #view-reader > aside:has(.left-rail-btn){overflow-y:auto;scrollbar-width:none}
  #qt-dock-sep{width:24px;height:1px;background:#e2e8f0;margin:4px 0;flex:none}
  #floating-quick-tools{max-height:calc(100% - 24px);overflow-y:auto;scrollbar-width:none}
  #floating-quick-tools::-webkit-scrollbar{display:none}
  /* Phones: the folded tools sit at the top-right of the page area. At the left they covered the start
     of every page's first lines (headings, the SD-PDF logo on the welcome page). */
  html.lay-compact #floating-quick-tools{top:10px;left:auto;right:10px}
  html.lay-compact body.pl-cmt-open #floating-quick-tools{right:auto}

  /* Short windows: landscape cover screen, small pop-up windows */
  html.lay-short body>header .h-12{height:40px}
  html.lay-short #reader-subbar{padding-top:2px;padding-bottom:2px}
  html.lay-short #tool-panel{max-height:calc(100% - 3.5rem)}
  html.lay-short #pdf-viewport{padding-top:10px}

  /* Inner screen / medium windows: slimmer side panels leave the page more room */
  @media (min-width:768px) and (max-width:1023px){
    #tool-panel{width:18rem!important}
    #left-drawer{width:14rem!important}
  }

  /* Pop-up and split windows below the md breakpoint keep the bottom sheet, but never taller than the window */
  html.win-partial #tool-panel{max-height:calc(100% - 4rem)}

  /* Flex mode (half folded, hinge across the middle): page on top, tools on the bottom half */
  @media (vertical-viewport-segments:2){
    #tool-panel:not(.hidden){position:fixed!important;inset:auto 0 0 0!important;top:env(viewport-segment-top 0 1)!important;width:auto!important;max-height:none!important;border-radius:0!important;z-index:35}
    #pdf-viewport{padding-bottom:calc(100vh - env(viewport-segment-bottom 0 0, 50vh))!important}
    body>nav.fixed{display:none!important}
  }
  /* Book posture (hinge down the middle): tool panel fills the right half */
  @media (horizontal-viewport-segments:2) and (min-width:768px){
    #tool-panel:not(.hidden){width:calc(100vw - env(viewport-segment-left 1 0, 50vw))!important}
  }

  /* Drop overlay */
  #sd-drop{position:fixed;inset:0;z-index:70;display:none;align-items:center;justify-content:center;background:rgba(37,99,235,.12);backdrop-filter:blur(2px);pointer-events:none}
  #sd-drop.on{display:flex}
  #sd-drop .sd-drop-card{margin:16px;padding:28px 24px;border:3px dashed #2563eb;border-radius:24px;background:rgba(255,255,255,.95);color:#1d4ed8;text-align:center;display:flex;flex-direction:column;align-items:center;gap:8px;box-shadow:0 10px 40px rgba(0,0,0,.15)}
  #sd-drop .sd-drop-t{font-weight:800;font-size:16px;color:#0f172a}
  #sd-drop .sd-drop-s{font-size:12px;color:#475569}

  html.sd-reduce-motion *{animation-duration:0s!important;transition-duration:0s!important}
  `;
  document.head.appendChild(css);

  window.sdpdfLayout = {
    info: () => ({ ...info }),
    refresh: classify,
    resetQuickTools: () => { userQt = null; applyQuickTools(); }
  };

  function init() { classify(); wireTabBar(); decorateTabs(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  setTimeout(() => { classify(); wireTabBar(); decorateTabs(); }, 1500);
})();
