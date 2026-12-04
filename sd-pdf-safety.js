/* SD-PDF Safety — so the user never loses work or gets stuck:
 *  1. Undo / Redo for every change (marks, text edits, comments, page delete/move/rotate) + Ctrl+Z / Ctrl+Y
 *  2. Redaction safety net: clear confirmation, automatic backup, "Undo redaction" (survives reloads)
 *  3. Autosave indicator, persistent storage request, warning before leaving in RAM-only mode
 *  4. Phone Back button closes dialogs / panels / tools before leaving the app
 *  5. Friendly messages instead of silent failures
 *  6. "New version available" prompt after an update
 *  7. Ctrl+S saves the PDF
 * Loaded last; uses the main app's globals.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // Small toast with an action button (e.g. "Undo")
  function actionToast(msg, label, fn, ms = 8000) {
    const host = $('toast-container'); if (!host) return;
    const el = document.createElement('div');
    el.className = 'bg-slate-900 text-white text-xs font-semibold pl-4 pr-1.5 py-1.5 rounded-xl shadow-lg flex items-center gap-3 pointer-events-auto';
    el.innerHTML = `<span></span><button class="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 font-bold"></button>`;
    el.firstChild.textContent = msg; el.lastChild.textContent = label;
    el.lastChild.onclick = () => { el.remove(); fn(); };
    host.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  // ===========================================================================
  // 1. UNDO / REDO
  // ===========================================================================
  const hist = new Map();          // docId -> { stack: [json], i }
  const images = new Map();        // pageId -> imageDataUrl (kept out of the history to save memory)
  let restoring = false, recTimer = null;

  function snapshot(doc) {
    let wm = null;
    if (doc.watermark) {
      wm = { ...doc.watermark };
      if (wm.image) { const k = 'wm:' + wm.image.length + ':' + wm.image.slice(-48); images.set(k, wm.image); wm.image = '#' + k; }
    }
    return JSON.stringify({
      watermark: wm,
      comments: doc.comments || [],
      pages: doc.pages.map(p => {
        if (p.imageDataUrl) images.set(p.id, p.imageDataUrl);
        const q = { ...p };
        if (q.imageDataUrl) q.imageDataUrl = '#img';
        delete q.plainText; delete q.textExtracted; delete q.ocr; delete q.ocrLayer;   // background text reading is not a user change
        return q;
      })
    });
  }
  function H(doc) {
    let h = hist.get(doc.id);
    if (!h) { h = { stack: [snapshot(doc)], i: 0 }; hist.set(doc.id, h); }
    return h;
  }
  function record() {
    clearTimeout(recTimer); recTimer = null;
    if (restoring) return;
    const doc = getActiveDoc(); if (!doc) return;
    const h = H(doc), s = snapshot(doc);
    if (s === h.stack[h.i]) return;
    h.stack = h.stack.slice(0, h.i + 1); h.stack.push(s);
    if (h.stack.length > 120) h.stack.shift();
    h.i = h.stack.length - 1;
    updateUndoButtons();
  }
  function restore(doc, json) {
    const data = JSON.parse(json);
    restoring = true;
    doc.comments = data.comments;
    if (data.watermark) { const w = { ...data.watermark }; if (w.image && w.image[0] === '#') w.image = images.get(w.image.slice(1)) || ''; doc.watermark = w; }
    else delete doc.watermark;
    const cur = new Map(doc.pages.map(p => [p.id, p]));
    doc.pages = data.pages.map(p => {
      const c = cur.get(p.id) || {};
      const q = { ...p, plainText: c.plainText || '', textExtracted: !!c.textExtracted, ocr: c.ocr, ocrLayer: c.ocrLayer };
      if (q.imageDataUrl === '#img') q.imageDataUrl = images.get(p.id);
      return q;
    });
    doc.indexingComplete = doc.pages.every(p => p.textExtracted);
    if (state.currentPage >= doc.pages.length) state.currentPage = Math.max(0, doc.pages.length - 1);
    try { origSchedulePersist(); } catch (e) {}
    renderAll();
    restoring = false;
    updateUndoButtons();
  }
  function flush() { if (recTimer) record(); }
  function undo() {
    if (document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('pl-te-text')) { document.execCommand('undo'); return; }
    flush();
    const doc = getActiveDoc(), h = H(doc);
    if (h.i <= 0) { showToast('Nothing to undo'); return; }
    h.i--; restore(doc, h.stack[h.i]); showToast('Undone');
  }
  function redo() {
    if (document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('pl-te-text')) { document.execCommand('redo'); return; }
    flush();
    const doc = getActiveDoc(), h = H(doc);
    if (h.i >= h.stack.length - 1) { showToast('Nothing to redo'); return; }
    h.i++; restore(doc, h.stack[h.i]); showToast('Redone');
  }
  window.sdpdfUndo = undo; window.sdpdfRedo = redo;

  // Every change in the app goes through schedulePersist(): record it (bursts merged into one step)
  const origSchedulePersist = schedulePersist;
  schedulePersist = function () {
    const r = origSchedulePersist.apply(this, arguments);
    if (!restoring) { clearTimeout(recTimer); recTimer = setTimeout(record, 350); }
    markSaving();
    return r;
  };
  // Make sure each document has its starting point recorded before the first change
  const origOpen = openDocument;
  openDocument = function () { flush(); const r = origOpen.apply(this, arguments); try { H(getActiveDoc()); } catch (e) {} updateUndoButtons(); return r; };

  function updateUndoButtons() {
    const doc = getActiveDoc(); if (!doc) return;
    const h = hist.get(doc.id);
    const u = $('btn-undo-annot'), r = $('pl-btn-redo');
    if (u) { u.disabled = !h || h.i <= 0; u.style.opacity = u.disabled ? '0.35' : '1'; }
    if (r) { r.disabled = !h || h.i >= h.stack.length - 1; r.style.opacity = r.disabled ? '0.35' : '1'; }
  }

  // Toolbar: Undo (existing button) + Redo
  function setupUndoButtons() {
    const u = $('btn-undo-annot'); if (!u || $('pl-btn-redo')) return;
    u.title = 'Undo (Ctrl+Z)';
    const r = document.createElement('button');
    r.id = 'pl-btn-redo'; r.title = 'Redo (Ctrl+Y)';
    r.className = u.className;
    r.innerHTML = '<i data-lucide="redo-2" class="w-4 h-4"></i>';
    u.after(r); icons();
  }
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('#btn-undo-annot')) { ev.stopImmediatePropagation(); ev.preventDefault(); undo(); }
    else if (ev.target.closest('#pl-btn-redo')) { ev.stopImmediatePropagation(); ev.preventDefault(); redo(); }
  }, true);

  // ===========================================================================
  // 7. KEYBOARD: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Ctrl+S
  // ===========================================================================
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); const b = $('btn-download-pdf'); if (b) b.click(); return; }
    if (typing) return;                                         // let text boxes use their own undo
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  });

  // ===========================================================================
  // 2. REDACTION SAFETY NET
  // ===========================================================================
  const BK_META = (id) => 'prered:' + id, BK_PDF = (id) => id + '::prered';
  const memBackups = new Map();

  async function saveBackup(doc) {
    const bytes = rawBytesRegistry[doc.id] ? new Uint8Array(rawBytesRegistry[doc.id]) : null;
    const meta = { savedAt: Date.now(), name: doc.name, type: doc.type, sizeLabel: doc.sizeLabel, indexingComplete: doc.indexingComplete, comments: doc.comments, pages: JSON.parse(JSON.stringify(doc.pages)), hasBytes: !!bytes };
    memBackups.set(doc.id, { meta, bytes });
    if (state.ephemeralMode) return true;
    try {
      if (bytes) await idbPut(IDB_PDF_STORE, BK_PDF(doc.id), bytes);
      await idbPut(IDB_META_STORE, BK_META(doc.id), meta);
      return true;
    } catch (e) { return false; }
  }
  async function loadBackup(doc) {
    if (memBackups.has(doc.id)) return memBackups.get(doc.id);
    try {
      const meta = await idbGet(IDB_META_STORE, BK_META(doc.id));
      if (!meta) return null;
      const bytes = meta.hasBytes ? await idbGet(IDB_PDF_STORE, BK_PDF(doc.id)) : null;
      const b = { meta, bytes: bytes ? new Uint8Array(bytes) : null };
      memBackups.set(doc.id, b); return b;
    } catch (e) { return null; }
  }
  async function dropBackup(doc) {
    memBackups.delete(doc.id);
    try { await idbPut(IDB_META_STORE, BK_META(doc.id), null); } catch (e) {}
  }

  async function undoRedaction(doc) {
    doc = doc || getActiveDoc();
    const b = await loadBackup(doc);
    if (!b || !b.meta) { showToast('No redaction backup for this document', 'error'); return; }
    try {
      if (b.bytes) {
        rawBytesRegistry[doc.id] = b.bytes;
        pdfJsRegistry[doc.id] = await pdfjsLib.getDocument({ data: b.bytes.slice(0) }).promise;
        if (!state.ephemeralMode) await idbPut(IDB_PDF_STORE, doc.id, b.bytes);
      } else {
        delete rawBytesRegistry[doc.id]; delete pdfJsRegistry[doc.id];
      }
      doc.pages = b.meta.pages; doc.comments = b.meta.comments || [];
      doc.type = b.meta.type; doc.sizeLabel = b.meta.sizeLabel; doc.indexingComplete = b.meta.indexingComplete;
      hist.delete(doc.id);
      await persistStateNow();
      await dropBackup(doc);
      renderAll(); H(doc); updateUndoButtons();
      showToast('Redaction undone — the document is back as it was', 'success');
    } catch (e) { showToast('Could not undo redaction: ' + e.message, 'error'); }
  }
  window.sdpdfUndoRedaction = undoRedaction;

  function confirmRedaction(count) {
    return new Promise(resolve => {
      openModal('Apply redaction?', `
        <div class="space-y-3 text-xs text-slate-700 leading-relaxed">
          <div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900">
            <b>${count} area${count === 1 ? '' : 's'}</b> will be blacked out for good. The words under the black boxes are deleted, not just hidden.
          </div>
          <ul class="list-disc pl-4 space-y-1">
            <li>Pages with redactions become images (their text can no longer be searched or copied).</li>
            <li>Highlights, drawings, signatures and text edits on this document become permanent.</li>
            <li>Your original file (on your phone or in Google Drive) is <b>not</b> changed.</li>
            <li>A backup is kept: you can tap <b>Undo redaction</b> in the Redact panel any time.</li>
          </ul>
          <div class="grid grid-cols-2 gap-2 pt-1">
            <button id="pl-red-cancel" class="py-2.5 rounded-xl border border-slate-300 font-bold">Cancel</button>
            <button id="pl-red-ok" class="py-2.5 rounded-xl bg-slate-900 text-white font-bold">Apply redaction</button>
          </div>
        </div>`, () => {
        $('pl-red-cancel').onclick = () => { closeModal(); resolve(false); };
        $('pl-red-ok').onclick = () => { closeModal(); resolve(true); };
      });
    });
  }

  const origApply = applyAndBurnRedactions;
  applyAndBurnRedactions = async function () {
    const doc = getActiveDoc();
    const count = doc.pages.reduce((n, p) => n + (p.annotations || []).filter(a => a.type === 'redact' && !a.applied).length, 0);
    if (!count) return origApply.apply(this, arguments);
    if (!(await confirmRedaction(count))) return;
    flush();
    const ok = await saveBackup(doc);
    if (!ok) showToast('Backup could not be saved on this device; download the PDF first if you may need the original', 'error');
    await origApply.apply(this, arguments);
    hist.delete(doc.id); H(doc); updateUndoButtons();       // page images changed: start a fresh undo history
    actionToast('Redaction applied', 'Undo redaction', () => undoRedaction(doc), 12000);
    if (state.activePanel === 'redact') renderToolPanel();
  };

  // Redact panel: show "Undo redaction" when a backup exists
  const prevPanel = renderToolPanel;
  renderToolPanel = function () {
    prevPanel.apply(this, arguments);
    if (state.activePanel !== 'redact') return;
    const body = $('tool-panel-body'), doc = getActiveDoc();
    if (!body || body.querySelector('#pl-undo-red')) return;
    loadBackup(doc).then(b => {
      if (!b || !b.meta || state.activePanel !== 'redact' || body.querySelector('#pl-undo-red')) return;
      const box = document.createElement('div');
      box.className = 'p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-2';
      box.innerHTML = `<div>Backup from before the last redaction (${new Date(b.meta.savedAt).toLocaleString()}).</div><button id="pl-undo-red" class="w-full py-2 rounded-lg bg-emerald-600 text-white font-bold">Undo redaction</button>`;
      body.prepend(box);
      $('pl-undo-red').onclick = () => undoRedaction(doc);
    });
  };

  // ===========================================================================
  // 3. AUTOSAVE INDICATOR, PERSISTENT STORAGE, LEAVE WARNING
  // ===========================================================================
  function saveBadge() {
    let b = $('pl-save-state');
    if (!b) {
      const anchor = $('btn-ephemeral-badge');
      if (!anchor) return null;
      b = document.createElement('span');
      b.id = 'pl-save-state';
      b.className = 'text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap';
      anchor.after(b);
    }
    return b;
  }
  // icon + label, so narrow phone headers can show just the icon (full text stays in the tooltip)
  function setBadge(b, icon, text, cls) {
    b.innerHTML = `<span class="ss-i">${icon}</span><span class="ss-t">${text}</span>`;
    b.title = (icon ? icon + ' ' : '') + text;
    b.className = 'text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap ' + cls;
  }
  let saveTimer = null;
  function markSaving() {
    const b = saveBadge(); if (!b) return;
    if (state.ephemeralMode) { setBadge(b, '⚠', ' Not saved (RAM only)', 'bg-amber-100 text-amber-800'); return; }
    setBadge(b, '⟳', ' Saving…', 'text-slate-500');
    clearTimeout(saveTimer); saveTimer = setTimeout(() => setBadge(b, '✓', ' Saved', 'text-emerald-700'), 700);
  }
  const origPersist = persistStateNow;
  persistStateNow = async function () {
    const ok = await origPersist.apply(this, arguments);
    const b = saveBadge();
    if (b && !state.ephemeralMode) {
      clearTimeout(saveTimer);
      if (ok === false) setBadge(b, '⚠', ' Not saved', 'bg-rose-100 text-rose-700');
      else setBadge(b, '✓', ' Saved', 'text-emerald-700');
    }
    return ok;
  };

  async function askPersistentStorage() {
    try {
      if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
    } catch (e) {}
  }

  window.addEventListener('beforeunload', (e) => {
    if (state.ephemeralMode && state.docs.some(d => d.type === 'pdf-binary')) { e.preventDefault(); e.returnValue = ''; }
  });

  // ===========================================================================
  // 4. BACK BUTTON (Android / browser): close things before leaving
  // ===========================================================================
  function closeSomething() {
    const modal = $('app-modal-backdrop');
    if (modal && !modal.classList.contains('hidden')) { closeModal(); return true; }
    if (window.sdpdfOrganizerOpen && window.sdpdfOrganizerOpen()) { window.sdpdfCloseOrganizer(); return true; }
    const lq = $('pl-liquid'); if (lq) { const c = $('pl-lq-close'); if (c) c.click(); else lq.remove(); return true; }
    const te = document.querySelector('.pl-te-text.active'); if (te) { te.blur(); renderPages(); return true; }
    if (state.activePanel) { state.activePanel = null; renderReaderHeader(); renderToolPanel(); return true; }
    if (state.leftDrawer) { state.leftDrawer = null; renderLeftDrawer(); return true; }
    if (state.cursorTool && state.cursorTool !== 'select') { state.cursorTool = 'select'; renderReaderHeader(); renderQuickTools(); renderPages(); return true; }
    return false;
  }
  // Back / edge-swipe handling.
  // Chrome on Android skips history entries that a page adds without a user tap ("history
  // manipulation intervention"), so a guard pushed at start-up or straight after a Back let the
  // next swipe close the app. Guards are now added only right after a real tap or key press, and
  // a few are kept in reserve so several swipes in a row still stay inside SD-PDF.
  const GUARDS = 3;
  const depth = () => { const st = history.state; return st && st.sdpdf === 'guard' ? (st.d || 1) : 0; };
  function fillGuards() {
    try { for (let d = depth(); d < GUARDS; d++) history.pushState({ sdpdf: 'guard', d: d + 1 }, ''); } catch (e) {}
  }
  ['pointerup', 'keydown', 'click', 'touchend'].forEach(t => window.addEventListener(t, (e) => { if (e.isTrusted) fillGuards(); }, true));

  // Screens visited inside the app (document tabs and Home), so Back returns to the previous one.
  const visited = []; let navRestoring = false, lastLoc = null;
  const locKey = (l) => l.view + ':' + (l.view === 'reader' ? l.docId : '');
  function noteLocation() {
    if (navRestoring) return;
    let cur; try { cur = { view: state.view, docId: state.activeDocId, page: state.currentPage }; } catch (e) { return; }
    if (lastLoc && locKey(lastLoc) !== locKey(cur)) { visited.push(lastLoc); if (visited.length > 40) visited.shift(); }
    lastLoc = cur;
  }
  try { const prevRA = renderAll; renderAll = function () { const r = prevRA.apply(this, arguments); noteLocation(); return r; }; } catch (e) {}
  function goPrevious() {
    while (visited.length) {
      const l = visited.pop();
      if (lastLoc && locKey(l) === locKey(lastLoc)) continue;
      if (l.view === 'reader' && !(state.docs.some(d => d.id === l.docId) && state.openTabIds.includes(l.docId))) continue;
      navRestoring = true;
      try {
        state.view = l.view;
        if (l.view === 'reader') { state.activeDocId = l.docId; state.currentPage = l.page || 0; }
        renderAll();
        if (l.view === 'reader' && l.page) setTimeout(() => { try { jumpToPage(l.page); } catch (e) {} }, 150);
      } finally { navRestoring = false; }
      lastLoc = { view: state.view, docId: state.activeDocId, page: state.currentPage };
      if (state.view === 'home') visited.length = 0;   // Back from Home then offers to close the app
      return true;
    }
    if (state.view !== 'home') {
      navRestoring = true; try { state.view = 'home'; renderAll(); } finally { navRestoring = false; }
      lastLoc = { view: 'home', docId: state.activeDocId, page: 0 }; visited.length = 0;
      return true;
    }
    return false;
  }

  // Esc on a keyboard does the same as Back: closes the top-most dialog, Liquid Mode, the page grid,
  // a tool panel… (screens that handle Esc themselves mark the event as handled first)
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const t = e.target;
    if (t && t.closest && t.closest('input,textarea,select,[contenteditable="true"]') && !$('pl-liquid')) return;
    if (document.documentElement.classList.contains('sd-settings-open') && window.sdpdfCloseSettings) { window.sdpdfCloseSettings(); e.preventDefault(); return; }
    if (closeSomething()) e.preventDefault();
  });

  let ignorePop = false;
  window.addEventListener('popstate', () => {
    if (ignorePop) { ignorePop = false; return; }
    if (closeSomething() || goPrevious()) { if (!depth()) fillGuards(); return; }
    // On Home with nothing open: warn once, then let the next swipe close the app normally
    showToast('Swipe back again to close SD-PDF');
    const d = depth();
    if (d > 0) { ignorePop = true; try { history.go(-d); } catch (e) { ignorePop = false; } }
  });

  // ===========================================================================
  // 5. NO SILENT FAILURES
  // ===========================================================================
  let lastErr = 0;
  function friendly(msg) {
    if (!msg || /ResizeObserver|Script error|tailwind|AbortError|NotAllowedError/i.test(msg)) return;
    if (Date.now() - lastErr < 4000) return;
    lastErr = Date.now();
    showToast('Something went wrong: ' + String(msg).slice(0, 120) + ' — your work is saved. Try again, or reload.', 'error');
  }
  window.addEventListener('error', (e) => { if (e.message) friendly(e.message); });
  window.addEventListener('unhandledrejection', (e) => friendly(e.reason && (e.reason.message || String(e.reason))));

  // ===========================================================================
  // 6. NEW VERSION PROMPT
  // ===========================================================================
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    let hadController = !!navigator.serviceWorker.controller, prompted = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }       // first install, not an update
      if (prompted) return; prompted = true;
      actionToast('A new version of SD-PDF is ready', 'Reload', () => location.reload(), 60000);
    });
    setInterval(() => navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {}), 30 * 60 * 1000);
  }

  // ===========================================================================
  // Start
  // ===========================================================================
  // Rename the old built-in sample ("Acrobat-Welcome.pdf") for people who already have it saved.
  const prevRenderAllName = renderAll;
  renderAll = function () {
    try {
      const d = (state.docs || []).find(x => x.id === 'doc-welcome' && x.name === 'Acrobat-Welcome.pdf');
      if (d) { d.name = 'SD-PDF-Welcome.pdf'; setTimeout(() => { try { schedulePersist(); } catch (e) {} }, 0); }
    } catch (e) {}
    return prevRenderAllName.apply(this, arguments);
  };

  const prevQuick = renderQuickTools;
  renderQuickTools = function () { prevQuick.apply(this, arguments); setupUndoButtons(); updateUndoButtons(); };
  function init() {
    setupUndoButtons();
    try { H(getActiveDoc()); } catch (e) {}
    updateUndoButtons();
    const b = saveBadge(); if (b) { b.textContent = state.ephemeralMode ? '⚠ Not saved (RAM only)' : '✓ Saved'; b.className = 'text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap ' + (state.ephemeralMode ? 'bg-amber-100 text-amber-800' : 'text-emerald-700'); }
    try { history.replaceState({ sdpdf: 'base' }, ''); } catch (e) {}   // guards are added on the first tap
    askPersistentStorage();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else setTimeout(init, 0);
})();
