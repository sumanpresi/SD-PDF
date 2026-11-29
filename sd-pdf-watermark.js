/* SD-PDF Watermark — a live, removable watermark (text or image) on the open document.
   It is stored on the document (doc.watermark), drawn over the pages in the reader, and
   only burned into the file when you download / save / share. Remove it any time. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const POS = { center: 0.5, top: 0.16, bottom: 0.84 };

  const DEFAULT = { type: 'text', text: 'CONFIDENTIAL', color: '#E1251B', size: 10, image: '', imgW: 0, imgH: 0, scale: 50, opacity: 20, angle: 45, position: 'center', scope: 'all', range: '' };
  let draft = null;   // settings before "Add watermark" is pressed
  let hidePreview = false;   // just removed: don't show the preview again until something is changed

  const css = document.createElement('style');
  css.textContent = `
  .pl-wm{position:absolute;inset:0;pointer-events:none;z-index:15;overflow:hidden;container-type:size}
  .pl-wm>*{position:absolute;left:50%;transform-origin:50% 50%;white-space:nowrap;user-select:none}
  .pl-wm .t{font-family:Helvetica,Arial,sans-serif;font-weight:700;line-height:1}
  .pl-wm img{display:block;height:auto}
  .pl-wm-seg{display:flex;background:#f1f5f9;border-radius:10px;padding:3px;gap:3px}
  .pl-wm-seg button{flex:1;padding:7px 0;border-radius:8px;font-size:12px;font-weight:600;color:#475569}
  .pl-wm-seg button.on{background:#fff;color:#0f172a;box-shadow:0 1px 2px rgba(15,23,42,.15)}
  .pl-wm-row{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:600;color:#334155}
  .pl-wm-range{width:100%;accent-color:#0891b2}
  .pl-wm-drop{border:2px dashed #cbd5e1;border-radius:12px;padding:12px;text-align:center;font-size:12px;color:#64748b;cursor:pointer;background:#f8fafc}
  .pl-wm-drop img{max-height:90px;max-width:100%;margin:0 auto 6px;display:block;background:repeating-conic-gradient(#e2e8f0 0 25%,#fff 0 50%) 0 0/12px 12px}
  `;
  document.head.appendChild(css);

  function pagesFor(wm, total) {
    if (wm.scope === 'range') {
      const out = [];
      String(wm.range || '').split(',').forEach(part => {
        const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+|end))?$/i); if (!m) return;
        const a = +m[1], b = m[2] ? (/end/i.test(m[2]) ? total : +m[2]) : a;
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= total && !out.includes(i - 1)) out.push(i - 1);
      });
      return out;
    }
    return Array.from({ length: total }, (_, i) => i);
  }
  const active = (doc) => doc && doc.watermark && (doc.watermark.type === 'image' ? !!doc.watermark.image : !!(doc.watermark.text || '').trim());

  // ------------------------------------------------------------------ reader overlay
  function overlayHTML(wm) {
    const top = (POS[wm.position] ?? 0.5) * 100, op = Math.max(0.02, Math.min(1, wm.opacity / 100));
    const tf = `transform:translate(-50%,-50%) rotate(${-wm.angle}deg)`;
    if (wm.type === 'image') return `<img src="${wm.image}" alt="" style="top:${top}%;width:${wm.scale}cqw;opacity:${op};${tf}">`;
    return `<div class="t" style="top:${top}%;font-size:${wm.size}cqw;color:${esc(wm.color)};opacity:${op};${tf}">${esc(wm.text)}</div>`;
  }
  function paint(wmOverride) {
    const doc = getActiveDoc(); if (!doc) return;
    document.querySelectorAll('.pl-wm').forEach(n => n.remove());
    const wm = wmOverride || (active(doc) ? doc.watermark : null); if (!wm) return;
    if (wm.type === 'image' ? !wm.image : !(wm.text || '').trim()) return;
    const on = new Set(pagesFor(wm, doc.pages.length));
    const html = overlayHTML(wm);
    doc.pages.forEach((p, i) => {
      if (!on.has(i)) return;
      const card = document.querySelector(`#pdf-page-wrap-${i} .pdf-page-card`); if (!card) return;
      const d = document.createElement('div'); d.className = 'pl-wm'; d.innerHTML = html; card.appendChild(d);
    });
  }
  const prevPages = renderPages;
  renderPages = function () { const r = prevPages.apply(this, arguments); try { paint(previewing()); } catch (e) {} return r; };
  // While the panel is open and nothing is applied yet, show the draft as a preview.
  const previewing = () => (state.activePanel === 'watermark' && draft && !hidePreview && !getActiveDoc().watermark) ? draft : null;

  // ------------------------------------------------------------------ burn into the PDF on export
  let skip = 0;
  async function imageBytes(dataUrl) {
    const isPng = /^data:image\/png/i.test(dataUrl), isJpg = /^data:image\/jpe?g/i.test(dataUrl);
    if (isPng || isJpg) return { kind: isPng ? 'png' : 'jpg', url: dataUrl };
    const img = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = dataUrl; });
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0);
    return { kind: 'png', url: c.toDataURL('image/png') };
  }
  function textAsPng(wm) {
    // For text the standard PDF fonts can't show (e.g. Hindi): draw it to a picture first.
    const px = 200, c = document.createElement('canvas'), g = c.getContext('2d');
    g.font = `bold ${px}px "Noto Sans Devanagari", Helvetica, Arial, sans-serif`;
    const w = Math.ceil(g.measureText(wm.text).width) + 20;
    c.width = w; c.height = Math.ceil(px * 1.4);
    g.font = `bold ${px}px "Noto Sans Devanagari", Helvetica, Arial, sans-serif`;
    g.fillStyle = wm.color; g.textBaseline = 'middle'; g.fillText(wm.text, 10, c.height / 2);
    return { url: c.toDataURL('image/png'), w: c.width, h: c.height, glyphH: px };
  }
  async function burn(bytes, wm, total) {
    const lib = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = lib.getPages(), on = pagesFor(wm, pages.length);
    const op = Math.max(0.02, Math.min(1, wm.opacity / 100)), rad = wm.angle * Math.PI / 180;
    const hex = (wm.color || '#000000').replace('#', '');
    const color = PDFLib.rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
    let font = null, picture = null, picW = 0, picH = 0, textPic = null;
    if (wm.type === 'image') {
      const ib = await imageBytes(wm.image);
      picture = ib.kind === 'png' ? await lib.embedPng(ib.url) : await lib.embedJpg(ib.url);
      picW = picture.width; picH = picture.height;
    } else {
      font = await lib.embedFont(PDFLib.StandardFonts.HelveticaBold);
      try { font.encodeText(wm.text); } catch (e) {
        font = null; const t = textAsPng(wm);
        picture = await lib.embedPng(t.url); picW = t.w; picH = t.h; textPic = t;
      }
    }
    for (const i of on) {
      const page = pages[i]; if (!page) continue;
      const box = page.getCropBox ? page.getCropBox() : { x: 0, y: 0, ...page.getSize() };
      const W = box.width, H = box.height;
      const cx = box.x + W / 2, cy = box.y + H * (1 - (POS[wm.position] ?? 0.5));
      // Rotate the half-size vector so the mark is centred on (cx, cy) like on screen.
      const place = (w, h) => {
        const vx = (w / 2) * Math.cos(rad) - (h / 2) * Math.sin(rad), vy = (w / 2) * Math.sin(rad) + (h / 2) * Math.cos(rad);
        return { x: cx - vx, y: cy - vy };
      };
      if (font) {
        const size = W * wm.size / 100, tw = font.widthOfTextAtSize(wm.text, size), capH = size * 0.718;
        const o = place(tw, capH);
        page.drawText(wm.text, { x: o.x, y: o.y, size, font, color, opacity: op, rotate: PDFLib.degrees(wm.angle) });
      } else if (textPic) {
        const size = W * wm.size / 100, k = size / textPic.glyphH, w = picW * k, h = picH * k;
        const o = place(w, h);
        page.drawImage(picture, { x: o.x, y: o.y, width: w, height: h, opacity: op, rotate: PDFLib.degrees(wm.angle) });
      } else {
        const w = W * wm.scale / 100, h = w * picH / picW, o = place(w, h);
        page.drawImage(picture, { x: o.x, y: o.y, width: w, height: h, opacity: op, rotate: PDFLib.degrees(wm.angle) });
      }
    }
    return await lib.save();
  }
  const prevBuild = buildRealPdfBytes;
  buildRealPdfBytes = async function (doc, options) {
    const bytes = await prevBuild.apply(this, arguments);
    if (skip || !active(doc)) return bytes;
    try { return await burn(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), doc.watermark); }
    catch (e) { console.warn('watermark', e); showToast('Could not add the watermark to the file: ' + e.message, 'error'); return bytes; }
  };
  // Burning redactions rewrites the document itself — never bake the (removable) watermark into it.
  if (typeof applyAndBurnRedactions === 'function') {
    const prevRed = applyAndBurnRedactions;
    applyAndBurnRedactions = async function () { skip++; try { return await prevRed.apply(this, arguments); } finally { skip--; } };
  }

  // ------------------------------------------------------------------ panel
  function persist() { try { schedulePersist(); } catch (e) {} }
  async function loadImage(file) {
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
    const img = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = () => rej(new Error('That file is not a picture')); el.src = url; });
    // Keep it light: at most 1200 px on the long side, PNG keeps transparency.
    const k = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const keepJpg = /jpe?g/i.test(file.type);
    return { url: keepJpg ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png'), w: c.width, h: c.height };
  }

  function panel(body, doc) {
    const applied = !!doc.watermark;
    if (!draft || draft._doc !== doc.id) draft = Object.assign({}, DEFAULT, applied ? doc.watermark : {}, { _doc: doc.id });
    if (applied) draft = Object.assign(draft, doc.watermark);
    const wm = draft;
    const angleOpts = [[45, 'Diagonal ↗'], [0, 'Straight'], [-45, 'Diagonal ↘'], [90, 'Up the side']];
    body.innerHTML = `
      ${applied
        ? `<div class="p-3 rounded-xl bg-cyan-50 border border-cyan-200 text-xs text-cyan-900 leading-relaxed">Watermark is <b>on</b>. Changes below update it straight away. It goes into the file when you download, save or share.</div>
           <button id="wm-remove" class="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs">Remove watermark</button>`
        : hidePreview ? `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">Watermark removed. Change any setting below to preview a new one.</div>`
        : `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">You're seeing a preview. Press <b>Add watermark</b> to keep it. You can change or remove it later.</div>`}
      <div class="pl-wm-seg" role="tablist"><button data-t="text" class="${wm.type === 'text' ? 'on' : ''}">Text</button><button data-t="image" class="${wm.type === 'image' ? 'on' : ''}">Image</button></div>
      <div id="wm-text-box" class="space-y-3 ${wm.type === 'text' ? '' : 'hidden'}">
        <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Text</span><input id="wm-text" value="${esc(wm.text)}" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-cyan-500"></label>
        <div class="flex items-center gap-3"><label class="text-xs font-semibold text-slate-700 flex items-center gap-2">Colour <input id="wm-color" type="color" value="${esc(wm.color)}" class="w-9 h-8 rounded border border-slate-300 bg-white"></label>
          <div class="flex gap-1">${['#E1251B', '#111827', '#64748B', '#2563EB', '#059669'].map(c => `<button data-c="${c}" title="${c}" class="w-6 h-6 rounded-full border border-white shadow" style="background:${c}"></button>`).join('')}</div></div>
        <div><div class="pl-wm-row"><span>Text size</span><span id="wm-size-v">${wm.size}%</span></div><input id="wm-size" type="range" min="3" max="25" step="0.5" value="${wm.size}" class="pl-wm-range"></div>
      </div>
      <div id="wm-img-box" class="space-y-3 ${wm.type === 'image' ? '' : 'hidden'}">
        <div id="wm-drop" class="pl-wm-drop">${wm.image ? `<img src="${wm.image}" alt="">Tap to choose a different picture` : 'Tap to choose a picture (logo, stamp, signature…)<br><span class="text-[11px]">PNG with a clear background looks best</span>'}</div>
        <input id="wm-file" type="file" accept="image/*" class="hidden">
        <div><div class="pl-wm-row"><span>Image size</span><span id="wm-scale-v">${wm.scale}% of page width</span></div><input id="wm-scale" type="range" min="5" max="100" step="1" value="${wm.scale}" class="pl-wm-range"></div>
      </div>
      <div><div class="pl-wm-row"><span>Transparency</span><span id="wm-op-v">${100 - wm.opacity}% see-through</span></div>
        <input id="wm-op" type="range" min="2" max="100" step="1" value="${wm.opacity}" class="pl-wm-range">
        <div class="flex justify-between text-[10px] text-slate-500"><span>Faint</span><span>Solid</span></div></div>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Angle</span><select id="wm-angle" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${angleOpts.map(([v, t]) => `<option value="${v}" ${+wm.angle === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Position</span><select id="wm-pos" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${[['center', 'Middle of page'], ['top', 'Top'], ['bottom', 'Bottom']].map(([v, t]) => `<option value="${v}" ${wm.position === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Pages</span><select id="wm-scope" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs"><option value="all" ${wm.scope !== 'range' ? 'selected' : ''}>All pages</option><option value="range" ${wm.scope === 'range' ? 'selected' : ''}>Only some pages…</option></select></label>
      <div id="wm-range-wrap" class="${wm.scope === 'range' ? '' : 'hidden'}"><input id="wm-range" value="${esc(wm.range)}" placeholder="e.g. 1-3, 5" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-cyan-500"></div>
      ${applied ? '' : `<button id="wm-add" class="w-full py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white font-bold text-xs">Add watermark</button>`}
      <div class="text-[11px] text-slate-500 leading-relaxed">Made a "…_watermarked.pdf" copy with the old Watermark tool? That copy has the mark built in — your original PDF is still unchanged in Home / Recent.</div>`;

    let t = null;
    const update = (rerender) => {
      hidePreview = false;
      if (doc.watermark) { doc.watermark = Object.assign({}, wm); delete doc.watermark._doc; clearTimeout(t); t = setTimeout(persist, 250); paint(); }
      else paint(previewing());
      if (rerender) panel(body, doc);
    };
    body.querySelectorAll('.pl-wm-seg button').forEach(b => b.onclick = () => { wm.type = b.dataset.t; if (wm.type === 'image' && +wm.angle === 45 && !wm.image) wm.angle = 0; update(true); });
    $('wm-text').oninput = e => { wm.text = e.target.value; update(); };
    $('wm-color').oninput = e => { wm.color = e.target.value; update(); };
    body.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { wm.color = b.dataset.c; $('wm-color').value = wm.color; update(); });
    $('wm-size').oninput = e => { wm.size = +e.target.value; $('wm-size-v').textContent = wm.size + '%'; update(); };
    $('wm-scale').oninput = e => { wm.scale = +e.target.value; $('wm-scale-v').textContent = wm.scale + '% of page width'; update(); };
    $('wm-op').oninput = e => { wm.opacity = +e.target.value; $('wm-op-v').textContent = (100 - wm.opacity) + '% see-through'; update(); };
    $('wm-angle').onchange = e => { wm.angle = +e.target.value; update(); };
    $('wm-pos').onchange = e => { wm.position = e.target.value; update(); };
    $('wm-scope').onchange = e => { wm.scope = e.target.value; $('wm-range-wrap').classList.toggle('hidden', wm.scope !== 'range'); update(); };
    $('wm-range').oninput = e => { wm.range = e.target.value; update(); };
    $('wm-drop').onclick = () => $('wm-file').click();
    $('wm-file').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await loadImage(f); wm.image = r.url; wm.imgW = r.w; wm.imgH = r.h; update(true); }
      catch (err) { showToast(err.message || 'Could not read that picture', 'error'); }
    };
    if ($('wm-add')) $('wm-add').onclick = () => {
      if (wm.type === 'image' && !wm.image) { showToast('Choose a picture first', 'error'); $('wm-file').click(); return; }
      if (wm.type === 'text' && !wm.text.trim()) { showToast('Type the watermark text', 'error'); return; }
      doc.watermark = Object.assign({}, wm); delete doc.watermark._doc; hidePreview = false;
      persist(); paint(); panel(body, doc);
      showToast('Watermark added — you can remove it any time', 'success');
    };
    if ($('wm-remove')) $('wm-remove').onclick = () => {
      delete doc.watermark; persist(); hidePreview = true;
      draft = Object.assign({}, wm, { _doc: doc.id });
      paint(); panel(body, doc);
      if (window.sdpdfToastUndo) window.sdpdfToastUndo('Watermark removed'); else showToast('Watermark removed — tap ↶ to bring it back', 'success');
    };
    if (window.lucide) try { lucide.createIcons(); } catch (e) {}
    paint(previewing());
  }
  window.sdpdfWatermarkPanel = panel;

  // Leaving the panel without adding: drop the preview.
  const prevPanel = renderToolPanel;
  renderToolPanel = function () { const r = prevPanel.apply(this, arguments); if (state.activePanel !== 'watermark') { try { paint(); } catch (e) {} } return r; };
  // After undo/redo or switching documents the overlay must follow the document.
  const prevAll = renderAll;
  renderAll = function () { const r = prevAll.apply(this, arguments); try { paint(previewing()); } catch (e) {} return r; };
})();
