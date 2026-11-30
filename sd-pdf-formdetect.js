/* SD-PDF Make Form Fillable — finds the blanks on a printed ("flat") form and turns them into real
 * PDF form fields that can be typed into, in SD-PDF or any PDF app.
 * Each page is drawn to a canvas and scanned for: empty boxes (text fields), small empty squares
 * (checkboxes), empty table cells, and blank lines to write on (underlines). Done on the phone.
 * The same idea as Acrobat's field detection, written from scratch with plain pixel analysis. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const SCALE = 2;            // canvas pixels per PDF point
  const PT = SCALE;           // 1 pt in pixels
  const DARK = 165;           // grey level below which a pixel counts as ink
  const MAX_PAGES = 60;

  // ---------- Pixel analysis ----------
  function inkMap(ctx, w, h) {
    const d = ctx.getImageData(0, 0, w, h).data;
    const ink = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < ink.length; i += 4, j++) {
      const a = d[i + 3];
      const g = a < 10 ? 255 : (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
      ink[j] = g < DARK ? 1 : 0;
    }
    // integral image for fast "how much ink in this rectangle" questions
    const sum = new Uint32Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let row = 0;
      for (let x = 1; x <= w; x++) { row += ink[(y - 1) * w + (x - 1)]; sum[y * (w + 1) + x] = sum[(y - 1) * (w + 1) + x] + row; }
    }
    const area = (x0, y0, x1, y1) => {   // ink pixels in [x0,x1) x [y0,y1)
      x0 = Math.max(0, Math.min(w, Math.round(x0))); x1 = Math.max(0, Math.min(w, Math.round(x1)));
      y0 = Math.max(0, Math.min(h, Math.round(y0))); y1 = Math.max(0, Math.min(h, Math.round(y1)));
      if (x1 <= x0 || y1 <= y0) return 0;
      const W = w + 1; return sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
    };
    const ratio = (x0, y0, x1, y1) => { const a = Math.max(1, (Math.round(x1) - Math.round(x0)) * (Math.round(y1) - Math.round(y0))); return area(x0, y0, x1, y1) / a; };
    return { ink, w, h, area, ratio };
  }

  // Runs of ink along rows (horizontal) or columns (vertical), merged across neighbouring rows into segments.
  function segments(m, horizontal, minLen) {
    const { ink, w, h } = m;
    const L = horizontal ? h : w, N = horizontal ? w : h;
    const at = horizontal ? (r, i) => ink[r * w + i] : (r, i) => ink[i * w + r];
    const open = [];   // segments still growing: {a, b, r0, r1}
    const done = [];
    for (let r = 0; r < L; r++) {
      const runs = [];
      let i = 0;
      while (i < N) {
        if (!at(r, i)) { i++; continue; }
        let j = i, gap = 0, last = i;
        while (j < N && gap <= 2) { if (at(r, j)) { last = j; gap = 0; } else gap++; j++; }
        if (last - i + 1 >= minLen) runs.push([i, last + 1]);
        i = j;
      }
      const next = [];
      runs.forEach(([a, b]) => {
        const k = open.findIndex(s => s.r1 === r - 1 && Math.abs(s.a - a) <= 3 * PT && Math.abs(s.b - b) <= 3 * PT);
        if (k >= 0) { const s = open.splice(k, 1)[0]; s.a = Math.min(s.a, a); s.b = Math.max(s.b, b); s.r1 = r; next.push(s); }
        else next.push({ a, b, r0: r, r1: r });
      });
      open.forEach(s => done.push(s));
      open.length = 0; next.forEach(s => open.push(s));
    }
    open.forEach(s => done.push(s));
    // Lines are thin; thick runs are filled shapes, logos or bold text: drop them
    return done.filter(s => (s.r1 - s.r0 + 1) <= 3.5 * PT).map(s => horizontal
      ? { x0: s.a, x1: s.b, y0: s.r0, y1: s.r1 + 1, len: s.b - s.a }
      : { y0: s.a, y1: s.b, x0: s.r0, x1: s.r1 + 1, len: s.b - s.a });
  }

  function overlap(a, b) {
    const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
    const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    const inter = ix * iy, small = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
    return small > 0 ? inter / small : 0;
  }

  function detectOnCanvas(ctx, w, h) {
    const m = inkMap(ctx, w, h);
    const hs = segments(m, true, 6 * PT);
    const vs = segments(m, false, 6 * PT);
    const found = [];
    const usedH = new Set();
    const vertNear = (x, y0, y1) => vs.filter(v => Math.abs((v.x0 + v.x1) / 2 - x) <= 3 * PT && Math.min(v.y1, y1) - Math.max(v.y0, y0) >= 0.8 * (y1 - y0));

    // 1) Boxes: a top line, the nearest matching bottom line, and side lines joining them
    hs.forEach((top, ti) => {
      let best = null, bi = -1;
      hs.forEach((bot, k) => {
        if (k === ti || bot.y0 <= top.y1) return;
        const gap = bot.y0 - top.y1;
        if (gap < 5 * PT || gap > 220 * PT) return;
        if (Math.abs(bot.x0 - top.x0) > 4 * PT || Math.abs(bot.x1 - top.x1) > 4 * PT) return;
        if (!best || bot.y0 < best.y0) { best = bot; bi = k; }
      });
      if (!best) return;
      const x0 = Math.max(top.x0, best.x0), x1 = Math.min(top.x1, best.x1), y0 = top.y1, y1 = best.y0;
      if (!vertNear(x0, y0, y1).length || !vertNear(x1, y0, y1).length) return;
      usedH.add(ti); usedH.add(bi);
      // Split rows of a table at inner vertical lines that run the full height
      const cuts = vs.filter(v => { const cx = (v.x0 + v.x1) / 2; return cx > x0 + 4 * PT && cx < x1 - 4 * PT && Math.min(v.y1, y1) - Math.max(v.y0, y0) >= 0.8 * (y1 - y0); })
        .map(v => (v.x0 + v.x1) / 2).sort((a, b) => a - b);
      const xs = [x0].concat(cuts.filter((c, i, arr) => i === 0 || c - arr[i - 1] > 3 * PT), [x1]);
      for (let i = 0; i + 1 < xs.length; i++) {
        const cx0 = xs[i], cx1 = xs[i + 1];
        const inset = 2.5 * PT;
        const cell = { x0: cx0 + inset, x1: cx1 - inset, y0: y0 + inset * 0.6, y1: y1 - inset * 0.6 };
        if (cell.x1 - cell.x0 < 6 * PT || cell.y1 - cell.y0 < 4 * PT) continue;
        if (m.ratio(cell.x0, cell.y0, cell.x1, cell.y1) > 0.015) continue;    // already has writing in it
        const bw = (cx1 - cx0) / PT, bh = (y1 - y0) / PT;
        const isCheck = bw <= 26 && bh <= 26 && Math.abs(bw - bh) <= 0.3 * Math.max(bw, bh);
        if (!isCheck && bh < 9) continue;
        found.push({ kind: isCheck ? 'checkbox' : 'text', x0: cx0 + 1.5 * PT, x1: cx1 - 1.5 * PT, y0: y0 + 1 * PT, y1: y1 - 1 * PT });
      }
    });

    // 2) Blank lines to write on: long thin lines with empty space above them
    hs.forEach((s, i) => {
      if (usedH.has(i) || s.len < 48 * PT || (s.y1 - s.y0) > 2.6 * PT) return;
      if (found.some(f => s.x0 < f.x1 + 3 * PT && s.x1 > f.x0 - 3 * PT && Math.abs(s.y0 - f.y1) < 4 * PT)) return;
      // A line that is the edge of something else (box side, table) has vertical lines touching it
      if (vs.some(v => v.x0 <= s.x1 && v.x1 >= s.x0 && v.y1 >= s.y0 - 1 && v.y0 <= s.y0 - 6 * PT && v.x0 > s.x0 + 2 * PT && v.x1 < s.x1 - 2 * PT)) return;
      let top = s.y0 - 16 * PT;
      const clear = (t) => m.ratio(s.x0 + 1 * PT, t, s.x1 - 1 * PT, s.y0 - 1.2 * PT) <= 0.012;
      if (!clear(s.y0 - 9 * PT)) return;                 // text sits on this line: it is underlined text
      while (top < s.y0 - 9 * PT && !clear(top)) top += 1 * PT;
      found.push({ kind: 'text', x0: s.x0, x1: s.x1, y0: top, y1: s.y0 - 0.5 * PT });
    });

    // 3) Drop overlaps (keep the bigger), keep reading order
    const out = [];
    found.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0)).forEach(f => { if (!out.some(o => overlap(o, f) > 0.4)) out.push(f); });
    return out.sort((a, b) => (Math.abs(a.y0 - b.y0) < 6 * PT ? a.x0 - b.x0 : a.y0 - b.y0));
  }

  // ---------- Pages ----------
  async function detect(bytes, onProgress) {
    const pdf = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
    const pages = [];
    try {
      const n = Math.min(pdf.numPages, MAX_PAGES);
      for (let i = 1; i <= n; i++) {
        if (onProgress) onProgress(i, n);
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: SCALE });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
        if (canvas.width * canvas.height > 24e6) { pages.push({ index: i - 1, fields: [], skipped: true }); continue; }
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        // Existing form fields are hidden while drawing, and their areas are skipped below
        await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode ? pdfjsLib.AnnotationMode.DISABLE : 0 }).promise;
        let widgets = [];
        try { widgets = (await page.getAnnotations()).filter(a => a.subtype === 'Widget' && a.rect).map(a => { const r = vp.convertToViewportRectangle(a.rect); return { x0: Math.min(r[0], r[2]), x1: Math.max(r[0], r[2]), y0: Math.min(r[1], r[3]), y1: Math.max(r[1], r[3]) }; }); } catch (e) {}
        const fields = detectOnCanvas(ctx, canvas.width, canvas.height).filter(f => !widgets.some(w => overlap(w, f) > 0.3)).map(f => {
          // canvas pixels -> PDF user space (handles rotation and crop boxes)
          const a = vp.convertToPdfPoint(f.x0, f.y0), b = vp.convertToPdfPoint(f.x1, f.y1);
          return { kind: f.kind, px: f, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
        });
        pages.push({ index: i - 1, fields, canvas: fields.length ? canvas : null });
        page.cleanup();
      }
      return { pages, total: pdf.numPages, limited: pdf.numPages > MAX_PAGES };
    } finally { try { pdf.destroy(); } catch (e) {} }
  }

  async function addFields(bytes, result) {
    const lib = await PDFLib.PDFDocument.load(bytes);
    const form = lib.getForm();
    const taken = new Set(form.getFields().map(f => f.getName()));
    const name = (base) => { let n = 1; while (taken.has(`${base}_${n}`)) n++; taken.add(`${base}_${n}`); return `${base}_${n}`; };
    let added = 0;
    result.pages.forEach(p => {
      const page = lib.getPage(p.index);
      p.fields.forEach(f => {
        if (f.off) return;
        if (f.kind === 'checkbox') {
          const cb = form.createCheckBox(name(`p${p.index + 1}_check`));
          cb.addToPage(page, { x: f.x, y: f.y, width: f.w, height: f.h, borderWidth: 0 });
        } else {
          const tf = form.createTextField(name(`p${p.index + 1}_text`));
          if (f.h > 34) tf.enableMultiline();
          tf.addToPage(page, { x: f.x, y: f.y, width: f.w, height: f.h, borderWidth: 0 });
          tf.setFontSize(Math.max(6, Math.min(12, f.h * 0.62)));
        }
        added++;
      });
    });
    return { bytes: await lib.save(), added };
  }

  // ---------- Panel ----------
  let last = null;   // { docId, result, bytes }
  function preview(p) {
    const c = p.canvas; if (!c) return '';
    const maxW = 340, k = Math.min(1, maxW / c.width);
    const out = document.createElement('canvas'); out.width = Math.round(c.width * k); out.height = Math.round(c.height * k);
    const g = out.getContext('2d'); g.drawImage(c, 0, 0, out.width, out.height);
    p.fields.forEach(f => {
      g.strokeStyle = f.off ? 'rgba(148,163,184,.9)' : (f.kind === 'checkbox' ? '#7c3aed' : '#2563eb');
      g.fillStyle = f.off ? 'rgba(148,163,184,.12)' : (f.kind === 'checkbox' ? 'rgba(124,58,237,.18)' : 'rgba(37,99,235,.15)');
      g.lineWidth = 1.5;
      const x = f.px.x0 * k, y = f.px.y0 * k, w = (f.px.x1 - f.px.x0) * k, h = (f.px.y1 - f.px.y0) * k;
      g.fillRect(x, y, w, h); g.strokeRect(x, y, w, h);
    });
    return out.toDataURL('image/png');
  }

  function panel(body, doc) {
    if (!doc) { body.innerHTML = '<div class="text-xs text-slate-500">Open a PDF first.</div>'; return; }
    body.innerHTML = `
      <div class="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 leading-relaxed">Finds the blanks on a printed form (boxes, checkboxes, table cells and lines to write on) and makes them <strong>real form fields</strong> you can type into, here or in any PDF app. Done on this phone.</div>
      <button id="fd-go" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"><i data-lucide="scan-search" class="w-4 h-4"></i>Find fields</button>
      <div id="fd-out" class="space-y-2"></div>`;
    const out = $('fd-out');
    const show = () => {
      const r = last && last.docId === doc.id ? last.result : null; if (!r) return;
      const withFields = r.pages.filter(p => p.fields.length);
      const count = (k) => r.pages.reduce((a, p) => a + p.fields.filter(f => f.kind === k && !f.off).length, 0);
      const nText = count('text'), nCheck = count('checkbox');
      if (!withFields.length) {
        out.innerHTML = `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">No empty boxes or lines were found${r.limited ? ` in the first ${MAX_PAGES} pages` : ''}. This works best on clear, typed forms. For a scan, the lines must be sharp.</div>`;
        return;
      }
      out.innerHTML = `<div class="text-xs text-slate-700"><strong>${nText}</strong> text field${nText === 1 ? '' : 's'} and <strong>${nCheck}</strong> checkbox${nCheck === 1 ? '' : 'es'} found${r.limited ? ` (first ${MAX_PAGES} pages)` : ''}. Tap a field in the picture to leave it out.</div>` +
        withFields.map(p => `<div class="rounded-xl border border-slate-200 p-2"><div class="text-[11px] font-semibold text-slate-600 mb-1">Page ${p.index + 1}</div><img data-fd-page="${p.index}" src="${preview(p)}" class="w-full rounded-lg border border-slate-100 cursor-crosshair" alt="Page ${p.index + 1} with the fields found"></div>`).join('') +
        `<button id="fd-add" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"${nText + nCheck ? '' : ' disabled'}><i data-lucide="form-input" class="w-4 h-4"></i>Add ${nText + nCheck} field${nText + nCheck === 1 ? '' : 's'} and open the fillable PDF</button>`;
      out.querySelectorAll('[data-fd-page]').forEach(img => img.addEventListener('click', (e) => {
        const p = r.pages.find(x => x.index === +img.dataset.fdPage); if (!p || !p.canvas) return;
        const rect = img.getBoundingClientRect(); const k = p.canvas.width / rect.width;
        const x = (e.clientX - rect.left) * k, y = (e.clientY - rect.top) * k;
        const f = p.fields.find(f => x >= f.px.x0 - 6 && x <= f.px.x1 + 6 && y >= f.px.y0 - 6 && y <= f.px.y1 + 6);
        if (f) { f.off = !f.off; show(); }
      }));
      const add = $('fd-add');
      if (add) add.onclick = async () => {
        add.disabled = true; add.textContent = 'Adding fields…';
        try {
          const { bytes, added } = await addFields(last.bytes, r);
          last = null;
          if (window.sdpdfOpenBytes) await window.sdpdfOpenBytes(bytes, doc.name.replace(/\.pdf$/i, '') + '_fillable.pdf', doc);
          else await handleLocalPdfUpload(new File([bytes], doc.name.replace(/\.pdf$/i, '') + '_fillable.pdf', { type: 'application/pdf' }));
          showToast(`Added ${added} field${added === 1 ? '' : 's'}. Fill them in AcroForm Fields.`, 'success');
          const nd = getActiveDoc();
          if (nd && (nd.acroFormFields || []).length) { state.activePanel = 'forms'; renderAll(); }
        } catch (e) {
          showToast('Could not add the fields: ' + (e.message || e), 'error');
          add.disabled = false; add.textContent = 'Try again';
        }
      };
      try { lucide.createIcons(); } catch (e) {}
    };
    $('fd-go').onclick = async () => {
      const btn = $('fd-go'); btn.disabled = true; const old = btn.innerHTML;
      out.innerHTML = '<div class="text-xs text-slate-500">Looking at the pages…</div>';
      try {
        const b = await buildRealPdfBytes(doc);
        const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
        const result = await detect(bytes, (i, n) => { btn.textContent = `Looking at page ${i} of ${n}…`; });
        last = { docId: doc.id, result, bytes };
        show();
      } catch (e) {
        out.innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900">${esc(e.message || 'Could not read this PDF.')}</div>`;
      } finally { btn.disabled = false; btn.innerHTML = old; try { lucide.createIcons(); } catch (e) {} }
    };
    show();
  }

  window.sdpdfFormDetect = { detect, addFields, detectOnCanvas };
  function register() {
    if (!window.sdpdfRegisterTool) return false;
    window.sdpdfRegisterTool({ id: 'formdetect', name: 'Make Form Fillable', desc: 'Find blanks on a printed form, add fields', icon: 'scan-search', color: 'text-blue-700 bg-blue-50' }, panel);
    return true;
  }
  if (!register()) document.addEventListener('DOMContentLoaded', register);
})();
