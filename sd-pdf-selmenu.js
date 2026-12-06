/* SD-PDF selection menu — right-click selected words or lines (or long-press on touch) for:
 *   Copy · Highlight (5 colours) · Underline · Strikethrough · Add comment · Add link · Search the web
 * Comments open in a box docked on the left of the page, links in a panel on the right (bottom sheet on phones). Links can go
 * to the web or to words/pages in this PDF; page links get an automatic link back on the target.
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
  /* Touch: a compact sheet of big chips, placed clear of the selected words and the phone's own
     selection handles, copy bar and search bar (never on top of the text you picked). */
  #pl-ctx.touch{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;max-width:none;width:min(560px,calc(100vw - 16px));padding:10px;border-radius:18px}
  #pl-ctx.touch .cx-q{flex-basis:100%;margin:0;padding:0 4px 6px;font-size:12px}
  #pl-ctx.touch hr{display:none}
  #pl-ctx.touch button.cx{width:auto;min-height:44px;padding:9px 14px;border:1px solid #e2e8f0;border-radius:999px;background:#f8fafc;font:600 14px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;touch-action:manipulation}
  #pl-ctx.touch button.cx.lead{background:#0f172a;border-color:#0f172a;color:#fff}
  #pl-ctx.touch button.cx.lead svg{color:#fff}
  #pl-ctx.touch button.cx kbd{display:none}
  #pl-ctx.touch .cx-sw{padding:0 4px;gap:10px}
  #pl-ctx.touch .cx-sw button{width:30px;height:30px}
  #pl-ctx.touch .pressed{background:#e2e8f0!important}
  .pl-side{display:none;flex-direction:column;width:20rem;flex:none;background:#fff;border-left:1px solid #e2e8f0;z-index:30;min-height:0;font:13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a}
  .pl-side.on{display:flex}
  body.pl-lnk-open #tool-panel{display:none!important}
  .pl-side.pl-left{border-left:0;border-right:1px solid #e2e8f0}
  @media (min-width:768px){
    body.pl-cmt-open #left-drawer,body.pl-cmt-open #tool-panel{display:none!important}   /* give the page the room */
    body.pl-cmt-open #floating-quick-tools{left:calc(4rem + 20rem + 10px)!important}   /* keep the tools beside the box (unless you moved them) */
  }
  .pl-side .pc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:12px 14px;border-bottom:1px solid #e2e8f0}
  .pl-side .pc-t{font-weight:700;font-size:14px}
  .pl-side .pc-sub{font-size:11px;color:#64748b;margin-top:2px}
  .pl-side .pc-x{padding:4px;border-radius:8px;color:#64748b;background:none;border:0;cursor:pointer}
  .pl-side .pc-x:hover{background:#f1f5f9}
  .pl-side .pc-body{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
  .pl-side .pc-q{font-size:12px;color:#475569;background:#fffbeb;border-left:4px solid #f59e0b;border-radius:6px;padding:8px 10px;max-height:110px;overflow-y:auto}
  .pl-side textarea{width:100%;box-sizing:border-box;padding:10px 12px;font:inherit;font-size:14px;border:1px solid #cbd5e1;border-radius:12px;outline:none;resize:vertical;min-height:90px}
  .pl-side textarea:focus{border-color:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.18)}
  .pl-side .pc-act{display:flex;align-items:center;gap:8px}
  .pl-side .pc-hint{flex:1;font-size:11px;color:#94a3b8}
  .pl-side .pc-cancel{padding:7px 12px;border-radius:10px;border:1px solid #e2e8f0;background:#fff;font:600 13px system-ui;color:#334155;cursor:pointer}
  .pl-side .pc-post{padding:7px 16px;border-radius:10px;border:0;background:#f59e0b;color:#fff;font:700 13px system-ui;cursor:pointer}
  .pl-side .pc-post:hover{background:#d97706}
  .pl-side .pc-lt{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#64748b;margin-top:6px}
  .pl-side .pc-list{display:flex;flex-direction:column;gap:8px}
  .pl-side .pc-item{display:flex;gap:8px;align-items:flex-start;padding:8px;border:1px solid #f1f5f9;border-radius:10px;background:#f8fafc}
  .pl-side .pc-n{flex:none;width:20px;height:20px;border-radius:999px;background:#f59e0b;color:#fff;font:700 11px system-ui;display:flex;align-items:center;justify-content:center}
  .pl-side .pc-tx{flex:1;min-width:0;font-size:12.5px;line-height:1.4;word-wrap:break-word}
  .pl-side .pc-m{font-size:10.5px;color:#94a3b8;margin-top:3px}
  .pl-side .pc-del{flex:none;border:0;background:none;color:#94a3b8;font-size:18px;line-height:1;cursor:pointer;padding:0 2px}
  .pl-side .pc-del:hover{color:#e11d48}
  .pl-side .pl-seg{display:flex;background:#f1f5f9;border-radius:11px;padding:3px;gap:3px}
  .pl-side .pl-seg button{flex:1;padding:7px 6px;border:0;border-radius:9px;background:none;font:600 12.5px system-ui;color:#475569;cursor:pointer}
  .pl-side .pl-seg button.on{background:#fff;color:#1d4ed8;box-shadow:0 1px 3px rgba(15,23,42,.12)}
  .pl-side .pl-lbl{display:block;font-size:11.5px;font-weight:600;color:#475569;margin-bottom:5px}
  .pl-side .pl-in{width:100%;box-sizing:border-box;padding:9px 11px;font:14px system-ui;border:1px solid #cbd5e1;border-radius:11px;outline:none}
  .pl-side .pl-in:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.15)}
  .pl-side .pl-tgt{margin-top:8px;font-size:12px;color:#475569;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;padding:8px 10px;line-height:1.45}
  .pl-side .pl-tgt.ok{background:#f0fdf4;border:1px solid #86efac;color:#166534}
  .pl-side .pl-tgt button{margin-left:6px;border:0;background:none;color:#2563eb;font:600 12px system-ui;cursor:pointer;text-decoration:underline}
  .pl-side .pc-hint2{font-size:11px;color:#64748b;margin-top:6px}
  .pl-side .pc-qb{background:#eff6ff;border-left-color:#2563eb}
  .pl-side .pl-err{font-size:12px;color:#e11d48;min-height:0}
  .pl-side .pl-err:empty{display:none}
  .pl-side .pc-post.pl-blue{background:#2563eb}
  .pl-side .pc-post.pl-blue:hover{background:#1d4ed8}
  .annotation-layer .pl-lk-pend{position:absolute;pointer-events:none;border-radius:2px}
  .annotation-layer .lk-src{background:rgba(37,99,235,.14);outline:1.5px dashed #2563eb}
  .annotation-layer .lk-tgt{background:rgba(34,197,94,.18);outline:1.5px dashed #16a34a}
  .annotation-layer .pl-link.pl-chip{height:auto;width:auto;white-space:nowrap;border:1px solid #93c5fd;background:#eff6ff;color:#1d4ed8;font:600 11px system-ui;padding:2px 8px;border-radius:999px;text-decoration:none;box-shadow:0 1px 2px rgba(15,23,42,.08);pointer-events:auto}
  .annotation-layer .pl-link.pl-flash{animation:plflash 1.8s ease-out}
  @keyframes plflash{0%,40%{background:rgba(250,204,21,.65);box-shadow:0 0 0 4px rgba(250,204,21,.4)}100%{background:transparent;box-shadow:none}}
  .annotation-layer .pl-cx-pend{position:absolute;pointer-events:none}
  .annotation-layer .pc-hlr{background:rgba(253,224,71,.38);outline:1.5px dashed #f59e0b;border-radius:2px}
  .annotation-layer .pc-pin{width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:999px;background:#f59e0b;border:2px solid #fff;box-shadow:0 0 0 4px rgba(245,158,11,.35);animation:pcpulse 1.2s ease-in-out infinite}
  @keyframes pcpulse{50%{box-shadow:0 0 0 9px rgba(245,158,11,.12)}}
  @media (max-width:767px){
    .pl-side{position:fixed;left:0;right:0;bottom:56px;width:auto;max-height:46vh;border-left:0;border-top:1px solid #e2e8f0;border-radius:18px 18px 0 0;box-shadow:0 -10px 30px rgba(15,23,42,.18)}
    .pl-side textarea{min-height:64px}
    body.pl-cmt-open #pdf-viewport,body.pl-lnk-open #pdf-viewport{padding-bottom:50vh!important}
  }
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
    del: '<path d="M3 6h18"/><path d="M19 6l-1 14H6L5 6"/><path d="M9 6V4h6v2"/>',
    rd: '<rect x="3" y="9" width="18" height="6" rx="1" fill="currentColor"/><path d="M3 5h18M3 19h18"/>'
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

  // ---------------------------------------------------------------- comment side panel
  // Docked to the right of the page on wide screens (a bottom sheet on phones), so the page and
  // the comment box are on screen together. The spot (and the selected words) are marked on the
  // page while you type.
  let pend = null;   // { pIdx, x, y, quote, groups }
  function pageComments(pIdx) { return (doc().comments || []).filter(c => c.pageIndex === pIdx); }
  function ensurePanel() {
    let el = $('pl-cmt'); if (el) return el;
    el = document.createElement('aside'); el.id = 'pl-cmt'; el.className = 'pl-side';
    el.innerHTML = `
      <div class="pc-head"><div><div class="pc-t">Add comment</div><div class="pc-sub" id="pl-cmt-sub"></div></div>
        <button class="pc-x" id="pl-cmt-x" title="Close (Esc)"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>
      <div class="pc-body">
        <div class="pc-q" id="pl-cmt-q"></div>
        <textarea id="pl-cmt-ta" rows="4" placeholder="Write a comment… (saved in the PDF as a sticky note)"></textarea>
        <div class="pc-act"><span class="pc-hint">${mac ? '⌘' : 'Ctrl'}+Enter to post</span><button class="pc-cancel" id="pl-cmt-cancel">Cancel</button><button class="pc-post" id="pl-cmt-post">Post</button></div>
        <div class="pc-lt" id="pl-cmt-lt"></div>
        <div class="pc-list" id="pl-cmt-list"></div>
      </div>`;
    el.classList.add('pl-left');
    const ld = $('left-drawer'), vp = $('pdf-viewport');
    if (ld) ld.after(el); else if (vp) vp.before(el); else ($('view-reader') || document.body).appendChild(el);
    $('pl-cmt-x').onclick = closePanel; $('pl-cmt-cancel').onclick = closePanel;
    $('pl-cmt-post').onclick = postPending;
    $('pl-cmt-ta').addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); postPending(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); }
    });
    return el;
  }
  function renderPanelList() {
    if (!pend) return;
    const list = pageComments(pend.pIdx);
    $('pl-cmt-lt').textContent = list.length ? `Comments on page ${pend.pIdx + 1} (${list.length})` : '';
    $('pl-cmt-list').innerHTML = list.map((c, i) => `<div class="pc-item" data-cid="${esc(c.id)}"><span class="pc-n">${i + 1}</span><div class="pc-tx"><div>${esc(c.text).replace(/\n/g, '<br>')}</div><div class="pc-m">${esc(c.author || 'You')} · ${esc(c.time || '')}</div></div><button class="pc-del" data-del="${esc(c.id)}" title="Delete comment">×</button></div>`).join('');
    $('pl-cmt-list').querySelectorAll('[data-del]').forEach(b => b.onclick = (e) => {
      e.stopPropagation(); const d = doc(); d.comments = (d.comments || []).filter(c => c.id !== b.dataset.del); commit(); renderPanelList();
      try { if (state.leftDrawer === 'comments') renderLeftDrawer(); } catch (er) {}
    });
  }
  function paintPending() {
    document.querySelectorAll('.pl-cx-pend').forEach(n => n.remove());
    if (!pend) return;
    const draw = (pIdx, cls, css) => {
      const layer = document.querySelector(`#pdf-page-wrap-${pIdx} .pdf-page-card > .annotation-layer`); if (!layer) return null;
      const n = document.createElement('div'); n.className = 'pl-cx-pend ' + cls; n.style.cssText = css; layer.appendChild(n); return n;
    };
    if (pend.groups) pend.groups.forEach((g, pIdx) => g.rects.forEach(r => draw(pIdx, 'pc-hlr', `left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%`)));
    draw(pend.pIdx, 'pc-pin', `left:${pend.x}%;top:${pend.y}%`);
  }
  function openPanel(p) {
    if (lnk) closeLinkPanel();
    pend = p;
    const el = ensurePanel();
    $('pl-cmt-sub').textContent = `Page ${p.pIdx + 1}` + (p.quote ? ' · on selected text' : '');
    const q = $('pl-cmt-q');
    if (p.quote) { q.style.display = ''; q.textContent = '“' + (p.quote.length > 300 ? p.quote.slice(0, 300) + '…' : p.quote) + '”'; } else q.style.display = 'none';
    const ta = $('pl-cmt-ta'); ta.value = '';
    document.body.classList.add('pl-cmt-open');
    el.classList.add('on');
    renderPanelList(); paintPending();
    // keep the commented spot visible (above the bottom sheet on phones)
    requestAnimationFrame(() => {
      const pin = document.querySelector('.pl-cx-pend.pc-pin'), vp = $('pdf-viewport');
      if (pin && vp) {
        const pr = pin.getBoundingClientRect(), vr = vp.getBoundingClientRect();
        const bottom = innerWidth < 768 ? Math.min(vr.bottom, el.getBoundingClientRect().top) : vr.bottom;
        if (pr.top < vr.top + 20 || pr.bottom > bottom - 20) vp.scrollTop += pr.top - (vr.top + (bottom - vr.top) * 0.3);
      }
      try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    });
  }
  function closePanel() {
    pend = null;
    const el = $('pl-cmt'); if (el) el.classList.remove('on');
    document.body.classList.remove('pl-cmt-open');
    paintPending();
  }
  function postPending() {
    if (!pend) return;
    const ta = $('pl-cmt-ta'), note = ta.value.trim();
    if (!note) { ta.focus(); return; }
    const p = pend, d = doc();
    let text = note;
    if (p.groups) {
      // light highlight on the commented words, like Acrobat
      const group = uidOf('hl');
      p.groups.forEach((g, pIdx) => {
        const page = d.pages[pIdx]; if (!page) return;
        page.annotations = page.annotations || [];
        g.rects.forEach(r => page.annotations.push({ id: uidOf(group), group, type: 'highlight', x: r.x, y: r.y, w: r.w, h: r.h, color: HL[0][1] }));
      });
      const short = p.quote.length > 90 ? p.quote.slice(0, 90) + '…' : p.quote;
      text = `${note}\n\n“${short}”`;
      clearSel();
    }
    pend = null; paintPending();
    pushComment(p.pIdx, p.x, p.y, text);
    // stay open on the same page so the next comment can be typed straight away
    pend = { pIdx: p.pIdx, x: p.x, y: Math.min(95, p.y + 3.5), quote: '', groups: null, posted: true };   // a second note goes just below
    $('pl-cmt-sub').textContent = `Page ${p.pIdx + 1}`;
    $('pl-cmt-q').style.display = 'none'; ta.value = '';
    renderPanelList();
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
    let first = null;
    info.groups.forEach((g, pIdx) => { if (!first && g.rects.length) first = { pIdx, r: g.rects[0] }; });
    if (!first) return;
    openPanel({ pIdx: first.pIdx, x: first.r.x + first.r.w + 0.6, y: first.r.y - 1.5, quote: info.text.replace(/\s+/g, ' '), groups: info.groups });
  }

  function normUrl(v) {
    v = String(v || '').trim(); if (!v) return '';
    if (/^(page\s*)?\d+$/i.test(v)) return 'page:' + v.replace(/\D/g, '');
    if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(v)) return 'mailto:' + v;
    if (/^(https?|mailto|tel):/i.test(v)) return v;
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(v)) return 'https://' + v;
    return '';
  }
  // ---------------------------------------------------------------- link side panel
  // Web / email links, or a link to another page of this PDF. For a page link you can type the
  // page number or simply scroll there and select the words to jump to; a link back to where you
  // started is added on the target automatically (on the selected words, or as a small
  // "Back to p.N" tag at the top of the target page).
  let lnk = null;    // { src: {groups, quote, pIdx}, mode, target, edit }
  function sideOpen() { document.body.classList.add('pl-lnk-open'); }
  function sideClosedIfNone() { if (!lnk) document.body.classList.remove('pl-lnk-open'); }
  function ensureLinkPanel() {
    let el = $('pl-lnk'); if (el) return el;
    el = document.createElement('aside'); el.id = 'pl-lnk'; el.className = 'pl-side';
    el.innerHTML = `
      <div class="pc-head"><div><div class="pc-t" id="pl-lnk-t">Add link</div><div class="pc-sub" id="pl-lnk-sub"></div></div>
        <button class="pc-x" id="pl-lnk-x" title="Close (Esc)"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>
      <div class="pc-body">
        <div class="pc-q pc-qb" id="pl-lnk-q"></div>
        <div class="pl-seg" id="pl-lnk-seg"><button data-m="web">Web or email</button><button data-m="page">Page in this PDF</button></div>
        <div data-pane="web">
          <label class="pl-lbl" for="pl-lnk-url">Web address or email</label>
          <input id="pl-lnk-url" class="pl-in" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://example.com  or  name@mail.com">
        </div>
        <div data-pane="page">
          <label class="pl-lbl" for="pl-lnk-pg">Go to page</label>
          <input id="pl-lnk-pg" class="pl-in" type="number" min="1" placeholder="Page number">
          <div class="pl-tgt" id="pl-lnk-tgt"></div>
          <div class="pc-hint2">A link back to this spot is added on the target page automatically.</div>
        </div>
        <div class="pl-err" id="pl-lnk-err"></div>
        <div class="pc-act"><span class="pc-hint">Enter to save</span><button class="pc-cancel" id="pl-lnk-cancel">Cancel</button><button class="pc-post pl-blue" id="pl-lnk-save">Save link</button></div>
      </div>`;
    const tp = $('tool-panel');
    if (tp) tp.after(el); else ($('view-reader') || document.body).appendChild(el);
    $('pl-lnk-x').onclick = closeLinkPanel; $('pl-lnk-cancel').onclick = closeLinkPanel;
    $('pl-lnk-save').onclick = saveLink;
    el.querySelectorAll('[data-m]').forEach(b => b.onclick = () => setLinkMode(b.dataset.m));
    ['pl-lnk-url', 'pl-lnk-pg'].forEach(id => $(id).addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); saveLink(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLinkPanel(); }
    }));
    $('pl-lnk-pg').addEventListener('input', () => {
      if (lnk && lnk.target && +$('pl-lnk-pg').value !== lnk.target.pIdx + 1) { lnk.target = null; showTarget(); paintLinkPending(); }
      $('pl-lnk-err').textContent = '';
    });
    $('pl-lnk-url').addEventListener('input', () => { $('pl-lnk-err').textContent = ''; });
    return el;
  }
  function setLinkMode(m) {
    if (!lnk) return;
    lnk.mode = m;
    const el = $('pl-lnk');
    el.querySelectorAll('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    el.querySelectorAll('[data-pane]').forEach(p => { p.style.display = p.dataset.pane === m ? '' : 'none'; });
    $('pl-lnk-err').textContent = '';
    const inp = m === 'web' ? $('pl-lnk-url') : $('pl-lnk-pg');
    setTimeout(() => { try { inp.focus({ preventScroll: true }); } catch (e) {} }, 0);
    paintLinkPending();
  }
  function showTarget() {
    const t = $('pl-lnk-tgt'); if (!t || !lnk) return;
    if (lnk.target) {
      t.className = 'pl-tgt ok';
      t.innerHTML = `<b>Jumps to:</b> “${esc(lnk.target.quote.slice(0, 80))}${lnk.target.quote.length > 80 ? '…' : ''}” on page ${lnk.target.pIdx + 1} <button id="pl-lnk-clr" title="Link to the top of the page instead">Clear</button>`;
      $('pl-lnk-clr').onclick = () => { lnk.target = null; showTarget(); paintLinkPending(); };
    } else {
      t.className = 'pl-tgt';
      t.innerHTML = 'Or scroll to the page you want and <b>select the words to jump to</b> — they will be used as the target.';
    }
  }
  function openLinkPanel(o) {
    closePanel();
    lnk = { src: o.src || null, edit: o.edit || null, mode: 'web', target: null };
    const el = ensureLinkPanel();
    const n = doc().pages.length;
    $('pl-lnk-pg').max = n; $('pl-lnk-pg').value = '';
    $('pl-lnk-url').value = ''; $('pl-lnk-err').textContent = '';
    $('pl-lnk-t').textContent = o.edit ? 'Edit link' : 'Add link';
    const q = $('pl-lnk-q');
    if (lnk.src && lnk.src.quote) { q.style.display = ''; q.textContent = '“' + lnk.src.quote.slice(0, 200) + (lnk.src.quote.length > 200 ? '…' : '') + '”'; } else q.style.display = 'none';
    $('pl-lnk-sub').textContent = lnk.src ? `From page ${lnk.src.pIdx + 1}` : '';
    $('pl-lnk-seg').style.display = o.edit ? 'none' : '';
    let mode = 'web';
    if (o.edit) { $('pl-lnk-url').value = o.edit.url.replace(/^mailto:/, ''); }
    else if (lnk.src) {
      const t = lnk.src.quote.trim(), u = normUrl(t);
      if (u && !u.startsWith('page:')) $('pl-lnk-url').value = t;          // the words are a web address / email
      else if (/^(p\.?|page)\s*\d+$/i.test(t) || /^\d+$/.test(t)) { mode = 'page'; $('pl-lnk-pg').value = t.replace(/\D/g, ''); }   // "page 5"
    }
    showTarget();
    clearSel();                                    // the source words are kept; a new selection now picks the target
    sideOpen(); el.classList.add('on');
    setLinkMode(mode);
  }
  function closeLinkPanel() {
    lnk = null;
    const el = $('pl-lnk'); if (el) el.classList.remove('on');
    sideClosedIfNone(); paintLinkPending();
  }
  function paintLinkPending() {
    document.querySelectorAll('.pl-lk-pend').forEach(n => n.remove());
    if (!lnk) return;
    const draw = (groups, cls) => groups.forEach((g, pIdx) => {
      const layer = document.querySelector(`#pdf-page-wrap-${pIdx} .pdf-page-card > .annotation-layer`); if (!layer) return;
      g.rects.forEach(r => { const n = document.createElement('div'); n.className = 'pl-lk-pend ' + cls; n.style.cssText = `left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%`; layer.appendChild(n); });
    });
    if (lnk.src) draw(lnk.src.groups, 'lk-src');
    if (lnk.target && lnk.mode === 'page') draw(lnk.target.groups, 'lk-tgt');
  }
  // While the link panel is open, selecting words anywhere in the PDF picks them as the target.
  let lsTmr = 0;
  document.addEventListener('selectionchange', () => {
    if (!lnk || lnk.edit) return;
    clearTimeout(lsTmr);
    lsTmr = setTimeout(() => {
      if (!lnk) return;
      const info = selectionInfo(); if (!info) return;
      let first = null; info.groups.forEach((g, pIdx) => { if (first == null && g.rects.length) first = pIdx; });
      if (first == null) return;
      const only = new Map([[first, info.groups.get(first)]]);
      lnk.target = { pIdx: first, groups: only, quote: info.text.replace(/\s+/g, ' ') };
      if (lnk.mode !== 'page') setLinkMode('page');
      $('pl-lnk-pg').value = first + 1;
      showTarget(); paintLinkPending();
    }, 300);
  });
  function addLinkRects(groups, base) {
    const d = doc();
    groups.forEach((g, pIdx) => {
      const page = d.pages[pIdx]; if (!page) return;
      page.annotations = page.annotations || [];
      g.rects.forEach(r => page.annotations.push({ id: uidOf(base.group), type: 'link', x: r.x, y: r.y, w: r.w, h: r.h, ...base }));
    });
  }
  function firstRect(groups) { let out = null; groups.forEach((g, pIdx) => { if (!out && g.rects.length) out = { pIdx, r: g.rects[0] }; }); return out; }
  function saveLink() {
    if (!lnk) return;
    const err = (m, id) => { $('pl-lnk-err').textContent = m; if (id) $(id).focus(); };
    const d = doc(), N = d.pages.length;
    if (lnk.edit) {
      const u = normUrl($('pl-lnk-url').value);
      if (!u || u.startsWith('page:')) return err('Enter a web address (e.g. gsi.gov.in) or an email.', 'pl-lnk-url');
      linkParts(lnk.edit).forEach(({ x }) => { x.url = u; });
      closeLinkPanel(); commit(); showToast('Link updated', 'success'); return;
    }
    if (!lnk.src) return closeLinkPanel();
    if (lnk.mode === 'web') {
      const u = normUrl($('pl-lnk-url').value);
      if (!u || u.startsWith('page:')) return err('That doesn’t look like a web address or email. For a page of this PDF use “Page in this PDF”.', 'pl-lnk-url');
      addLinkRects(lnk.src.groups, { group: uidOf('ln'), url: u });
      closeLinkPanel(); commit(); showToast('Link added', 'success'); return;
    }
    const n = lnk.target ? lnk.target.pIdx + 1 : parseInt($('pl-lnk-pg').value, 10);
    if (!n || n < 1 || n > N) return err(`Enter a page number from 1 to ${N}, or select the words to jump to.`, 'pl-lnk-pg');
    const sp = lnk.src.pIdx, sFirst = firstRect(lnk.src.groups);
    const srcGroup = uidOf('ln'), backGroup = uidOf('lb');
    const tgtY = lnk.target ? Math.min(...[...lnk.target.groups.values()][0].rects.map(r => r.y)) : 0;
    addLinkRects(lnk.src.groups, { group: srcGroup, url: 'page:' + n, dest: { p: n - 1, y: tgtY }, pair: backGroup });
    const backBase = { group: backGroup, url: 'page:' + (sp + 1), dest: { p: sp, y: sFirst ? sFirst.r.y : 0 }, pair: srcGroup, back: true, from: lnk.src.quote.slice(0, 60) };
    if (lnk.target) addLinkRects(lnk.target.groups, backBase);
    else {
      // no words picked on the target: put a small "Back to p.N" tag in the top-right corner
      const page = d.pages[n - 1]; page.annotations = page.annotations || [];
      const k = page.annotations.filter(a => a.type === 'link' && a.chip).length;
      page.annotations.push({ id: uidOf(backGroup), type: 'link', chip: true, x: 76, y: 1.2 + k * 3.4, w: 22, h: 2.8, ...backBase });
    }
    closeLinkPanel(); commit();
    showToast(`Linked to page ${n} · link back added there`, 'success');
  }
  function linkOnSelection(info) {
    const f = firstRect(info.groups); if (!f) return;
    openLinkPanel({ src: { groups: info.groups, quote: info.text.replace(/\s+/g, ' '), pIdx: f.pIdx } });
  }
  function allLinks() { const d = doc(); return d.pages.flatMap((p) => (p.annotations || []).filter(x => x.type === 'link').map(x => ({ x, p }))); }
  function linkParts(a) { return allLinks().filter(({ x }) => x.id === a.id || (a.group && x.group === a.group)); }
  function removeLink(a) {
    const parts = allLinks().filter(({ x }) => x.id === a.id || (a.group && (x.group === a.group || x.pair === a.group)) || (a.pair && x.group === a.pair));
    parts.forEach(({ x, p }) => { p.annotations = p.annotations.filter(y => y !== x); });
    commit(); showToast(a.pair ? 'Link and its link back removed' : 'Link removed');
  }
  // Jump straight to a page link's target (a smooth scroll through a long PDF took seconds and, as pages
  // passed on the way were drawn and grew from placeholder height, stopped pages short of the target).
  // After the jump, keep the target pinned for a moment while pages above it finish drawing; any
  // scroll / tap / key from you stops that at once.
  let jumpCancel = null;
  function goToDest(p, y) {
    const d = doc(); p = Math.max(0, Math.min(d.pages.length - 1, p));
    state.currentPage = p;
    const wrap = $(`pdf-page-wrap-${p}`), vp = $('pdf-viewport');
    try { renderReaderHeader(); } catch (e) {}
    if (!wrap || !vp) return;
    if (jumpCancel) jumpCancel();
    let done = false;
    const stop = () => { done = true; ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(t => vp.removeEventListener(t, stop, true)); jumpCancel = null; };
    jumpCancel = stop;
    const place = () => {
      const card = wrap.querySelector('.pdf-page-card') || wrap;
      const cr = card.getBoundingClientRect(), vr = vp.getBoundingClientRect();
      const delta = cr.top - vr.top + cr.height * (y || 0) / 100 - 70;
      if (Math.abs(delta) > 2) vp.scrollTop += delta;
      return Math.abs(delta) <= 2;
    };
    place();
    setTimeout(() => { if (!done) ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(t => vp.addEventListener(t, stop, { capture: true, passive: true })); }, 0);
    const t0 = performance.now(); let calm = 0;
    const tick = () => {
      if (done) return;
      const ok = place(), now = performance.now();
      calm = ok ? (calm || now) : 0;
      if (now - t0 > 2500 || (calm && now - calm > 450)) { stop(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  function flashGroup(g) {
    if (!g) return;
    setTimeout(() => {
      document.querySelectorAll(`.pl-link[data-group="${CSS.escape(g)}"]`).forEach(n => { n.classList.remove('pl-flash'); void n.offsetWidth; n.classList.add('pl-flash'); setTimeout(() => n.classList.remove('pl-flash'), 1800); });
    }, 200);
  }
  function openLink(a) {
    const url = typeof a === 'string' ? a : a.url;
    if (url.startsWith('page:')) {
      const dst = (typeof a !== 'string' && a.dest) || { p: (+url.slice(5)) - 1, y: 0 };
      goToDest(dst.p, dst.y);
      if (typeof a !== 'string') flashGroup(a.pair);
      return;
    }
    if (!/^(https?|mailto|tel):/i.test(url)) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  const linkLabel = (a) => {
    const u = typeof a === 'string' ? a : a.url;
    if (!u.startsWith('page:')) return u.replace(/^mailto:/, '');
    return (typeof a !== 'string' && a.back ? 'Back to page ' : 'Page ') + u.slice(5);
  };

  // ------------------------------------------------------------------ menu
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function showMenu(x, y, items, quote, opts) {
    closeMenu();
    const touch = !!(opts && opts.touch);
    menu = document.createElement('div'); menu.id = 'pl-ctx'; menu.setAttribute('role', 'menu');
    if (touch) menu.className = 'touch';
    let html = quote ? `<div class="cx-q">“${esc(quote.replace(/\s+/g, ' ').slice(0, 80))}”</div>` : '';
    items.forEach((it, k) => {
      if (it === '-') { html += '<hr>'; return; }
      if (it.swatches) { html += `<div class="cx-sw">${HL.map(([n, c], j) => `<button data-sw="${j}" title="Highlight ${n}" style="background:${c.replace(/[\d.]+\)$/, '1)')}"></button>`).join('')}</div>`; return; }
      html += `<button class="cx ${it.danger ? 'danger' : ''} ${it.lead ? 'lead' : ''}" role="menuitem" data-k="${k}">${ic(it.icon)}<span>${esc(it.label)}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}</button>`;
    });
    menu.innerHTML = html;
    document.body.appendChild(menu);
    menu.addEventListener('mousedown', e => e.preventDefault());   // keep the text selected while clicking
    const act = (target) => {
      const sw = target.closest('[data-sw]');
      if (sw) { const it = items.find(i => i.swatches); closeMenu(); it.swatches(HL[+sw.dataset.sw][1]); return; }
      const b = target.closest('[data-k]'); if (!b) return;
      const it = items[+b.dataset.k]; closeMenu(); it.run();
    };
    menu.addEventListener('click', e => act(e.target));
    if (touch) {
      // A finger on the menu must not reach the page underneath: no moving the selection, no phone
      // "search" popup, no long-press. Act when the finger lifts on the same chip it went down on.
      let down = null;
      menu.addEventListener('touchstart', e => { e.preventDefault(); down = e.target.closest('[data-k],[data-sw]'); if (down) down.classList.add('pressed'); }, { passive: false });
      menu.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
      menu.addEventListener('touchend', e => {
        e.preventDefault();
        const t = e.changedTouches[0], el = t && document.elementFromPoint(t.clientX, t.clientY);
        const hit = el && el.closest('[data-k],[data-sw]');
        if (down) down.classList.remove('pressed');
        if (down && hit === down) act(hit);
        down = null;
      }, { passive: false });
      menu.addEventListener('touchcancel', () => { if (down) down.classList.remove('pressed'); down = null; });
    }
    const r = menu.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    const a = opts && opts.anchor;
    if (touch && a) {
      // Clear of the selection: below it past the handles (~48px) when the words are in the top half,
      // otherwise above it past the phone's copy bar (~64px). Centred on the words, kept on screen.
      const HANDLES = 48, COPYBAR = 64;
      let top = (a.top + a.bottom) / 2 < vh / 2 ? a.bottom + HANDLES : a.top - COPYBAR - r.height;
      if (top + r.height > vh - 6) top = a.top - COPYBAR - r.height;
      if (top < 6) top = Math.min(vh - r.height - 6, a.bottom + HANDLES);
      menu.style.top = Math.max(6, top) + 'px';
      menu.style.left = Math.max(8, Math.min((a.left + a.right) / 2 - r.width / 2, vw - r.width - 8)) + 'px';
    } else {
      menu.style.left = Math.max(6, Math.min(x, vw - r.width - 6)) + 'px';
      menu.style.top = Math.max(6, (y + r.height > vh - 6) ? y - r.height : y) + 'px';
    }
    const first = menu.querySelector('button.cx'); if (first && !touch) first.focus({ preventScroll: true });
  }

  function selectionItems(info, touch) {
    // After an action the selection (and, on phones, its handles and search popup) goes away.
    const then = (f) => () => { f(); clearSel(); };
    const redact = window.sdpdfFindRedact && info.text.trim() ? [{ icon: 'rd', label: 'Redact everywhere…', lead: touch, run: then(() => window.sdpdfFindRedact.open(info.text)) }] : [];
    return [
      ...(touch ? redact : []),
      { icon: 'copy', label: 'Copy', kbd: mac ? '⌘C' : 'Ctrl+C', run: () => { copyText(info.text); setTimeout(clearSel, 400); } },
      '-',
      { icon: 'hl', label: 'Highlight', run: () => addMarks(info, 'highlight', state.highlightColor || HL[0][1]) },
      { swatches: (c) => { state.highlightColor = c; try { localStorage.setItem('sdpdf.hlColor', c); } catch (e) {} addMarks(info, 'highlight', c); } },
      { icon: 'ul', label: 'Underline', run: () => addMarks(info, 'underline', LINE_COLOR.underline) },
      { icon: 'st', label: 'Strikethrough', run: () => addMarks(info, 'strike', LINE_COLOR.strike) },
      '-',
      // every place this text appears, on every page, marked for redaction to check (Find & Redact All)
      ...(touch ? [] : redact),
      { icon: 'cm', label: touch ? 'Comment' : 'Add comment…', run: then(() => commentOnSelection(info)) },
      { icon: 'ln', label: touch ? 'Link' : 'Add link…', run: then(() => linkOnSelection(info)) },
      '-',
      { icon: 'web', label: touch ? 'Search web' : `Search the web`, run: () => window.open('https://www.google.com/search?q=' + encodeURIComponent(info.text.replace(/\s+/g, ' ').slice(0, 300)), '_blank', 'noopener') }
    ];
  }
  function pageItems(pg, px, py) {
    return [
      { icon: 'cm', label: 'Add comment here…', run: () => openPanel({ pIdx: pg.pIdx, x: px, y: py, quote: '', groups: null }) },
      { icon: 'all', label: 'Select all text on this page', run: () => {
        const src = pg.card.querySelector('.pl-tl') || pg.card.querySelector(':scope > .relative');
        if (!src) return;
        const r = document.createRange(); r.selectNodeContents(src);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      } }
    ];
  }
  function linkItems(a) {
    const isPage = a.url.startsWith('page:');
    const items = [{ icon: 'open', label: isPage ? 'Go to ' + linkLabel(a).toLowerCase() : 'Open ' + linkLabel(a).slice(0, 34), run: () => openLink(a) }];
    if (!isPage) {
      items.push({ icon: 'copy', label: 'Copy link', run: () => copyText(a.url) });
      items.push({ icon: 'edit', label: 'Edit link…', run: () => openLinkPanel({ edit: a }) });
    }
    items.push({ icon: 'del', label: a.pair ? 'Remove link (and its link back)' : 'Remove link', danger: true, run: () => removeLink(a) });
    return items;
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
      showMenu(rs.left, rs.bottom, selectionItems(info, true), info.text, { touch: true, anchor: rs });
    }, 650);
  });
  // Comment tool (speech bubble on the tools bar): tap the page -> side panel instead of the popup
  document.addEventListener('pointerdown', (e) => {
    if (state.cursorTool !== 'comment' || e.button > 0) return;
    const layer = e.target.closest && e.target.closest('#pdf-pages-container .annotation-layer'); if (!layer) return;
    if (e.target.closest('.sticky-pin,.pl-link')) return;
    const pg = pageOf(layer); if (!pg) return;
    e.stopPropagation(); e.preventDefault();
    const L = layer.getBoundingClientRect();
    openPanel({ pIdx: pg.pIdx, x: (e.clientX - L.left) / L.width * 100, y: (e.clientY - L.top) / L.height * 100, quote: '', groups: null });
  }, true);
  // Clicking a link you added (Pointer tool)
  document.addEventListener('click', (e) => {
    const a = findLink(e.target); if (!a) return;
    if (state.cursorTool && state.cursorTool !== 'select') return;
    e.preventDefault(); e.stopPropagation(); openLink(a);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (menu) { closeMenu(); e.preventDefault(); } else if (!(e.target.closest && e.target.closest('input,textarea,select'))) { if (pend || lnk) e.preventDefault(); if (pend) closePanel(); if (lnk) closeLinkPanel(); } } });
  window.addEventListener('wheel', closeMenu, { passive: true });   // real scrolling, not layout shifts
  window.addEventListener('touchmove', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, { passive: true });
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
        n.className = 'pl-link' + (a.chip ? ' pl-chip' : '') + (a.back ? ' pl-back' : '');
        n.dataset.id = a.id; if (a.group) n.dataset.group = a.group;
        n.title = linkLabel(a) + (a.from ? ` — “${a.from}”` : '');
        n.style.left = a.x + '%'; n.style.top = a.y + '%';
        if (a.chip) n.textContent = '↩ Back to p.' + a.url.slice(5);
        else { n.style.width = a.w + '%'; n.style.height = a.h + '%'; }
        if (!a.url.startsWith('page:')) { n.href = a.url; n.target = '_blank'; n.rel = 'noopener noreferrer'; }
        layer.appendChild(n);
      });
    });
  }
  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); try { paintLinks(); if (pend && !pend.posted) paintPending(); paintLinkPending(); } catch (e) {} closeMenu(); return r; };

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
    const font = d.pages.some(p => (p.annotations || []).some(a => isLink(a) && a.chip)) ? await lib.embedFont(PDFLib.StandardFonts.Helvetica) : null;
    d.pages.forEach((p, i) => {
      const pg = pages[i]; if (!pg) return;
      const { width: pw, height: ph } = pg.getSize();
      const refs = [];
      (p.annotations || []).filter(isLink).forEach(a => {
        let rect = [a.x / 100 * pw, ph - (a.y + a.h) / 100 * ph, (a.x + a.w) / 100 * pw, ph - a.y / 100 * ph];
        if (a.chip && font) {
          const label = '< Back to p.' + a.url.slice(5), size = Math.max(6, a.h / 100 * ph * 0.5);
          const w = font.widthOfTextAtSize(label, size) + size * 1.2, h = size * 1.7;
          const x = Math.min(pw - w - 6, a.x / 100 * pw), top = ph - a.y / 100 * ph;
          pg.drawRectangle({ x, y: top - h, width: w, height: h, color: PDFLib.rgb(0.94, 0.96, 1), borderColor: PDFLib.rgb(0.15, 0.39, 0.92), borderWidth: 0.6 });
          pg.drawText(label, { x: x + size * 0.6, y: top - h + size * 0.5, size, font, color: PDFLib.rgb(0.11, 0.31, 0.85) });
          rect = [x, top - h, x + w, top];
        }
        let action;
        if (a.url.startsWith('page:')) {
          const ti = Math.max(0, Math.min(pages.length - 1, a.dest ? a.dest.p : (+a.url.slice(5)) - 1)), t = pages[ti];
          const tph = t.getSize().height, topY = Math.min(tph, tph - ((a.dest && a.dest.y) || 0) / 100 * tph + 12);
          action = ctx.obj({ S: N.of('GoTo'), D: ctx.obj([t.ref, N.of('XYZ'), PDFLib.PDFNull, PDFLib.PDFNumber.of(topY), PDFLib.PDFNull]) });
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
  // close the panel when switching documents
  try { const prevHdr = renderReaderHeader; let lastDoc = null; renderReaderHeader = function () { const r = prevHdr.apply(this, arguments); try { const id = state.activeDocId; if (lastDoc && id !== lastDoc) { closePanel(); closeLinkPanel(); } lastDoc = id; } catch (e) {} return r; }; } catch (e) {}
  window.sdpdfSelMenu = { close: closeMenu, comment: openPanel, closeComment: closePanel, link: openLinkPanel, closeLink: closeLinkPanel };
})();
