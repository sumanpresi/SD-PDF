/* SD-PDF OCR — Acrobat-style "Recognize Text".
   Reads the words on scanned / photographed pages and makes them part of the document:
   - an invisible, selectable text layer over the page (press-and-hold to select & copy)
   - search, Read Aloud, Liquid Mode and Assistant use the words
   - the words are written into the PDF (invisible text, like Acrobat) when you download / save / share
   - view the text, copy it, or save it as a .txt file */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const LANGS = [['eng', 'English'], ['hin', 'Hindi'], ['eng+hin', 'English + Hindi'], ['ben', 'Bengali'], ['eng+ben', 'English + Bengali'], ['tam', 'Tamil'], ['tel', 'Telugu'], ['mar', 'Marathi'], ['guj', 'Gujarati'], ['kan', 'Kannada'], ['mal', 'Malayalam'], ['ori', 'Odia'], ['pan', 'Punjabi'], ['urd', 'Urdu'], ['spa', 'Spanish'], ['fra', 'French'], ['deu', 'German']];

  const css = document.createElement('style');
  css.textContent = `
  .pl-ocr{position:absolute;z-index:14;pointer-events:none}
  .pl-ocr.sel{pointer-events:auto}
  .pl-ocr span{position:absolute;white-space:pre;color:transparent;transform-origin:0 0;line-height:1;font-family:Helvetica,Arial,"Noto Sans Devanagari",sans-serif;cursor:text;-webkit-user-select:text;user-select:text}
  .pl-ocr span::selection{background:rgba(37,99,235,.35);color:transparent}
  .pl-ocr-text{width:100%;height:220px;font-size:12px;line-height:1.45;padding:8px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;resize:vertical}
  `;
  document.head.appendChild(css);

  function loadScript(src) {
    return new Promise((res, rej) => {
      if (document.querySelector(`script[src="${src}"]`)) return res();
      const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
    });
  }
  // OCR engine shipped with the app (was loaded from a CDN); only language data is downloaded.
  const TESS_DIR = '/vendor/tesseract-5.1.1/';
  let worker = null, workerLang = null;
  async function getWorker(lang, onLog) {
    await loadScript(TESS_DIR + 'tesseract.min.js');
    if (worker && workerLang === lang) return worker;
    if (worker) { try { await worker.terminate(); } catch (e) {} }
    worker = await Tesseract.createWorker(lang, 1, { workerPath: TESS_DIR + 'worker.min.js', corePath: TESS_DIR + 'core', workerBlobURL: false, logger: m => onLog && onLog(m) });
    workerLang = lang; return worker;
  }


  // ------------------------------------------------------------------ reading order
  // Tesseract sometimes joins words from two columns into one "line" (slides, tables, letters
  // with a right-hand block). Split a line wherever there is a wide gap, then regroup the
  // pieces into columns so selecting inside one column doesn't grab the other.
  function normalize(ocr) {
    if (!ocr || ocr._norm) return ocr;
    const ar = ocr.ar || 1.4, segs = [];
    ocr.lines.forEach((ln, li) => {
      const lhW = ln.h * ar;                                   // line height as a fraction of page width
      let cur = null;
      ln.words.slice().sort((a, b) => a.u - b.u).forEach(w => {
        const gap = cur ? w.u - (cur.r) : 0;
        if (!cur || gap > Math.max(lhW * 1.6, 0.035)) { cur = { words: [], r: 0, order: segs.length, li }; segs.push(cur); }
        cur.words.push(w); cur.r = Math.max(cur.r, w.u + w.w);
      });
    });
    segs.forEach(sg => {
      const ws = sg.words;
      sg.u = Math.min(...ws.map(x => x.u)); sg.v = Math.min(...ws.map(x => x.v));
      sg.w = Math.max(...ws.map(x => x.u + x.w)) - sg.u; sg.h = Math.max(...ws.map(x => x.v + x.h)) - sg.v;
    });
    const regions = [];
    segs.forEach(sg => {
      let best = null;
      for (const rg of regions) {
        const ov = Math.min(rg.r, sg.u + sg.w) - Math.max(rg.l, sg.u);
        const near = sg.v - rg.b < sg.h * 3.2 && sg.v + sg.h > rg.t - sg.h * 0.5;
        if (ov > Math.min(sg.w, rg.r - rg.l) * 0.3 && near) { if (!best || rg.b > best.b) best = rg; }
      }
      if (!best) { best = { l: sg.u, r: sg.u + sg.w, t: sg.v, b: sg.v + sg.h, segs: [] }; regions.push(best); }
      best.segs.push(sg);
      best.l = Math.min(best.l, sg.u); best.r = Math.max(best.r, sg.u + sg.w); best.t = Math.min(best.t, sg.v); best.b = Math.max(best.b, sg.v + sg.h);
    });
    // Reading order: regions that sit side by side form a band and read left to right;
    // bands read top to bottom; inside a region, top to bottom.
    regions.sort((a, b) => a.t - b.t);
    const bands = [];
    regions.forEach(rg => {
      const band = bands.find(bd => rg.t < bd.b - 0.01 && rg.b > bd.t + 0.01);
      if (band) { band.list.push(rg); band.t = Math.min(band.t, rg.t); band.b = Math.max(band.b, rg.b); }
      else bands.push({ t: rg.t, b: rg.b, list: [rg] });
    });
    const ordered = [];
    bands.sort((a, b) => a.t - b.t).forEach(bd => bd.list.sort((a, b) => a.l - b.l).forEach(rg => ordered.push(rg)));
    const lines = [];
    ordered.forEach(rg => rg.segs.sort((a, b) => a.v - b.v || a.u - b.u).forEach(sg => lines.push({ u: sg.u, v: sg.v, w: sg.w, h: sg.h, words: sg.words })));
    return { lang: ocr.lang, ar: ocr.ar, lines, _norm: 1 };
  }
  function ensureNorm(p) {
    if (p.ocrLayer._norm) return;
    p.ocrLayer = normalize(p.ocrLayer);
    if (p.ocr) p.plainText = p.ocrLayer.lines.map(l => l.words.map(x => x.t).join(' ')).join('\n');
    clearTimeout(ensureNorm.t); ensureNorm.t = setTimeout(() => { try { schedulePersist(); } catch (e) {} }, 500);
  }

  // ------------------------------------------------------------------ recognise
  async function hasRealText(doc, p) {
    if (!p.sourcePdfDocId) return !p.imageDataUrl;              // built-in HTML pages are already text
    const proxy = pdfJsRegistry[p.sourcePdfDocId]; if (!proxy) return false;
    try {
      const tc = await (await proxy.getPage(p.sourcePageNumber)).getTextContent();
      return tc.items.reduce((n, it) => n + (it.str || '').replace(/\s/g, '').length, 0) > 15;
    } catch (e) { return false; }
  }
  async function recognize(doc, idxs, lang, prog, opts = {}) {
    const w = await getWorker(lang, m => { if (m.status && /loading|initializ/i.test(m.status)) prog(m.status.replace(/^./, c => c.toUpperCase()) + '…', (m.progress || 0) * 100); });
    let words = 0, done = 0, skipped = 0;
    for (let k = 0; k < idxs.length; k++) {
      const i = idxs[k], p = doc.pages[i];
      prog(`Reading page ${i + 1} (${k + 1} of ${idxs.length})`, (k / idxs.length) * 100);
      if (!opts.force && await hasRealText(doc, p)) { skipped++; continue; }
      const canvas = await renderPageToOffscreenCanvas(doc, p, i, 2.2);
      const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
      const W = canvas.width, H = canvas.height, lines = [];
      (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(par => (par.lines || []).forEach(ln => {
        const ws = (ln.words || []).filter(x => (x.text || '').trim() && x.confidence > 25).map(x => ({
          t: x.text.trim(), u: x.bbox.x0 / W, v: x.bbox.y0 / H, w: (x.bbox.x1 - x.bbox.x0) / W, h: (x.bbox.y1 - x.bbox.y0) / H
        }));
        if (!ws.length) return;
        const u = Math.min(...ws.map(x => x.u)), v = Math.min(...ws.map(x => x.v));
        const r = Math.max(...ws.map(x => x.u + x.w)), bt = Math.max(...ws.map(x => x.v + x.h));
        lines.push({ u, v, w: r - u, h: bt - v, words: ws });
      })));
      p.ocrLayer = normalize({ lang, ar: H / W, lines });
      const text = p.ocrLayer.lines.map(l => l.words.map(x => x.t).join(' ')).join('\n');
      if (text.trim()) { p.plainText = text; p.textExtracted = true; p.ocr = true; }
      words += lines.reduce((n, l) => n + l.words.length, 0); done++;
    }
    doc.indexingComplete = doc.pages.every(p => p.textExtracted);
    try { schedulePersist(); } catch (e) {}
    try { renderPages(); } catch (e) {}
    prog('Done', 100);
    return { words, done, skipped };
  }

  // ------------------------------------------------------------------ selectable layer in the reader
  function offsetWithin(el, anc) {
    let x = 0, y = 0, n = el;
    while (n && n !== anc) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
    return n === anc ? { x, y } : null;
  }
  const meas = document.createElement('canvas').getContext('2d');
  function placeLayer(card, layer, p) {
    ensureNorm(p);
    const ocr = p.ocrLayer;
    const target = card.querySelector('[data-page-index]') || card.querySelector('img');
    if (!target) return;
    const o = offsetWithin(target, card); if (!o) return;
    const Wpx = target.offsetWidth, Hpx = target.tagName === 'IMG' ? target.offsetHeight : Wpx * ocr.ar;
    if (!Wpx) return;
    layer.style.left = o.x + 'px'; layer.style.top = o.y + 'px'; layer.style.width = Wpx + 'px'; layer.style.height = Hpx + 'px';
    if (layer.dataset.w === String(Math.round(Wpx))) return;
    layer.dataset.w = String(Math.round(Wpx));
    layer.innerHTML = '';
    ocr.lines.forEach((ln, li) => {
      const s = document.createElement('span');
      const text = ln.words.map(x => x.t).join(' ') + (li < ocr.lines.length - 1 ? '\n' : '');
      const fs = Math.max(4, ln.h * Hpx * 0.9);
      s.textContent = text;
      s.style.left = ln.u * Wpx + 'px'; s.style.top = ln.v * Hpx + 'px'; s.style.fontSize = fs + 'px';
      meas.font = `${fs}px Helvetica, Arial, sans-serif`;
      const nat = meas.measureText(text.trim()).width || 1;
      s.style.transform = `scaleX(${(ln.w * Wpx) / nat})`;
      layer.appendChild(s);
    });
  }
  const ro = new ResizeObserver(es => es.forEach(e => { const l = e.target.querySelector(':scope > .pl-ocr'); if (l && l._p) placeLayer(e.target, l, l._p); }));
  function paintLayers() {
    const doc = getActiveDoc(); if (!doc) return;
    const sel = !state.cursorTool || state.cursorTool === 'select';
    doc.pages.forEach((p, i) => {
      const card = document.querySelector(`#pdf-page-wrap-${i} .pdf-page-card`); if (!card) return;
      let layer = card.querySelector(':scope > .pl-ocr');
      if (!p.ocrLayer || !p.ocrLayer.lines || !p.ocrLayer.lines.length) { if (layer) layer.remove(); return; }
      if (!layer) { layer = document.createElement('div'); layer.className = 'pl-ocr'; card.appendChild(layer); ro.observe(card); }
      layer._p = p; layer.classList.toggle('sel', sel);
      placeLayer(card, layer, p);
      // The PDF picture arrives a moment later; place again once it has its real size.
      setTimeout(() => layer.isConnected && placeLayer(card, layer, p), 600);
    });
  }
  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); try { paintLayers(); } catch (e) {} return r; };

  // ------------------------------------------------------------------ write invisible text into the PDF
  let devBytes = null;
  async function burn(doc, bytes) {
    const work = doc.pages.map((p, i) => [p, i]).filter(([p]) => p.ocrLayer && p.ocrLayer.lines && p.ocrLayer.lines.length);
    if (!work.length) return bytes;
    const lib = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = lib.getPages(); if (pages.length !== doc.pages.length) return bytes;
    const helv = await lib.embedFont(PDFLib.StandardFonts.Helvetica);
    let dev = null;
    const devFont = async () => {
      if (dev) return dev;
      await loadScript('/vendor/regenerator-runtime.js'); await loadScript('/vendor/fontkit.umd.min.js');
      lib.registerFontkit(window.fontkit);
      if (!devBytes) devBytes = new Uint8Array(await (await fetch('/fonts/NotoSansDevanagari-Regular.ttf')).arrayBuffer());
      dev = await lib.embedFont(devBytes, { subset: true }); return dev;
    };
    for (const [p, i] of work) {
      ensureNorm(p);
      const page = pages[i];
      const box = page.getCropBox ? page.getCropBox() : { x: 0, y: 0, ...page.getSize() };
      const W = box.width, H = box.height, bx = box.x, by = box.y;
      const rot = ((((page.getRotation().angle || 0) - (p.rotation || 0)) % 360) + 360) % 360;
      const side = rot === 90 || rot === 270;
      const dW = side ? H : W, dH = side ? W : H;
      const map = (u, v) => rot === 90 ? [bx + v * W, by + u * H] : rot === 180 ? [bx + (1 - u) * W, by + v * H] : rot === 270 ? [bx + (1 - v) * W, by + (1 - u) * H] : [bx + u * W, by + (1 - v) * H];
      for (const ln of p.ocrLayer.lines) for (const wd of ln.words) {
        let font = helv;
        try { helv.encodeText(wd.t); } catch (e) { try { font = await devFont(); font.encodeText(wd.t); } catch (e2) { continue; } }
        const hpt = wd.h * dH, wpt = wd.w * dW, w1 = font.widthOfTextAtSize(wd.t, 1) || 1;
        const size = Math.max(1, Math.min(hpt * 1.1, wpt / w1));
        const [x, y] = map(wd.u, wd.v + wd.h * 0.8);
        try { page.drawText(wd.t, { x, y, size, font, opacity: 0, rotate: PDFLib.degrees(rot) }); } catch (e) {}
      }
    }
    return await lib.save();
  }
  const prevBuild = buildRealPdfBytes;
  buildRealPdfBytes = async function (doc) {
    const bytes = await prevBuild.apply(this, arguments);
    if (!doc || !doc.pages || !doc.pages.some(p => p.ocrLayer)) return bytes;
    try { return await burn(doc, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); }
    catch (e) { console.warn('ocr burn', e); return bytes; }
  };

  // ------------------------------------------------------------------ panel
  const allText = (doc) => doc.pages.map((p, i) => p.ocrLayer ? `--- Page ${i + 1} ---\n${p.plainText || ''}` : null).filter(Boolean).join('\n\n');
  const fileBase = (doc) => doc.name.replace(/\.pdf$/i, '');
  function panel(body, doc) {
    const recognized = doc.pages.filter(p => p.ocrLayer && p.ocrLayer.lines && p.ocrLayer.lines.length).length;
    const lang = localStorage.getItem('sdpdf.ocrLang') || 'eng';
    body.innerHTML = `
      <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">
        Reads the words on <b>scanned or photographed pages</b> and adds them to this PDF, like Acrobat. Afterwards you can
        <b>search</b> them, <b>press and hold on the page to select and copy</b>, and they stay in the file when you download, save or share.
        It runs on your phone; the first time it downloads the language (10–20 MB).</div>
      ${recognized ? `<div id="ocr-status" class="p-3 rounded-xl bg-white border border-slate-200 text-xs text-slate-700">✓ <b>${recognized}</b> page${recognized === 1 ? '' : 's'} of this PDF already recognized.</div>` : ''}
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Language of the text</span>
        <select id="ocr-lang" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${LANGS.map(([v, t]) => `<option value="${v}" ${v === lang ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div class="flex items-center justify-between gap-2 text-[11px] text-slate-600"><span id="ocr-offline-l"></span><button id="ocr-offline" class="shrink-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold text-slate-700">Download for offline use</button></div>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Pages</span>
        <select id="ocr-scope" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs"><option value="all">All pages</option><option value="current">Current page (${state.currentPage + 1})</option><option value="range">Page range…</option></select></label>
      <input id="ocr-range" placeholder="e.g. 1-3, 5" class="hidden w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">
      <div id="ocr-prog" class="hidden text-xs text-slate-600"><div class="flex justify-between"><span id="ocr-msg">Starting…</span><span id="ocr-pct"></span></div><div class="h-1.5 bg-slate-200 rounded-full mt-1 overflow-hidden"><div id="ocr-bar" class="h-full bg-emerald-600 transition-all" style="width:0%"></div></div></div>
      <button id="ocr-run" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs disabled:opacity-50">${recognized ? 'Recognize again' : 'Recognize text'}</button>
      <div id="ocr-result"></div>`;
    const scope = $('ocr-scope');
    scope.onchange = () => $('ocr-range').classList.toggle('hidden', scope.value !== 'range');
    const prog = (m, pct) => { $('ocr-prog').classList.remove('hidden'); $('ocr-msg').textContent = m; $('ocr-pct').textContent = pct != null ? Math.round(pct) + '%' : ''; $('ocr-bar').style.width = (pct || 0) + '%'; };
    if (recognized) showTools(doc);
    // Offline: the reading engine and each language are downloaded once and then kept on the phone.
    const ready = () => { try { return JSON.parse(localStorage.getItem('sdpdf.ocrReady') || '[]'); } catch (e) { return []; } };
    const markReady = (l) => { const r = ready(); if (!r.includes(l)) { r.push(l); localStorage.setItem('sdpdf.ocrReady', JSON.stringify(r)); } };
    const showReady = () => { const l = $('ocr-lang').value, ok = ready().includes(l); $('ocr-offline-l').textContent = ok ? '✓ This language works offline' : 'Needs internet the first time'; $('ocr-offline').classList.toggle('hidden', ok); };
    $('ocr-lang').addEventListener('change', showReady); showReady();
    panel._markReady = markReady;
    $('ocr-offline').onclick = async (e) => {
      const b = e.currentTarget, l = $('ocr-lang').value;
      if (!navigator.onLine) { showToast('Connect to the internet once to download this language', 'error'); return; }
      b.disabled = true; b.textContent = 'Downloading…';
      try { await getWorker(l, m => { if (m.status && /loading|initializ/i.test(m.status)) prog(m.status.replace(/^./, c => c.toUpperCase()) + '…', (m.progress || 0) * 100); }); markReady(l); prog('Ready for offline use', 100); showToast('Recognize Text will now work offline for this language', 'success'); }
      catch (err) { showToast('Download failed: ' + (err.message || err), 'error'); }
      finally { b.disabled = false; b.textContent = 'Download for offline use'; showReady(); }
    };
    $('ocr-run').onclick = async () => {
      const lang = $('ocr-lang').value; localStorage.setItem('sdpdf.ocrLang', lang);
      const n = doc.pages.length; let idxs;
      if (scope.value === 'current') idxs = [Math.min(state.currentPage, n - 1)];
      else if (scope.value === 'range') {
        idxs = [];
        $('ocr-range').value.split(',').forEach(part => { const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/); if (!m) return; const a = +m[1], b = m[2] ? +m[2] : a; for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= n && !idxs.includes(i - 1)) idxs.push(i - 1); });
        if (!idxs.length) { showToast('Type page numbers, e.g. 1-3, 5', 'error'); return; }
      } else idxs = doc.pages.map((_, i) => i);
      const btn = $('ocr-run'); btn.disabled = true; btn.textContent = 'Recognizing…';
      try {
        if (!navigator.onLine && !(JSON.parse(localStorage.getItem('sdpdf.ocrReady') || '[]')).includes(lang)) throw new Error('you are offline and this language has not been downloaded yet. Connect once, then it works offline.');
        const r = await recognize(doc, idxs, lang, prog);
        if (panel._markReady) panel._markReady(lang);
        let msg;
        if (!r.done && r.skipped) msg = `These page${r.skipped === 1 ? ' already has' : 's already have'} real text — nothing to recognize. You can already search and copy it.`;
        else msg = `✓ Found <b>${r.words}</b> words on ${r.done} page${r.done === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} page${r.skipped === 1 ? '' : 's'} skipped — already had text)` : ''}.`;
        $('ocr-result').innerHTML = `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">${msg}
          ${r.done ? '<br>Saved inside SD-PDF with this document. Press and hold on the page to select words, or use the buttons below.' : ''}</div>`;
        if (r.done) showToast(`Text recognized on ${r.done} page${r.done === 1 ? '' : 's'}`, 'success');
        if (r.done || doc.pages.some(p => p.ocrLayer)) showTools(doc);
      } catch (e) { showToast('Text recognition failed: ' + (e.message || e), 'error'); $('ocr-prog').classList.add('hidden'); }
      finally { btn.disabled = false; btn.textContent = 'Recognize again'; }
    };
  }
  function showTools(doc) {
    let box = $('ocr-tools');
    if (!box) { box = document.createElement('div'); box.id = 'ocr-tools'; box.className = 'space-y-2'; $('ocr-result').after(box); }
    const b2 = (id, label) => `<button id="${id}" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs">${label}</button>`;
    box.innerHTML = b2('ocr-view', 'Show recognized text') + `<div id="ocr-view-box" class="hidden space-y-2"><textarea id="ocr-ta" class="pl-ocr-text" readonly></textarea>${b2('ocr-copy', 'Copy all text')}</div>` +
      b2('ocr-txt', 'Save text as .txt file') + b2('ocr-pdf', 'Download searchable PDF') +
      `<button id="ocr-clear" class="w-full py-2 text-rose-600 font-semibold text-xs">Remove recognized text</button>`;
    $('ocr-view').onclick = () => { const v = $('ocr-view-box'); v.classList.toggle('hidden'); $('ocr-ta').value = allText(doc); $('ocr-view').textContent = v.classList.contains('hidden') ? 'Show recognized text' : 'Hide recognized text'; };
    $('ocr-copy').onclick = () => navigator.clipboard.writeText(allText(doc)).then(() => showToast('Text copied', 'success'), () => { $('ocr-ta').select(); document.execCommand('copy'); showToast('Text copied', 'success'); });
    $('ocr-txt').onclick = () => triggerDownload(new Blob([allText(doc)], { type: 'text/plain;charset=utf-8' }), fileBase(doc) + '_text.txt');
    $('ocr-pdf').onclick = async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Preparing…';
      try { const bytes = await buildRealPdfBytes(doc); triggerDownload(new Blob([bytes], { type: 'application/pdf' }), fileBase(doc) + '_searchable.pdf'); }
      catch (err) { showToast('Could not make the PDF: ' + err.message, 'error'); }
      finally { b.disabled = false; b.textContent = 'Download searchable PDF'; }
    };
    $('ocr-clear').onclick = () => {
      doc.pages.forEach(p => { if (p.ocrLayer) { delete p.ocrLayer; if (p.ocr) { p.plainText = ''; p.textExtracted = false; delete p.ocr; } } });
      doc.indexingComplete = doc.pages.every(p => p.textExtracted);
      try { schedulePersist(); renderPages(); } catch (e) {}
      showToast('Recognized text removed', 'success');
      try { renderToolPanel(); } catch (e) {}
    };
  }
  window.sdpdfOcrPanel = panel;
  window.sdpdfOcrRecognize = recognize;
  window.sdpdfOcrNormalize = normalize;
})();
