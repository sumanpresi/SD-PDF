/* SD-PDF — Find & Redact All.
   Type what must go (e.g. "4315 XXXX XXXX 1000"), or tick kinds of personal details, and SD-PDF finds every
   place it appears on every page, marks each one in red to check, then burns them all in with one tap.
   - spaces are flexible: "4315 XXXX XXXX 1000" also finds "4315XXXXXXXX1000" and a number split over two
     pieces of text
   - ready-made finds: card numbers (masked too), Aadhaar, PAN, phone numbers, e-mail addresses, IFSC codes
   - scanned pages are searched through their recognized text (Recognize Text); pages without any text are
     counted, with a button to recognize them
   - the same matches can be highlighted instead
   - select text on a page → "Redact everywhere" opens this with that text
   Burning uses the app's own Apply & Burn: redacted pages become pictures, so the text under the boxes is gone.
   The matching (no page needed) is exported for the unit tests: node tests/findredact.test.cjs */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------------------------
  // Matching (pure)
  // ---------------------------------------------------------------------------------------------
  const MASK = '[\\dXx*•]';
  const PRESETS = [
    { id: 'card', label: 'Card numbers (also masked, e.g. 4315 XXXX XXXX 1000)', re: new RegExp(`(?<!${MASK}[ -]?)\\d{4}[ -]?(?:${MASK}{4}[ -]?){2}\\d{4}(?![ -]?${MASK})`, 'g') },
    { id: 'aadhaar', label: 'Aadhaar numbers (12 digits, also masked)', re: /(?<![\dXx*•][ -]?)(?:\d{4}|[Xx*•]{4})[ -]?(?:\d{4}|[Xx*•]{4})[ -]?\d{4}(?![ -]?[\dXx*•])/g },
    { id: 'pan', label: 'PAN (ABCDE1234F)', re: /(?<![A-Za-z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Za-z0-9])/g },
    { id: 'phone', label: 'Phone numbers (Indian mobile)', re: /(?<![\d+])(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g },
    { id: 'email', label: 'E-mail addresses', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
    { id: 'ifsc', label: 'IFSC codes', re: /(?<![A-Za-z0-9])[A-Z]{4}0[A-Z0-9]{6}(?![A-Za-z0-9])/g },
  ];

  /** What you typed as a search: spaces flexible (none, several, a line break), any letter case unless asked */
  function queryRegex(q, opts = {}) {
    const words = String(q || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let src = words.map(esc).join('\\s*');
    if (opts.wholeWord) src = `(?<![\\p{L}\\p{N}])${src}(?![\\p{L}\\p{N}])`;
    return new RegExp(src, 'gu' + (opts.matchCase ? '' : 'i'));
  }

  /** Every match of these searches in the text: [{ s, e, kinds }], overlaps joined into one */
  function findMatches(text, finds) {
    const raw = [];
    for (const f of finds) {
      if (!f || !f.re) continue;
      const re = new RegExp(f.re.source, f.re.flags.includes('g') ? f.re.flags : f.re.flags + 'g');
      let m;
      while ((m = re.exec(text))) {
        if (!m[0].length) { re.lastIndex++; continue; }
        raw.push({ s: m.index, e: m.index + m[0].length, kinds: [f.label] });
      }
    }
    raw.sort((a, b) => a.s - b.s || b.e - a.e);
    const out = [];
    for (const r of raw) {
      const last = out[out.length - 1];
      if (last && r.s < last.e) {
        last.e = Math.max(last.e, r.e);
        for (const k of r.kinds) if (!last.kinds.includes(k)) last.kinds.push(k);
      } else out.push({ s: r.s, e: r.e, kinds: r.kinds.slice() });
    }
    return out;
  }

  /** A page's text pieces (pdf.js items, or recognized words) as one string, each character knowing its piece.
   *  pieces: [{ str, top, size, x, w, eol? }] in reading order. Same line = tops within half a letter. */
  function joinPieces(pieces) {
    let text = '';
    const at = [];   // per character: [pieceIndex, offsetInPiece] or null (an added space / line break)
    pieces.forEach((p, i) => {
      for (let k = 0; k < p.str.length; k++) { text += p.str[k]; at.push([i, k]); }
      const next = pieces[i + 1];
      if (!next) return;
      const newLine = p.eol || Math.abs(next.top - p.top) > Math.max(p.size, next.size) * 0.5;
      if (newLine) { text += '\n'; at.push(null); }
      else if (!/\s$/.test(p.str) && !/^\s/.test(next.str) && next.x - (p.x + p.w) > p.size * 0.15) { text += ' '; at.push(null); }
    });
    return { text, at };
  }

  /** For a match: per piece it touches, the characters [from, to) in that piece */
  function piecesOf(match, at) {
    const spans = new Map();
    for (let c = match.s; c < match.e; c++) {
      const a = at[c]; if (!a) continue;
      const sp = spans.get(a[0]);
      if (!sp) spans.set(a[0], { piece: a[0], from: a[1], to: a[1] + 1 });
      else sp.to = Math.max(sp.to, a[1] + 1);
    }
    return Array.from(spans.values());
  }

  /** A short bit of text around a match, the match marked: { before, hit, after } */
  function snippet(text, m, room = 28) {
    const flat = (s) => s.replace(/\s+/g, ' ');
    return {
      before: (m.s > room ? '…' : '') + flat(text.slice(Math.max(0, m.s - room), m.s)),
      hit: flat(text.slice(m.s, m.e)),
      after: flat(text.slice(m.e, m.e + room)) + (m.e + room < text.length ? '…' : ''),
    };
  }

  const api = { PRESETS, queryRegex, findMatches, joinPieces, piecesOf, snippet };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  // (the app's own names — state, pdfJsRegistry, renderPages… — are globals of its main script)
  if (typeof document === 'undefined' || typeof state === 'undefined') { root.sdpdfFindRedactLogic = api; return; }

  // ---------------------------------------------------------------------------------------------
  // In the app
  // ---------------------------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const meas = document.createElement('canvas').getContext('2d');
  const TAG = 'find';   // marks made here (so a new search replaces them; boxes you drew yourself stay)

  /** A page's text pieces with where they sit (page px at scale 1), or null when the page has no text */
  async function pagePieces(page) {
    const ocr = page.ocrLayer && page.ocrLayer.lines && page.ocrLayer.lines.length ? page.ocrLayer : null;
    if (ocr) {
      // recognized words: positions are fractions of the page
      const W = 1000, H = 1000 * (ocr.ar || 1.414);
      const pieces = [];
      ocr.lines.forEach((ln) => ln.words.forEach((wd, k) => pieces.push({ str: wd.t, x: wd.u * W, w: wd.w * W, top: wd.v * H, size: Math.max(wd.h * H, 1), h: wd.h * H, eol: k === ln.words.length - 1, ocr: true })));
      return pieces.length ? { w: W, h: H, pieces } : null;
    }
    const proxy = page.sourcePdfDocId && typeof pdfJsRegistry !== 'undefined' ? pdfJsRegistry[page.sourcePdfDocId] : null;
    if (!proxy) return null;
    const pg = await proxy.getPage(page.sourcePageNumber);
    const vp = pg.getViewport({ scale: 1 });
    const tc = await pg.getTextContent();
    const pieces = [];
    for (const it of tc.items) {
      if (!it.str) { if (it.hasEOL && pieces.length) pieces[pieces.length - 1].eol = true; continue; }
      const t = pdfjsLib.Util.transform(vp.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (size < 1) continue;
      const style = tc.styles[it.fontName] || {};
      const ascent = style.ascent || 0.9, descent = Math.abs(style.descent || -0.25);
      const w = (style.vertical ? it.height : it.width) * vp.scale;
      meas.font = `100px ${style.fontFamily || 'sans-serif'}`;
      const nat = meas.measureText(it.str).width / 100 * size;
      pieces.push({ str: it.str, x: t[4], baseline: t[5], top: t[5] - size * ascent, size, ascent, descent, w, angle: Math.atan2(t[1], t[0]), family: style.fontFamily || 'sans-serif', sx: nat > 0 && w > 0 ? w / nat : 1, eol: !!it.hasEOL });
    }
    return pieces.length ? { w: vp.width, h: vp.height, pieces } : null;
  }

  /** Boxes (page px) covering characters [from, to) of a piece, a little wider than the letters */
  function boxOf(p, from, to) {
    if (p.ocr) {
      // recognized words: the whole word (a few letters of a word can't be placed exactly)
      const pad = p.h * 0.18;
      return { x: p.x - pad, y: p.top - pad, w: p.w + pad * 2, h: p.h + pad * 2 };
    }
    const width = (s) => { meas.font = `100px ${p.family}`; return meas.measureText(s).width / 100 * p.size * p.sx; };
    const x0 = from > 0 ? width(p.str.slice(0, from)) : 0;
    const x1 = to < p.str.length ? width(p.str.slice(0, to)) : p.w;
    const padX = p.size * 0.12, padY = p.size * 0.08;
    if (Math.abs(p.angle) > 0.01) {
      // turned text: the box around the turned letters
      const c = Math.cos(p.angle), s = Math.sin(p.angle);
      const pts = [[x0, -p.size * p.ascent], [x1, -p.size * p.ascent], [x0, p.size * p.descent], [x1, p.size * p.descent]].map(([dx, dy]) => [p.x + dx * c - dy * s, p.baseline + dx * s + dy * c]);
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      return { x: Math.min(...xs) - padX, y: Math.min(...ys) - padY, w: Math.max(...xs) - Math.min(...xs) + padX * 2, h: Math.max(...ys) - Math.min(...ys) + padY * 2 };
    }
    return { x: p.x + x0 - padX, y: p.top - padY, w: x1 - x0 + padX * 2, h: p.size * (p.ascent + p.descent) + padY * 2 };
  }

  let last = null;   // the latest search: { docId, hits: [{ pIdx, m, snip, kinds, annIds, on }], noText: [pIdx] }

  async function search(doc, q, opts, presetIds) {
    const finds = [];
    const qr = queryRegex(q, opts);
    if (qr) finds.push({ re: qr, label: `“${q.trim()}”` });
    for (const p of PRESETS) if (presetIds.includes(p.id)) finds.push(p);
    clearMarks(doc);
    const hits = [], noText = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const page = doc.pages[i];
      let data = null;
      try { data = await pagePieces(page); } catch (e) { data = null; }
      if (!data) { noText.push(i); continue; }
      const { text, at } = joinPieces(data.pieces);
      for (const m of findMatches(text, finds)) {
        const annIds = [];
        for (const sp of piecesOf(m, at)) {
          const b = boxOf(data.pieces[sp.piece], sp.from, sp.to);
          const a = { id: uid('fr'), type: 'redact', x: Math.max(0, b.x / data.w * 100), y: Math.max(0, b.y / data.h * 100), w: Math.min(100, b.w / data.w * 100), h: Math.min(100, b.h / data.h * 100), applied: false, auto: TAG };
          page.annotations.push(a);
          annIds.push(a.id);
        }
        if (annIds.length) hits.push({ pIdx: i, snip: snippet(text, m), kinds: m.kinds, annIds, on: true });
      }
    }
    last = { docId: doc.id, hits, noText };
    schedulePersist(); renderPages();
    return last;
  }

  /** Take away the marks a search made and that aren't burned in yet */
  function clearMarks(doc) {
    let n = 0;
    doc.pages.forEach((p) => { const before = p.annotations.length; p.annotations = p.annotations.filter((a) => !(a.auto === TAG && !a.applied)); n += before - p.annotations.length; });
    return n;
  }

  function panel(body, doc, prefill) {
    if (!doc) { body.innerHTML = '<p class="text-xs text-slate-500">Open a PDF first.</p>'; return; }
    const presetChecks = PRESETS.map((p) => `<label class="flex items-center gap-2 text-xs text-slate-700 min-h-[34px]"><input type="checkbox" class="w-4 h-4 fr-preset" value="${p.id}"/> ${esc(p.label)}</label>`).join('');
    body.innerHTML = `
      <div class="space-y-2" id="fr-wrap">
        <label for="fr-q" class="block text-xs font-bold text-slate-800">Find &amp; redact on every page</label>
        <input id="fr-q" type="search" autocomplete="off" placeholder="e.g. 4315 XXXX XXXX 1000" class="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm outline-none focus:border-rose-500" />
        <div class="flex flex-wrap gap-x-4">
          <label class="flex items-center gap-2 text-xs text-slate-700 min-h-[34px]"><input id="fr-case" type="checkbox" class="w-4 h-4"/> Match capital letters</label>
          <label class="flex items-center gap-2 text-xs text-slate-700 min-h-[34px]"><input id="fr-word" type="checkbox" class="w-4 h-4"/> Whole words</label>
        </div>
        <details class="rounded-xl border border-slate-200 bg-white px-3 py-1.5" id="fr-more">
          <summary class="cursor-pointer py-1 text-xs font-semibold text-slate-700">Also find personal details</summary>
          <div class="pb-1">${presetChecks}</div>
        </details>
        <button id="fr-go" class="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"><i data-lucide="search" class="w-4 h-4"></i> Find on every page</button>
        <div id="fr-out" class="space-y-2"></div>
      </div>`;
    if (window.lucide) try { window.lucide.createIcons(); } catch (e) {}
    const q = $('fr-q');
    if (prefill) q.value = prefill;
    const run = async () => {
      const presets = Array.from(body.querySelectorAll('.fr-preset:checked')).map((x) => x.value);
      const out = $('fr-out');
      if (!q.value.trim() && !presets.length) { out.innerHTML = note('Type what to redact, or tick a kind of personal detail.', 'amber'); q.focus(); return; }
      out.innerHTML = note('Searching every page…');
      const res = await search(getActiveDoc(), q.value, { matchCase: $('fr-case').checked, wholeWord: $('fr-word').checked }, presets);
      draw(out);
      return res;
    };
    $('fr-go').addEventListener('click', run);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    if (prefill) run(); else setTimeout(() => q.focus(), 50);
    if (last && last.docId === doc.id && !prefill) draw($('fr-out'));
  }

  const note = (html, tone = 'slate') => `<div class="p-3 rounded-xl bg-${tone}-50 border border-${tone}-200 text-xs text-${tone}-900 leading-relaxed">${html}</div>`;

  function draw(out) {
    const doc = getActiveDoc();
    if (!last || last.docId !== doc.id) { out.innerHTML = ''; return; }
    const on = last.hits.filter((h) => h.on);
    const pages = new Set(on.map((h) => h.pIdx));
    let html = '';
    if (!last.hits.length) html += note('Nothing found on the pages that have text.', 'amber');
    else html += note(`<strong>${last.hits.length} match${last.hits.length === 1 ? '' : 'es'}</strong> on ${new Set(last.hits.map((h) => h.pIdx)).size} page(s), marked in red on the pages. Untick any you want to keep.`, 'rose');
    if (last.noText.length) {
      html += note(`${last.noText.length} page(s) have no text to search (scanned pictures${last.noText.length <= 6 ? `: page ${last.noText.map((i) => i + 1).join(', ')}` : ''}). Recognize their text first, then search again.
        <button id="fr-ocr" class="mt-2 block px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold">Recognize text</button>`, 'amber');
    }
    if (last.hits.length) {
      html += `<div class="max-h-[42vh] overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">`;
      last.hits.forEach((h, i) => {
        html += `<label class="flex items-start gap-2 px-2.5 py-2 text-xs cursor-pointer hover:bg-slate-50">
          <input type="checkbox" data-hit="${i}" ${h.on ? 'checked' : ''} class="mt-0.5 w-4 h-4 flex-shrink-0" aria-label="Redact match ${i + 1} on page ${h.pIdx + 1}"/>
          <span class="min-w-0 flex-1"><button type="button" data-goto="${h.pIdx}" class="font-bold text-slate-800 hover:text-rose-700">Page ${h.pIdx + 1}</button>
          <span class="block text-slate-600 break-words">${esc(h.snip.before)}<mark class="bg-rose-100 text-rose-900 rounded px-0.5">${esc(h.snip.hit)}</mark>${esc(h.snip.after)}</span></span></label>`;
      });
      html += `</div>
        <button id="fr-burn" ${on.length ? '' : 'disabled'} class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs disabled:opacity-40">Redact all ${on.length} — burn in</button>
        <div class="grid grid-cols-2 gap-2">
          <button id="fr-hl" ${on.length ? '' : 'disabled'} class="py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 font-semibold text-xs disabled:opacity-40">Highlight instead</button>
          <button id="fr-clear" class="py-2 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold text-xs">Clear marks</button>
        </div>`;
    }
    out.innerHTML = html;
    out.querySelectorAll('[data-hit]').forEach((cb) => cb.addEventListener('change', () => {
      const h = last.hits[+cb.dataset.hit];
      const page = doc.pages[h.pIdx];
      if (!cb.checked) { h.saved = page.annotations.filter((a) => h.annIds.includes(a.id)); page.annotations = page.annotations.filter((a) => !h.annIds.includes(a.id)); }
      else if (h.saved) { page.annotations.push(...h.saved); h.saved = null; }
      h.on = cb.checked;
      schedulePersist(); renderPages(); draw(out);
    }));
    out.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); jumpToPage(+b.dataset.goto); }));
    const ocrBtn = $('fr-ocr'); if (ocrBtn) ocrBtn.addEventListener('click', () => { if (window.sdpdfOpenTool) window.sdpdfOpenTool('ocr'); });
    const clear = $('fr-clear'); if (clear) clear.addEventListener('click', () => { clearMarks(doc); last = null; schedulePersist(); renderPages(); draw(out); showToast('Marks cleared'); });
    const hl = $('fr-hl');
    if (hl) hl.addEventListener('click', () => {
      let n = 0;
      for (const h of last.hits) {
        if (!h.on) continue;
        for (const a of doc.pages[h.pIdx].annotations) if (h.annIds.includes(a.id)) { a.type = 'highlight'; a.color = state.highlightColor || 'rgba(253, 224, 71, 0.45)'; delete a.auto; n++; }
      }
      last = null; schedulePersist(); renderPages(); draw(out);
      showToast(`Highlighted ${n} place(s)`, 'success');
    });
    const burn = $('fr-burn');
    // (Apply & Burn asks to confirm, keeps a backup of the original and offers Undo — the app's own safety step)
    if (burn) burn.addEventListener('click', async () => { await applyAndBurnRedactions(); if (!doc.pages.some((p) => p.annotations.some((a) => a.auto === TAG && !a.applied))) last = null; draw(out); });
  }

  // The Redact panel gets "Find & redact on every page" at its top; it's also its own tool, and a choice when
  // text is selected.
  const prevPanel = renderToolPanel;
  renderToolPanel = function () {
    const r = prevPanel.apply(this, arguments);
    if (state.activePanel === 'redact') {
      const body = $('tool-panel-body');
      if (body && !$('fr-wrap')) {
        const box = document.createElement('div');
        box.className = 'pb-3 mb-3 border-b border-slate-200';
        body.prepend(box);
        panel(box, getActiveDoc());
      }
    }
    return r;
  };

  function open(text) {
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    state.activePanel = 'redact';
    if (state.view !== 'reader' && typeof renderAll === 'function') { state.view = 'reader'; renderAll(); }
    else if (typeof renderToolPanel === 'function') renderToolPanel();
    try { if (typeof renderReaderHeader === 'function') renderReaderHeader(); if (typeof renderBottomNav === 'function') renderBottomNav(); } catch (e) {}
    const pb = $('tool-panel-body'); if (pb) pb.scrollTop = 0;
    const box = $('fr-wrap') && $('fr-wrap').parentElement;
    if (box && text) panel(box, getActiveDoc(), text.replace(/\s+/g, ' ').trim().slice(0, 200));
  }

  function register() {
    if (!window.sdpdfRegisterTool) return setTimeout(register, 200);
    window.sdpdfRegisterTool({ id: 'findredact', name: 'Find & Redact All', desc: 'Black out a word or number on every page', icon: 'scan-search', color: 'text-rose-600 bg-rose-50' }, (body, doc) => panel(body, doc));
  }
  register();
  window.sdpdfFindRedact = { open, search, clearMarks, logic: api };
})(typeof window !== 'undefined' ? window : globalThis);
