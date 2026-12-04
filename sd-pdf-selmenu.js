/* SD-PDF selection menu — right-click selected words or lines (or long-press on touch) for:
 *   Copy · Highlight (5 colours) · Underline · Strikethrough · Add comment · Add link · Search the web
 * Right-click an empty spot on a page: Add comment here · Select all text on this page.
 * Right-click a link you added: Open · Edit · Remove.
 * Highlights / underline / strike are stored as the same 'highlight' rectangles the Highlight tool
 * makes (so they render, erase, undo and save into the PDF the same way). Links are stored as
 * page annotations of type 'link' and written into the saved PDF as real clickable /Link /URI
 * (or /GoTo page) annotations. Loaded after sd-pdf-annot.js and sd-pdf-textlayer.js.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const HL = [['Yellow', 'rgba(253, 224, 71, 0.45)'], ['Green', 'rgba(74, 222, 128, 0.40)'], ['Blue', 'rgba(96, 165, 250, 0.40)'], ['Pink', 'rgba(244, 114, 182, 0.40)'], ['Orange', 'rgba(251, 146, 60, 0.42)']];
  const LINE_COLOR = { underline: 'rgba(37, 99, 235, 0.95)', strike: 'rgba(220, 38, 38, 0.95)' };

  const css = document.createElement('style');
  css.textContent = `
  #pl-ctx{position:fixed;z-index:95;min-width:228px;max-width:300px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 14px 34px rgba(15,23,42,.2);padding:6px;font:500 13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;user-select:none;-webkit-user-select:none}
  #pl-ctx .cx-q{font-size:11px;color:#64748b;padding:4px 8px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid #f1f5f9;margin-bottom:4px}
  #pl-ctx button.cx{display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:7px 8px;border-radius:9px;background:none;border:0;color:inherit;font:inherit;cursor:pointer}
  #pl-ctx button.cx:hover,#pl-ctx button.cx:focus-visible{background:#f1f5f9;outline:none}
  #pl-ctx button.cx svg{width:16px;height:16px;flex:none;color:#475569}
  #pl-ctx button.cx kbd{margin-left:auto;font:500 11px system-ui;color:#94a3b8}
  #pl-ctx .cx-sw{display:flex;gap:7px;padding:4px 8px 6px 34px}
  #pl-ctx .cx-sw button{width:20px;height:20px;border-radius:999px;border:2px solid #fff;box-shadow:0 0 0 1px #cbd5e1;cursor:pointer}
  #pl-ctx .cx-sw button:hover{box-shadow:0 0 0 2px #0f172a}
  #pl-ctx hr{border:0;border-top:1px solid #f1f5f9;margin:4px 2px}
  #pl-ctx .danger,#pl-ctx .danger svg{color:#e11d48}
  .annotation-layer .pl-link{position:absolute;pointer-events:none;border-bottom:1.5px solid rgba(37,99,235,.55);border-radius:2px;cursor:pointer}
  body.pl-sel .annotation-layer .pl-link{pointer-events:auto}
  .annotation-layer .pl-link:hover{background:rgba(37,99,235,.12)}
  `;
  document.head.appendChild(css);

  const I = {
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
    hl: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    ul: '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/>',
    st: '<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><path d="M4 12h16"/>',
    cm: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6M9 10h6"/>',
    ln: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    web: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    all: '<path d="M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M21 19a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M14 3h1M9 21h1M14 21h1M3 9v1M21 9v1M3 14v1M21 14v1"/>',
    open: '<path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    del: '<path d="M3 6h18"/><path d="M19 6l-1 14H6L5 6"/><path d="M9 6V4h6v2"/>'
  };
  const ic = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${I[n]}</svg>`;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');

  // ------------------------------------------------------------------ geometry
  function pageOf(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const card = el && el.closest && el.closest('#pdf-pages-container .pdf-page-card');
    if (!card) return null;
    const wrap = card.closest('[id^="pdf-page-wrap-"]');
    const layer = card.querySelector(':scope > .annotation-layer');
    if (!wrap || !layer) return null;
    return { card, layer, pIdx: +wrap.id.replace('pdf-page-wrap-', '') };
  }
  function cardAt(x, y) {
    for (const card of document.querySelectorAll('#pdf-pages-container .pdf-page-card')) {
      const r = card.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return pageOf(card);
    }
    return null;
  }
  // Rectangles of the selected text only (not of whole <div>s a selection fully contains).
  function textRects(range) {
    const out = [];
    const root = range.commonAncestorContainer;
    const walker = document.createTreeWalker(root.nodeType === 3 ? root.parentNode : root, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (range.intersectsNode(n) && n.nodeValue.trim()) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    let n;
    while ((n = walker.nextNode())) {
      const r = document.createRange();
      r.selectNodeContents(n);
      if (n === range.startContainer) r.setStart(n, range.startOffset);
      if (n === range.endContainer) r.setEnd(n, range.endOffset);
      for (const c of r.getClientRects()) if (c.width > 0.5 && c.height > 0.5) out.push(c);
    }
    return out;
  }
  // Selection -> { text, groups: Map(pIdx -> { page info, rects in % of the page }) }
  function selectionInfo() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = sel.toString().replace(/\s+\n/g, '\n').trim();
    if (!text) return null;
    const range = sel.getRangeAt(0);
    if (!pageOf(range.startContainer) && !pageOf(range.endContainer)) return null;
    const groups = new Map();
    for (const c of textRects(range)) {
      const pg = cardAt(c.left + c.width / 2, c.top + c.height / 2); if (!pg) continue;
      let g = groups.get(pg.pIdx);
      if (!g) { g = { pg, lr: pg.layer.getBoundingClientRect(), rects: [] }; groups.set(pg.pIdx, g); }
      const L = g.lr;
      g.rects.push({ x: (c.left - L.left) / L.width * 100, y: (c.top - L.top) / L.height * 100, w: c.width / L.width * 100, h: c.height / L.height * 100 });
    }
    groups.forEach(g => { g.rects = mergeLines(g.rects); });
    if (!groups.size) return null;
    return { text, groups, range: range.cloneRange() };
  }
  // Join the many small word boxes on each line into one box per line.
  function mergeLines(rs) {
    rs.sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x);
    const out = [];
    for (const r of rs) {
      const last = out[out.length - 1];
      if (last) {
        const cyA = last.y + last.h / 2, cyB = r.y + r.h / 2;
        const sameLine = Math.abs(cyA - cyB) < Math.min(last.h, r.h) * 0.6;
        const gap = r.x - (last.x + last.w);
        if (sameLine && gap < Math.max(last.h, r.h) * 1.6) {
          const x0 = Math.min(last.x, r.x), y0 = Math.min(last.y, r.y);
          const x1 = Math.max(last.x + last.w, r.x + r.w), y1 = Math.max(last.y + last.h, r.y + r.h);
          last.x = x0; last.y = y0; last.w = x1 - x0; last.h = y1 - y0;
          continue;
        }
      }
      out.push({ ...r });
    }
    return out;
  }

  // ------------------------------------------------------------------ actions
  const doc = () => getActiveDoc();
  const uidOf = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function commit() { try { schedulePersist(); } catch (e) {} renderPages(); try { renderReaderHeader(); } catch (e) {} }
  function clearSel() { try { window.getSelection().removeAllRanges(); } catch (e) {} }

  function addMarks(info, kind, color) {
    const d = doc(), group = uidOf('hl');
    info.groups.forEach((g, pIdx) => {
      const page = d.pages[pIdx]; if (!page) return;
      page.annotations = page.annotations || [];
      g.rects.forEach(r => {
        let y = r.y, h = r.h;
        if (kind === 'underline') { h = Math.max(0.12, r.h * 0.09); y = r.y + r.h - h; }
        else if (kind === 'strike') { h = Math.max(0.12, r.h * 0.08); y = r.y + r.h * 0.52 - h / 2; }
        page.annotations.push({ id: uidOf(group), group, type: 'highlight', mark: kind, x: r.x, y, w: r.w, h, color });
      });
    });
    clearSel(); commit();
    showToast(kind === 'underline' ? 'Underlined' : kind === 'strike' ? 'Struck through' : 'Highlighted', 'success');
  }

  function copyText(text) {
    const done = () => showToast('Copied', 'success');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => { try { document.execCommand('copy'); done(); } catch (e) {} });
    else { try { document.execCommand('copy'); done(); } catch (e) {} }
  }

  function commentModal(title, quote, onSave) {
    openModal(title, `
      <div class="space-y-3">
        ${quote ? `<div class="text-xs text-slate-600 bg-amber-50 border-l-4 border-amber-400 rounded px-3 py-2 max-h-24 overflow-y-auto">“${esc(quote.length > 300 ? quote.slice(0, 300) + '…' : quote)}”</div>` : ''}
        <textarea id="pl-cx-note" rows="3" placeholder="Write a comment (saved in the PDF as a sticky note)…" class="w-full p-3 text-sm border border-slate-300 rounded-xl outline-none focus:border-amber-500"></textarea>
        <button id="pl-cx-save" class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm">Post Comment</button>
      </div>`, () => {
      const ta = $('pl-cx-note'); ta.focus();
      const save = () => { const t = ta.value.trim(); if (!t) { ta.focus(); return; } closeModal(); onSave(t); };
      $('pl-cx-save').addEventListener('click', save);
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
    });
  }
  function pushComment(pIdx, x, y, text) {
    const d = doc();
    d.comments = d.comments || [];
    d.comments.push({ id: uidOf('cm'), pageIndex: pIdx, x: Math.max(0, Math.min(97, x)), y: Math.max(0, Math.min(97, y)), author: 'You', text, time: new Date().toLocaleString(), resolved: false });
    commit();
    try { if (state.leftDrawer === 'comments') renderLeftDrawer(); } catch (e) {}
    showToast('Comment added', 'success');
  }
  function commentOnSelection(info) {
    const quote = info.text.replace(/\s+/g, ' ');
    commentModal('Comment on selected text', quote, (note) => {
      // light highlight on the words + a sticky note at the end of the first line, like Acrobat
      const d = doc(), group = uidOf('hl');
      let first = null;
      info.groups.forEach((g, pIdx) => {
        const page = d.pages[pIdx]; if (!page) return;
        page.annotations = page.annotations || [];
        g.rects.forEach(r => page.annotations.push({ id: uidOf(group), group, type: 'highlight', x: r.x, y: r.y, w: r.w, h: r.h, color: HL[0][1] }));
        if (!first && g.rects.length) first = { pIdx, r: g.rects[0] };
      });
      clearSel();
      const short = quote.length > 90 ? quote.slice(0, 90) + '…' : quote;
      if (first) pushComment(first.pIdx, first.r.x + first.r.w + 0.6, first.r.y - 1.5, `${note}\n\n“${short}”`);
    });
  }

  function normUrl(v) {
    v = String(v || '').trim(); if (!v) return '';
    if (/^(page\s*)?\d+$/i.test(v)) return 'page:' + v.replace(/\D/g, '');
    if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(v)) return 'mailto:' + v;
    if (/^(https?|mailto|tel):/i.test(v)) return v;
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(v)) return 'https://' + v;
    return '';
  }
  function linkModal(title, current, onSave) {
    const shown = current && current.startsWith('page:') ? current.slice(5) : (current || '');
    openModal(title, `
      <div class="space-y-3">
        <label class="block text-xs font-semibold text-slate-600">Web address, email, or a page number in this PDF</label>
        <input id="pl-cx-url" type="text" inputmode="url" autocomplete="off" spellcheck="false" value="${esc(shown)}" placeholder="https://example.com  ·  name@mail.com  ·  5" class="w-full p-3 text-sm border border-slate-300 rounded-xl outline-none focus:border-blue-500">
        <div id="pl-cx-err" class="hidden text-xs text-rose-600">That doesn't look like a web address, email or page number.</div>
        <button id="pl-cx-link" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm">Save Link</button>
      </div>`, () => {
      const inp = $('pl-cx-url'); inp.focus(); inp.select();
      const save = () => {
        const u = normUrl(inp.value);
        const n = u.startsWith('page:') ? +u.slice(5) : 0;
        if (!u || (n && (n < 1 || n > doc().pages.length))) { $('pl-cx-err').classList.remove('hidden'); inp.focus(); return; }
        closeModal(); onSave(u);
      };
      $('pl-cx-link').addEventListener('click', save);
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    });
  }
  function linkOnSelection(info) {
    const guess = normUrl(info.text.trim()) && !/^\d+$/.test(info.text.trim()) ? info.text.trim() : '';
    linkModal('Add link to selected text', guess, (url) => {
      const d = doc(), group = uidOf('ln');
      info.groups.forEach((g, pIdx) => {
        const page = d.pages[pIdx]; if (!page) return;
        page.annotations = page.annotations || [];
        g.rects.forEach(r => page.annotations.push({ id: uidOf(group), group, type: 'link', x: r.x, y: r.y, w: r.w, h: r.h, url }));
      });
      clearSel(); commit();
      showToast('Link added', 'success');
    });
  }
  function linkParts(a) { const d = doc(); return d.pages.flatMap((p, pIdx) => (p.annotations || []).filter(x => x.type === 'link' && (x.id === a.id || (a.group && x.group === a.group))).map(x => ({ x, p }))); }
  function openLink(url) {
    if (url.startsWith('page:')) {
      const i = Math.max(0, Math.min(doc().pages.length - 1, (+url.slice(5)) - 1));
      state.currentPage = i;
      const t = $(`pdf-page-wrap-${i}`); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      try { renderReaderHeader(); } catch (e) {}
      return;
    }
    if (!/^(https?|mailto|tel):/i.test(url)) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  const linkLabel = (u) => u.startsWith('page:') ? 'Page ' + u.slice(5) : u.replace(/^mailto:/, '');

  // ------------------------------------------------------------------ menu
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function showMenu(x, y, items, quote) {
    closeMenu();
    menu = document.createElement('div'); menu.id = 'pl-ctx'; menu.setAttribute('role', 'menu');
    let html = quote ? `<div class="cx-q">“${esc(quote.replace(/\s+/g, ' ').slice(0, 80))}”</div>` : '';
    items.forEach((it, k) => {
      if (it === '-') { html += '<hr>'; return; }
      if (it.swatches) { html += `<div class="cx-sw">${HL.map(([n, c], j) => `<button data-sw="${j}" title="Highlight ${n}" style="background:${c.replace(/[\d.]+\)$/, '1)')}"></button>`).join('')}</div>`; return; }
      html += `<button class="cx ${it.danger ? 'danger' : ''}" role="menuitem" data-k="${k}">${ic(it.icon)}<span>${esc(it.label)}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}</button>`;
    });
    menu.innerHTML = html;
    document.body.appendChild(menu);
    menu.addEventListener('mousedown', e => e.preventDefault());   // keep the text selected while clicking
    menu.addEventListener('click', e => {
      const sw = e.target.closest('[data-sw]');
      if (sw) { const it = items.find(i => i.swatches); closeMenu(); it.swatches(HL[+sw.dataset.sw][1]); return; }
      const b = e.target.closest('[data-k]'); if (!b) return;
      const it = items[+b.dataset.k]; closeMenu(); it.run();
    });
    // keep on screen
    const r = menu.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    menu.style.left = Math.max(6, Math.min(x, vw - r.width - 6)) + 'px';
    menu.style.top = Math.max(6, (y + r.height > vh - 6) ? y - r.height : y) + 'px';
    const first = menu.querySelector('button.cx'); if (first) first.focus({ preventScroll: true });
  }

  function selectionItems(info) {
    return [
      { icon: 'copy', label: 'Copy', kbd: mac ? '⌘C' : 'Ctrl+C', run: () => copyText(info.text) },
      '-',
      { icon: 'hl', label: 'Highlight', run: () => addMarks(info, 'highlight', state.highlightColor || HL[0][1]) },
      { swatches: (c) => { state.highlightColor = c; try { localStorage.setItem('sdpdf.hlColor', c); } catch (e) {} addMarks(info, 'highlight', c); } },
      { icon: 'ul', label: 'Underline', run: () => addMarks(info, 'underline', LINE_COLOR.underline) },
      { icon: 'st', label: 'Strikethrough', run: () => addMarks(info, 'strike', LINE_COLOR.strike) },
      '-',
      { icon: 'cm', label: 'Add comment…', run: () => commentOnSelection(info) },
      { icon: 'ln', label: 'Add link…', run: () => linkOnSelection(info) },
      '-',
      { icon: 'web', label: `Search the web`, run: () => window.open('https://www.google.com/search?q=' + encodeURIComponent(info.text.replace(/\s+/g, ' ').slice(0, 300)), '_blank', 'noopener') }
    ];
  }
  function pageItems(pg, px, py) {
    return [
      { icon: 'cm', label: 'Add comment here…', run: () => commentModal('Add Comment', '', (t) => pushComment(pg.pIdx, px, py, t)) },
      { icon: 'all', label: 'Select all text on this page', run: () => {
        const src = pg.card.querySelector('.pl-tl') || pg.card.querySelector(':scope > .relative');
        if (!src) return;
        const r = document.createRange(); r.selectNodeContents(src);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      } }
    ];
  }
  function linkItems(a) {
    return [
      { icon: 'open', label: 'Open ' + linkLabel(a.url).slice(0, 34), run: () => openLink(a.url) },
      { icon: 'copy', label: 'Copy link', run: () => copyText(a.url.startsWith('page:') ? linkLabel(a.url) : a.url) },
      { icon: 'edit', label: 'Edit link…', run: () => linkModal('Edit link', a.url, (u) => { linkParts(a).forEach(({ x }) => { x.url = u; }); commit(); showToast('Link updated', 'success'); }) },
      { icon: 'del', label: 'Remove link', danger: true, run: () => { linkParts(a).forEach(({ x, p }) => { p.annotations = p.annotations.filter(y => y !== x); }); commit(); showToast('Link removed'); } }
    ];
  }
  const findLink = (el) => {
    const n = el && el.closest && el.closest('.pl-link'); if (!n) return null;
    const pg = pageOf(n); if (!pg) return null;
    return (doc().pages[pg.pIdx].annotations || []).find(a => a.id === n.dataset.id) || null;
  };

  // Right-click (mouse / trackpad / pen)
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest || !e.target.closest('#pdf-pages-container')) return;
    if (e.target.closest('input,textarea,select,[contenteditable="true"]')) return;
    const a = findLink(e.target);
    if (a) { e.preventDefault(); showMenu(e.clientX, e.clientY, linkItems(a)); return; }
    const info = selectionInfo();
    if (info) {
      // only if the click is on/near the selected text; otherwise treat it as a page click
      const near = [...info.groups.values()].some(g => g.rects.some(r => {
        const L = g.lr, x0 = L.left + r.x / 100 * L.width, y0 = L.top + r.y / 100 * L.height;
        return e.clientX >= x0 - 12 && e.clientX <= x0 + r.w / 100 * L.width + 12 && e.clientY >= y0 - 12 && e.clientY <= y0 + r.h / 100 * L.height + 12;
      }));
      if (near) { e.preventDefault(); showMenu(e.clientX, e.clientY, selectionItems(info), info.text); return; }
    }
    const pg = cardAt(e.clientX, e.clientY); if (!pg) return;
    e.preventDefault();
    const L = pg.layer.getBoundingClientRect();
    showMenu(e.clientX, e.clientY, pageItems(pg, (e.clientX - L.left) / L.width * 100, (e.clientY - L.top) / L.height * 100));
  });

  // Touch: after a long-press selection settles, offer the same menu just below it.
  let touchSel = false, tmr = 0;
  document.addEventListener('pointerdown', (e) => {
    touchSel = e.pointerType === 'touch';
    if (menu && !menu.contains(e.target)) closeMenu();
  }, true);
  document.addEventListener('selectionchange', () => {
    if (!touchSel) return;
    clearTimeout(tmr);
    tmr = setTimeout(() => {
      const info = selectionInfo(); if (!info) return;
      const rs = info.range.getBoundingClientRect();
      showMenu(Math.max(8, rs.left), rs.bottom + 34, selectionItems(info), info.text);   // below the phone's own copy bar
    }, 650);
  });
  // Clicking a link you added (Pointer tool)
  document.addEventListener('click', (e) => {
    const a = findLink(e.target); if (!a) return;
    if (state.cursorTool && state.cursorTool !== 'select') return;
    e.preventDefault(); e.stopPropagation(); openLink(a.url);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('scroll', closeMenu, true);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);

  // ------------------------------------------------------------------ draw links on the pages
  function paintLinks() {
    const d = doc(); if (!d) return;
    d.pages.forEach((p, i) => {
      const links = (p.annotations || []).filter(a => a.type === 'link');
      const wrap = $(`pdf-page-wrap-${i}`); if (!wrap) return;
      const layer = wrap.querySelector('.pdf-page-card > .annotation-layer'); if (!layer) return;
      layer.querySelectorAll(':scope > .pl-link').forEach(n => n.remove());
      links.forEach(a => {
        const n = document.createElement('a');
        n.className = 'pl-link'; n.dataset.id = a.id; n.title = linkLabel(a.url);
        n.style.left = a.x + '%'; n.style.top = a.y + '%'; n.style.width = a.w + '%'; n.style.height = a.h + '%';
        if (!a.url.startsWith('page:')) { n.href = a.url; n.target = '_blank'; n.rel = 'noopener noreferrer'; }
        layer.appendChild(n);
      });
    });
  }
  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); try { paintLinks(); } catch (e) {} closeMenu(); return r; };

  // ------------------------------------------------------------------ save links into the PDF
  const isLink = (a) => a.type === 'link';
  const prevBuild = buildRealPdfBytes;
  buildRealPdfBytes = async function (d, options) {
    const has = d.pages.some(p => (p.annotations || []).some(isLink));
    if (!has) return prevBuild.apply(this, arguments);
    const stripped = { ...d, pages: d.pages.map(p => ({ ...p, annotations: (p.annotations || []).filter(a => !isLink(a)) })) };
    const bytes = await prevBuild.call(this, stripped, options);
    const lib = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = lib.getPages(), ctx = lib.context, N = PDFLib.PDFName;
    d.pages.forEach((p, i) => {
      const pg = pages[i]; if (!pg) return;
      const { width: pw, height: ph } = pg.getSize();
      const refs = [];
      (p.annotations || []).filter(isLink).forEach(a => {
        const rect = [a.x / 100 * pw, ph - (a.y + a.h) / 100 * ph, (a.x + a.w) / 100 * pw, ph - a.y / 100 * ph];
        let action;
        if (a.url.startsWith('page:')) {
          const t = pages[Math.max(0, Math.min(pages.length - 1, (+a.url.slice(5)) - 1))];
          action = ctx.obj({ S: N.of('GoTo'), D: [t.ref, N.of('Fit')] });
        } else action = ctx.obj({ S: N.of('URI'), URI: PDFLib.PDFString.of(a.url) });
        refs.push(ctx.register(ctx.obj({ Type: N.of('Annot'), Subtype: N.of('Link'), Rect: rect, Border: [0, 0, 0], A: action })));
      });
      if (!refs.length) return;
      const ex = pg.node.lookup(N.of('Annots'));
      if (ex && ex.push) refs.forEach(r => ex.push(r));
      else pg.node.set(N.of('Annots'), ctx.obj(refs));
    });
    return await lib.save({ useObjectStreams: true });
  };

  try { paintLinks(); } catch (e) {}
  window.sdpdfSelMenu = { close: closeMenu };
})();
