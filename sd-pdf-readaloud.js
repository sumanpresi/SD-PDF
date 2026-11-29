/* SD-PDF Read Aloud — reads the document sentence by sentence and highlights on the page
   what is being read: the current sentence softly, the current word strongly (when the
   phone's voice reports word positions). Keeps the spot on screen, carries on to the next
   page, and has a small player: previous / pause / next sentence, speed, stop.
   Works on normal PDFs (their own text) and on scanned pages after Recognize Text (OCR). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DEV = /[ऀ-ॿ]/;

  const css = document.createElement('style');
  css.textContent = `
  .pl-ra{position:absolute;z-index:13;pointer-events:none}
  .pl-ra i{position:absolute;display:block;border-radius:3px;mix-blend-mode:multiply;transition:all .12s ease}
  .pl-ra i.s{background:rgba(250,204,21,.32)}
  .pl-ra i.w{background:rgba(249,115,22,.45);box-shadow:0 0 0 2px rgba(249,115,22,.25)}
  .pl-ra.whole{inset:0;outline:3px solid rgba(250,204,21,.7);outline-offset:-3px;border-radius:2px}
  #pl-ra-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:18px;z-index:60;display:flex;align-items:center;gap:4px;padding:6px 8px;border-radius:999px;background:#0f172a;color:#fff;box-shadow:0 10px 30px rgba(15,23,42,.35);font-size:12px;font-weight:600;max-width:calc(100vw - 16px)}
  @media (max-width:767px){#pl-ra-bar{bottom:68px}}
  #pl-ra-bar button{width:36px;height:36px;border-radius:999px;display:flex;align-items:center;justify-content:center;color:#fff}
  #pl-ra-bar button:hover{background:rgba(255,255,255,.12)}
  #pl-ra-bar button.main{background:#dc2626;width:42px;height:42px}
  #pl-ra-bar svg{width:18px;height:18px}
  #pl-ra-bar .lbl{padding:0 6px;white-space:nowrap;opacity:.85;min-width:62px;text-align:center}
  #pl-ra-bar .spd{width:auto;padding:0 8px;font-size:12px}
  `;
  document.head.appendChild(css);
  const I = {
    prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>'
  };

  // ------------------------------------------------------------------ text with positions
  const cache = new Map();
  async function pageText(doc, i) {
    const p = doc.pages[i]; if (!p) return null;
    const key = doc.id + ':' + p.id + ':' + (p.ocrLayer ? 'o' + p.ocrLayer.lines.length : 'n');
    if (cache.has(key)) return cache.get(key);
    let out = null;
    if (p.ocrLayer && p.ocrLayer.lines && p.ocrLayer.lines.length) {
      const o = window.sdpdfOcrNormalize ? window.sdpdfOcrNormalize(p.ocrLayer) : p.ocrLayer;
      out = { ar: o.ar, lines: o.lines };
    } else if (p.sourcePdfDocId && window.sdpdfPageModel) {
      try {
        const m = await window.sdpdfPageModel(doc, i);
        if (m) {
          const lines = [];
          m.blocks.forEach(b => b.lines.forEach(l => {
            const text = (l.text || '').trim(); if (!text) return;
            const u0 = l.x / m.w, wl = (l.right - l.x) / m.w, v = l.top / m.h, h = (l.bottom - l.top) / m.h;
            // Spread the words across the line in proportion to their length.
            const parts = text.split(/\s+/), total = text.length; let pos = 0;
            const words = parts.map(t => { const st = text.indexOf(t, pos); pos = st + t.length; return { t, u: u0 + wl * st / total, v, w: wl * t.length / total, h }; });
            lines.push({ u: u0, v, w: wl, h, words });
          }));
          const ar = m.h / m.w;
          const o = window.sdpdfOcrNormalize ? window.sdpdfOcrNormalize({ ar, lines }) : { ar, lines };
          out = { ar, lines: o.lines };
        }
      } catch (e) {}
    }
    if ((!out || !out.lines.length) && (p.plainText || '').trim()) {
      // No positions (built-in pages): read the text and outline the whole page.
      const words = p.plainText.trim().split(/\s+/).map(t => ({ t }));
      out = { ar: 0, lines: [{ words }], noPos: true };
    }
    if (out && !out.lines.length) out = null;
    cache.set(key, out);
    return out;
  }
  // Sentences (max ~220 characters) with the character offset of every word.
  // Bullets and symbols that a voice would read out loud ("registered", "bullet"…) or that OCR invents.
  const BULLET = /^[®©•●▪■□◆◇►▶➢➤✓✔∙·◦⁃‣❖❏☐☑▫▸→\-–—*>o|\\\/~_=+]+$/;
  const LEAD = /^[®©•●▪■□◆◇►▶➢➤✓✔∙·◦⁃‣❖❏☐☑▫▸→]+/;
  const speakable = t => !/^[^\p{L}\p{N}&%₹$@#]+$/u.test(t);
  // Sentences in the order they are written: a new heading, paragraph or bullet point starts a new one;
  // long sentences are split at a comma, never in the middle of a phrase if it can be helped.
  function chunksOf(pt) {
    const chunks = []; let cur = null;
    const flush = () => { if (cur && cur.words.length) chunks.push(cur); cur = null; };
    pt.lines.forEach((ln, li) => {
      const prev = pt.lines[li - 1];
      const firstWord = (ln.words.find(w => w.t) || {}).t || '';
      const bullet = BULLET.test(firstWord) || LEAD.test(firstWord);
      // A line that starts with a small letter carries on the sentence above it.
      const continues = /^[a-z(]/.test(firstWord.replace(LEAD, '')) && !bullet;
      const newBlock = prev && ln.h && prev.h && (ln.v - (prev.v + prev.h) > Math.max(ln.h, prev.h) * 1.1 || prev.h > ln.h * 1.6 || ln.h > prev.h * 1.6 || ln.u > prev.u + prev.w || ln.v + ln.h < prev.v);
      if (cur && (bullet || (newBlock && !continues))) flush();
      ln.words.forEach((w, wi) => {
        if (!w.t) return;
        const said = w.t.replace(LEAD, '');
        if (!said || !speakable(said)) return;                        // bullet / stray symbol: highlight nothing, say nothing
        if (!cur) cur = { text: '', words: [] };
        if (cur.text) cur.text += ' ';
        cur.words.push({ li, wi, start: cur.text.length, end: cur.text.length + said.length });
        cur.text += said;
        const n = cur.text.length;
        if ((/[.?!।॥]["'”’)]*$/.test(said) && n > 25) || (/[,;:]["'”’)]*$/.test(said) && n > 200) || n > 380) flush();
      });
    });
    flush();
    return chunks.filter(c => /[\p{L}\p{N}]/u.test(c.text) && c.text.replace(/[^\p{L}]/gu, '').length >= 2);
  }

  // ------------------------------------------------------------------ highlight on the page
  function offsetWithin(el, anc) { let x = 0, y = 0, n = el; while (n && n !== anc) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; } return n === anc ? { x, y } : null; }
  function clearHL() { document.querySelectorAll('.pl-ra').forEach(n => n.remove()); }
  function drawHL(pageIdx, pt, chunk, wordIdx) {
    clearHL();
    const card = document.querySelector(`#pdf-page-wrap-${pageIdx} .pdf-page-card`); if (!card) return null;
    const layer = document.createElement('div'); layer.className = 'pl-ra';
    if (pt.noPos) { layer.classList.add('whole'); card.appendChild(layer); return card; }
    const target = card.querySelector('[data-page-index]') || card.querySelector('img');
    const o = target && offsetWithin(target, card); if (!o) return card;
    const W = target.offsetWidth, H = target.tagName === 'IMG' ? target.offsetHeight : W * pt.ar;
    Object.assign(layer.style, { left: o.x + 'px', top: o.y + 'px', width: W + 'px', height: H + 'px' });
    // one soft box per line piece of the sentence
    const byLine = new Map();
    chunk.words.forEach(r => { const w = pt.lines[r.li].words[r.wi]; const b = byLine.get(r.li); if (!b) byLine.set(r.li, { l: w.u, r: w.u + w.w, t: w.v, b: w.v + w.h }); else { b.l = Math.min(b.l, w.u); b.r = Math.max(b.r, w.u + w.w); b.t = Math.min(b.t, w.v); b.b = Math.max(b.b, w.v + w.h); } });
    let html = '', first = null;
    byLine.forEach(b => {
      const pad = (b.b - b.t) * H * 0.15;
      html += `<i class="s" style="left:${b.l * W - pad}px;top:${b.t * H - pad}px;width:${(b.r - b.l) * W + pad * 2}px;height:${(b.b - b.t) * H + pad * 2}px"></i>`;
      if (!first) first = b;
    });
    if (wordIdx != null && chunk.words[wordIdx]) {
      const r = chunk.words[wordIdx], w = pt.lines[r.li].words[r.wi], pad = w.h * H * 0.12;
      html += `<i class="w" style="left:${w.u * W - pad}px;top:${w.v * H - pad}px;width:${w.w * W + pad * 2}px;height:${w.h * H + pad * 2}px"></i>`;
    }
    layer.innerHTML = html; card.appendChild(layer);
    return layer.querySelector('i');
  }
  function keepInView(el) {
    if (!el) return;
    const r = el.getBoundingClientRect(), vh = innerHeight;
    const topLimit = 110, bottomLimit = vh - (innerWidth < 768 ? 150 : 110);
    if (r.top < topLimit || r.bottom > bottomLimit) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }


  // ------------------------------------------------------------------ "read from here"
  async function chunkAt(pageIdx, x, y) {
    const doc = getActiveDoc(); const pt = await pageText(doc, pageIdx); if (!pt || pt.noPos) return null;
    const card = document.querySelector(`#pdf-page-wrap-${pageIdx} .pdf-page-card`); if (!card) return null;
    const target = card.querySelector('[data-page-index]') || card.querySelector('img'); if (!target) return null;
    const r = target.getBoundingClientRect(); if (!r.width) return null;
    const H = target.tagName === 'IMG' ? r.height : r.width * pt.ar;
    const fx = (x - r.left) / r.width, fy = (y - r.top) / H;
    const chunks = chunksOf(pt); let best = null, bestD = Infinity;
    chunks.forEach((c, ci) => c.words.forEach(ref => {
      const w = pt.lines[ref.li].words[ref.wi];
      const dx = fx < w.u ? w.u - fx : fx > w.u + w.w ? fx - (w.u + w.w) : 0;
      const dy = fy < w.v ? w.v - fy : fy > w.v + w.h ? fy - (w.v + w.h) : 0;
      const d = dx + dy * 2; if (d < bestD) { bestD = d; best = ci; }
    }));
    return bestD < 0.06 ? { pt, chunks, ci: best } : null;
  }
  let lastSel = 0;
  document.addEventListener('selectionchange', () => { const s = getSelection(); if (s && !s.isCollapsed) lastSel = Date.now(); });
  function pageIndexOfNode(n) {
    const wrap = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('[id^="pdf-page-wrap-"]');
    return wrap ? parseInt(wrap.id.replace('pdf-page-wrap-', ''), 10) : -1;
  }
  // While reading: tap any line to jump there.
  document.addEventListener('click', async (e) => {
    if (!P.on) return;
    const sel = getSelection(); if (sel && !sel.isCollapsed) return;
    if (e.target.closest('#pl-ra-bar,button,a,input,select,textarea')) return;
    const pi = pageIndexOfNode(e.target); if (pi < 0) return;
    const hit = await chunkAt(pi, e.clientX, e.clientY); if (!hit) return;
    P.page = pi; P.pt = hit.pt; P.chunks = hit.chunks; P.ci = hit.ci; P.paused = false; speakCurrent();
  }, true);

  // ------------------------------------------------------------------ player
  try { const r = parseFloat(localStorage.getItem('sdpdf.speechRate')); if (r >= 0.5 && r <= 2) state.speechRate = r; } catch (e) {}
  const saveRate = () => { try { localStorage.setItem('sdpdf.speechRate', String(state.speechRate)); } catch (e) {} };
  const P = { on: false, paused: false, doc: null, page: 0, pt: null, chunks: [], ci: 0, wi: null, token: 0, boundary: false };
  let voices = [];
  const loadVoices = () => { try { voices = speechSynthesis.getVoices() || []; } catch (e) {} };
  if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

  async function loadPage(i) {
    const doc = P.doc;
    for (; i < doc.pages.length; i++) {
      const pt = await pageText(doc, i);
      const chunks = pt ? chunksOf(pt) : [];
      if (chunks.length) { P.page = i; P.pt = pt; P.chunks = chunks; return true; }
    }
    return false;
  }
  function speakCurrent() {
    const tok = ++P.token;
    try { speechSynthesis.cancel(); } catch (e) {}
    const ch = P.chunks[P.ci]; if (!ch) return;
    P.wi = null;
    const el = drawHL(P.page, P.pt, ch, null);
    keepInView(el);
    if (state.currentPage !== P.page) { state.currentPage = P.page; try { renderReaderHeader(); } catch (e) {} }
    updateBar();
    const u = new SpeechSynthesisUtterance(ch.text);
    u.rate = state.speechRate || 1;
    if (DEV.test(ch.text)) { u.lang = 'hi-IN'; const v = voices.find(v => /^hi/i.test(v.lang)); if (v) u.voice = v; }
    u.onboundary = (e) => {
      if (tok !== P.token || (e.name && e.name !== 'word')) return;
      P.boundary = true;
      let k = ch.words.findIndex(w => e.charIndex < w.end + 1);
      if (k < 0) k = ch.words.length - 1;
      if (k !== P.wi) { P.wi = k; drawHL(P.page, P.pt, ch, k); }
    };
    u.onend = () => { if (tok !== P.token || !P.on || P.paused) return; advance(1); };
    u.onerror = (e) => { if (tok !== P.token) return; if (e.error === 'interrupted' || e.error === 'canceled') return; advance(1); };
    speechSynthesis.speak(u);
  }
  async function advance(dir) {
    if (!P.on) return;
    let ci = P.ci + dir;
    if (ci >= P.chunks.length) {
      if (!(await loadPage(P.page + 1))) { finish(); showToast('Finished reading', 'success'); return; }
      ci = 0;
    } else if (ci < 0) {
      let i = P.page - 1, ok = false;
      for (; i >= 0; i--) { const pt = await pageText(P.doc, i); const c = pt ? chunksOf(pt) : []; if (c.length) { P.page = i; P.pt = pt; P.chunks = c; ci = c.length - 1; ok = true; break; } }
      if (!ok) ci = 0;
    }
    P.ci = ci;
    if (!P.paused) speakCurrent(); else { drawHL(P.page, P.pt, P.chunks[P.ci], null); updateBar(); }
  }
  async function start(fromPage) {
    if (!window.speechSynthesis) { showToast('Read Aloud is not supported in this browser.', 'error'); return; }
    P.doc = getActiveDoc(); P.on = true; P.paused = false; P.ci = 0;
    state.isReadingAloud = true; try { updateReadAloudButton(); } catch (e) {}
    // Selected some text first? Start from that sentence.
    let from = null;
    try {
      const sel = getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount && Date.now() - lastSel < 60000) {
        const pi = pageIndexOfNode(sel.anchorNode);
        const rect = sel.getRangeAt(0).getClientRects()[0];
        if (pi >= 0 && rect) from = await chunkAt(pi, rect.left + 2, rect.top + rect.height / 2);
        if (from) { from.page = pi; sel.removeAllRanges(); }
      }
    } catch (e) {}
    if (from) { P.page = from.page; P.pt = from.pt; P.chunks = from.chunks; P.ci = from.ci; }
    else if (!(await loadPage(fromPage))) {
      finish();
      const scanned = P.doc.pages.some(p => p.sourcePdfDocId || p.imageDataUrl);
      showToast(scanned ? 'No readable text here. If these are scanned pages, run Recognize Text (OCR) first.' : 'Nothing to read on this page', 'error');
      return;
    }
    if (innerWidth < 768 && state.activePanel) { state.activePanel = null; try { renderReaderHeader(); renderToolPanel(); } catch (e) {} }
    showBar(); speakCurrent();
    if (!localStorage.getItem('sdpdf.raTip')) { localStorage.setItem('sdpdf.raTip', '1'); setTimeout(() => showToast('Tip: tap any line on the page to read from there'), 1200); }
  }
  function finish() {
    P.on = false; P.paused = false; P.token++;
    try { speechSynthesis.cancel(); } catch (e) {}
    clearHL(); hideBar();
    state.isReadingAloud = false; try { updateReadAloudButton(); } catch (e) {}
    if (state.activePanel === 'read') try { renderToolPanel(); } catch (e) {}
  }
  function togglePause() {
    if (!P.on) return;
    if (P.paused) { P.paused = false; speakCurrent(); }
    else { P.paused = true; P.token++; try { speechSynthesis.cancel(); } catch (e) {} updateBar(); }
  }

  function showBar() {
    if ($('pl-ra-bar')) return;
    const b = document.createElement('div'); b.id = 'pl-ra-bar';
    b.innerHTML = `<button id="ra-prev" title="Previous sentence">${I.prev}</button><button id="ra-play" class="main" title="Pause">${I.pause}</button><button id="ra-next" title="Next sentence">${I.next}</button><span class="lbl" id="ra-lbl"></span><button id="ra-spd" class="spd" title="Speed"></button><button id="ra-stop" title="Stop reading">${I.stop}</button>`;
    document.body.appendChild(b);
    $('ra-prev').onclick = () => advance(-1);
    $('ra-next').onclick = () => advance(1);
    $('ra-play').onclick = togglePause;
    $('ra-stop').onclick = finish;
    $('ra-spd').onclick = () => {
      const steps = [0.8, 1, 1.2, 1.4, 1.6], cur = state.speechRate || 1;
      state.speechRate = steps[(steps.findIndex(s => s >= cur - 0.01) + 1) % steps.length];
      saveRate();
      updateBar(); if (!P.paused) speakCurrent();
    };
    updateBar();
  }
  function hideBar() { const b = $('pl-ra-bar'); if (b) b.remove(); }
  function updateBar() {
    if (!$('ra-play')) return;
    $('ra-play').innerHTML = P.paused ? I.play : I.pause; $('ra-play').title = P.paused ? 'Continue' : 'Pause';
    $('ra-lbl').textContent = `Page ${P.page + 1}`;
    $('ra-spd').textContent = (state.speechRate || 1) + '×';
  }

  // Keep the highlight when pages are redrawn (zoom, tool change…)
  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); if (P.on && P.chunks[P.ci]) setTimeout(() => P.on && drawHL(P.page, P.pt, P.chunks[P.ci], P.wi), 50); return r; };

  // Take over the app's Read Aloud
  toggleReadAloud = function () { if (P.on) { finish(); showToast('Read Aloud stopped'); } else start(state.currentPage || 0); };
  const prevStop = stopSpeech;
  stopSpeech = function () { if (P.on) finish(); else prevStop(); };
  const topBtn = $('btn-read-aloud-top');
  if (topBtn) topBtn.addEventListener('click', e => { e.stopImmediatePropagation(); toggleReadAloud(); }, true);
  // Speed slider in the Read & Listen panel: apply straight away to what is being read.
  let spdT = null;
  document.addEventListener('input', e => {
    if (!e.target || e.target.id !== 'speech-rate-slider') return;
    state.speechRate = parseFloat(e.target.value) || 1;
    updateBar();
    clearTimeout(spdT); spdT = setTimeout(() => { saveRate(); if (P.on && !P.paused) speakCurrent(); }, 250);
  });
  window.sdpdfReadAloud = { start, stop: finish, toggle: togglePause, state: P };
  window.addEventListener('pagehide', () => { try { speechSynthesis.cancel(); } catch (e) {} });
})();
