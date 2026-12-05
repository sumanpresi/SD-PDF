/* SD-PDF — save built-in (HTML) pages as they look on screen.
 * The sample documents (Welcome, Invoice, Return-to-Work form, …) are HTML pages, not binary PDFs.
 * Save PDF / Export used to write only their plain text plus a "Filled Form Fields" list. This draws
 * the page itself — layout, colours, boxes and the values typed into the form fields — via an SVG
 * <foreignObject> snapshot, and returns the positions of every piece of text so the saved PDF can
 * carry an invisible text layer (still searchable / selectable).
 *   window.sdpdfRenderHtmlPage(doc, page, pageIndex, scale) -> { canvas, cssW, cssH, texts[] } | null
 */
(function () {
  'use strict';
  const PAGE_W = 740, MIN_H = 480;       // same box as the page card on screen at 100%

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);
  // copy every computed style so the snapshot doesn't depend on the app's stylesheets
  function styleText(el, extra) {
    const cs = getComputedStyle(el); let s = '';
    for (let i = 0; i < cs.length; i++) { const k = cs[i]; s += `${k}:${cs.getPropertyValue(k)};`; }
    return s + (extra || '');
  }
  function cloneStyled(src) {
    if (src.nodeType === 3) return document.createTextNode(src.nodeValue);
    if (src.nodeType !== 1 || SKIP.has(src.tagName)) return null;
    const tag = src.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      // form controls become plain boxes showing the typed value (blank if empty, like a printed form)
      const box = document.createElement('div');
      const type = (src.type || '').toLowerCase();
      let val = tag === 'SELECT' ? (src.selectedOptions[0] ? src.selectedOptions[0].text : '') : src.value;
      if (type === 'checkbox' || type === 'radio') val = src.checked ? (type === 'radio' ? '●' : '✓') : '';
      box.setAttribute('style', styleText(src, 'display:flex;align-items:center;overflow:hidden;white-space:pre;' + (tag === 'TEXTAREA' ? 'align-items:flex-start;white-space:pre-wrap;' : '')));
      box.textContent = val || '';
      return box;
    }
    if (tag === 'IMG' || tag === 'CANVAS' || tag === 'svg' || tag === 'SVG') {
      const n = src.cloneNode(true);
      n.setAttribute('style', styleText(src));
      if (tag === 'CANVAS') { const im = document.createElement('img'); try { im.src = src.toDataURL(); } catch (e) {} im.setAttribute('style', styleText(src)); return im; }
      return n;
    }
    const n = document.createElement(tag === 'BODY' || tag === 'HTML' ? 'div' : tag);
    n.setAttribute('style', styleText(src));
    for (const c of src.childNodes) { const k = cloneStyled(c); if (k) n.appendChild(k); }
    return n;
  }
  // positions (CSS px, relative to the page) of all visible text — and of typed field values
  function collectText(host) {
    const out = [], hr = host.getBoundingClientRect();
    const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const str = n.nodeValue.replace(/\s+/g, ' ').trim(); if (!str) continue;
      const el = n.parentElement; if (!el || getComputedStyle(el).visibility === 'hidden') continue;
      const r = document.createRange(); r.selectNodeContents(n);
      const rects = [...r.getClientRects()].filter(q => q.width > 1 && q.height > 1);
      if (!rects.length) continue;
      if (rects.length === 1) { const q = rects[0]; out.push({ str, x: q.left - hr.left, y: q.top - hr.top, w: q.width, h: q.height }); continue; }
      // wrapped text: one entry per visual line
      const words = n.nodeValue.split(/(\s+)/); let off = 0, line = null;
      for (const part of words) {
        const len = part.length; if (!part.trim()) { off += len; continue; }
        const wr = document.createRange(); wr.setStart(n, off); wr.setEnd(n, off + len); off += len;
        const q = wr.getBoundingClientRect(); if (q.width < 1) continue;
        if (line && Math.abs(q.top - line.top) < q.height * 0.5) { line.str += ' ' + part; line.right = q.right; line.bottom = Math.max(line.bottom, q.bottom); }
        else { if (line) out.push({ str: line.str, x: line.left - hr.left, y: line.top - hr.top, w: line.right - line.left, h: line.bottom - line.top }); line = { str: part, left: q.left, top: q.top, right: q.right, bottom: q.bottom }; }
      }
      if (line) out.push({ str: line.str, x: line.left - hr.left, y: line.top - hr.top, w: line.right - line.left, h: line.bottom - line.top });
    }
    host.querySelectorAll('input,textarea,select').forEach(inp => {
      const v = inp.tagName === 'SELECT' ? (inp.selectedOptions[0] ? inp.selectedOptions[0].text : '') : (inp.type === 'checkbox' || inp.type === 'radio' ? '' : inp.value);
      if (!v) return;
      const q = inp.getBoundingClientRect(), cs = getComputedStyle(inp), fs = parseFloat(cs.fontSize) || 14, pl = parseFloat(cs.paddingLeft) || 4;
      out.push({ str: String(v).replace(/\s+/g, ' '), x: q.left - hr.left + pl, y: q.top - hr.top + (q.height - fs * 1.2) / 2, w: Math.max(4, q.width - pl * 2), h: fs * 1.2 });
    });
    return out;
  }

  async function renderHtmlPage(doc, page, pageIndex, scale) {
    scale = scale || 2;
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    // same inherited look as a page card: white page, app font, slate text
    host.style.cssText = `position:fixed;left:-30000px;top:0;width:${PAGE_W}px;min-height:${MIN_H}px;background:#fff;color:#0f172a;pointer-events:none;contain:layout style;`;
    host.className = 'relative w-full';
    host.innerHTML = page.html || '';
    const vals = (state.formValues && (state.formValues[doc.id] || (doc.sourceFormDocId && state.formValues[doc.sourceFormDocId]))) || {};
    host.querySelectorAll('.form-field-input').forEach(inp => { const k = inp.dataset.field; if (k && vals[k] !== undefined) inp.value = vals[k]; });
    document.body.appendChild(host);
    try {
      try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
      // a snapshot can't load image files on its own: inline them as data URLs first
      await Promise.all([...host.querySelectorAll('img')].map(async (im) => {
        const src = im.getAttribute('src') || '';
        if (!src || src.startsWith('data:')) return;
        try {
          const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
          const blob = await (await fetch(im.src, { signal: ctl.signal })).blob(); clearTimeout(t);
          const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
          await new Promise((res) => { im.onload = im.onerror = res; im.src = url; });
        } catch (e) { im.style.visibility = 'hidden'; }
      }));
      const cssW = PAGE_W, cssH = Math.max(MIN_H, Math.ceil(host.scrollHeight));
      host.style.height = cssH + 'px';
      const texts = collectText(host);
      const root = cloneStyled(host);
      // the off-screen working copy sits at left:-30000px; copying its computed styles would carry that
      // (also through the logical inset-inline properties) into the snapshot — give the outer box its own
      const hcs = getComputedStyle(host);
      root.setAttribute('style', `position:relative;margin:0;width:${cssW}px;height:${cssH}px;overflow:hidden;background:#ffffff;color:${hcs.color};font-family:${hcs.fontFamily};font-size:${hcs.fontSize};line-height:${hcs.lineHeight};-webkit-font-smoothing:antialiased;`);
      root.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      const xhtml = new XMLSerializer().serializeToString(root);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cssW}" height="${cssH}" viewBox="0 0 ${cssW} ${cssH}"><foreignObject x="0" y="0" width="${cssW}" height="${cssH}">${xhtml}</foreignObject></svg>`;
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('snapshot failed')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(cssW * scale); canvas.height = Math.round(cssH * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toDataURL('image/png').length;      // throws here if the browser tainted the canvas -> caller falls back
      return { canvas, cssW, cssH, texts };
    } catch (e) {
      console.warn('SD-PDF: page snapshot unavailable, using text export', e);
      return null;
    } finally { host.remove(); }
  }

  // Put the snapshot on a pdf-lib page, with the text invisible on top so it stays searchable.
  async function drawHtmlPageIntoPdf(outPdf, doc, page, pageIndex, font) {
    const r = await renderHtmlPage(doc, page, pageIndex, 2);
    if (!r) return null;
    const img = await outPdf.embedPng(r.canvas.toDataURL('image/png'));
    const k = 595 / r.cssW, ptW = 595, ptH = Math.round(r.cssH * k * 100) / 100;
    const pdfPage = outPdf.addPage([ptW, ptH]);
    pdfPage.drawImage(img, { x: 0, y: 0, width: ptW, height: ptH });
    for (const t of r.texts) {
      let str = t.str;
      try { font.encodeText(str); } catch (e) { str = str.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ').replace(/\s+/g, ' ').trim(); }
      if (!str) continue;
      let size = Math.max(2, t.h * k * 0.78);
      try { const w = font.widthOfTextAtSize(str, size); if (w > 0) size = Math.max(2, Math.min(size, size * (t.w * k) / w)); } catch (e) { continue; }
      try { pdfPage.drawText(str, { x: t.x * k, y: ptH - (t.y + t.h * 0.8) * k, size, font, opacity: 0 }); } catch (e) {}
    }
    return pdfPage;
  }

  window.sdpdfRenderHtmlPage = renderHtmlPage;
  window.sdpdfDrawHtmlPageIntoPdf = drawHtmlPageIntoPdf;
})();
