/* Browser test for the touch selection menu on a tablet (sd-pdf-selmenu.js): after a long-press selection
 * the menu must sit clear of the selected words and the phone's selection handles, and tapping
 * "Redact everywhere…" must open Find & Redact All with every match found and the selection cleared.
 * Tried with the words near the top and near the bottom of the screen.
 *   SDPDF_TW_CSS=<built tailwind css> makes the layout real when the Tailwind CDN is offline.
 * (Setup shared with find-redact.cjs.)
 * Makes a real 4-page PDF where "4315 XXXX XXXX 1000" sits on pages 1–3 (on page 2 drawn as two separate pieces
 * of text, on page 3 with a PAN beside it) and not on page 4, then: finds it from the Redact panel, unticks and
 * re-ticks a match, burns all, and checks the number can no longer be found in the PDF while page 4 keeps its text.
 * Also: the presets, "Highlight instead", and "Redact everywhere…" from a text selection.
 *   node tests/e2e/find-redact.cjs   (SDPDF_CDN_DIR as in native-file-transfer.cjs when offline; CHROME_PATH optional) */
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ROOT = path.resolve(__dirname, '../..');
const URL0 = process.env.SDPDF_URL || 'http://localhost:8765/';
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.json': 'application/json' };

async function makePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = (lines) => { const p = doc.addPage([595, 842]); for (const [x, y, text] of lines) p.drawText(text, { x, y, size: 12, font }); };
  page([[50, 780, 'Statement of account'], [50, 750, 'Card number: 4315 XXXX XXXX 1000'], [50, 720, 'Contact: ddg.m3c@gsi.gov.in']]);
  page([[50, 780, 'Payment received from card'], [50, 750, '4315 XXXX'], [113, 750, 'XXXX 1000'], [50, 720, 'Thank you.']]);
  page([[50, 780, 'Holder PAN ABCDE1234F, card 4315 XXXX XXXX 1000, phone 9876543210']]);
  page([[50, 780, 'Nothing private on this page.']]);
  return Buffer.from(await doc.save());
}

(async () => {
  const pdf = await makePdf();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const ctx = await browser.newContext({ viewport: { width: 1106, height: 830 }, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const cdn = process.env.SDPDF_CDN_DIR;
  if (cdn) await ctx.route(/^https?:\/\/(?!localhost)/, (route) => {
    const u = route.request().url();
    if (/cdn\.tailwindcss\.com/.test(u)) return route.fulfill({ contentType: 'application/javascript', body: 'window.tailwind={config:{}};' + (process.env.SDPDF_TW_CSS ? '(function(){var st=document.createElement("style");st.textContent=' + JSON.stringify(fs.readFileSync(process.env.SDPDF_TW_CSS, 'utf8')) + ';document.head.appendChild(st);})();' : '') });
    const map = [[/pdf\.js\/3\.11\.174\/(.*)$/, m => `${cdn}/pdfjs-dist-3.11.174/package/build/${m[1]}`], [/pdf-lib@1\.17\.1\/(.*)$/, m => `${cdn}/pdf-lib-1.17.1/package/${m[1]}`], [/lucide@0\.460\.0\/(.*)$/, m => `${cdn}/lucide-0.460.0/package/${m[1]}`]];
    for (const [re, f] of map) { const m = u.match(re); if (m && fs.existsSync(f(m))) return route.fulfill({ body: fs.readFileSync(f(m)), contentType: 'application/javascript' }); }
    return route.fulfill({ status: 404, body: '' });
  });
  if (!process.env.SDPDF_URL) await ctx.route(/^http:\/\/localhost:8765\//, (route) => {
    let rel = new URL(route.request().url()).pathname;
    if (rel === '/') rel = '/index.html';
    const f = path.join(ROOT, path.normalize(rel));
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
  });
  const p = await ctx.newPage();
  const tap = (sel) => p.$eval(sel, el => el.click());
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(URL0, { waitUntil: 'load' });
  await p.waitForFunction(() => window.pdfjsLib && window.PDFLib && typeof getActiveDoc === 'function' && window.sdpdfOpenFiles && window.sdpdfFindRedact && window.sdpdfTools().some(t => t.id === 'findredact'), null, { timeout: 30000 });
  await p.evaluate(async (b64) => {
    await window.sdpdfOpenFiles([new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'Statement.pdf', { type: 'application/pdf' })]);
  }, pdf.toString('base64'));
  await p.waitForFunction(() => getActiveDoc().name === 'Statement.pdf' && getActiveDoc().pages.length === 4);


  await p.evaluate(() => { state.view = 'reader'; renderAll(); });
  await p.waitForTimeout(1500);
  async function longPressSelect(where) {
    await p.evaluate(() => { state.activePanel = null; renderToolPanel(); getSelection().removeAllRanges(); });
    await p.waitForTimeout(800);
    await p.evaluate((where) => {
      const v = document.getElementById('pdf-viewport');
      const w = document.createTreeWalker(document.querySelector('#pdf-pages-container'), NodeFilter.SHOW_TEXT); let n;
      let k = where === 'top' ? 0 : 1; while ((n = w.nextNode())) if (n.data.includes('1000') && k-- === 0) break;
      const b = n.parentElement.getBoundingClientRect(), vr = v.getBoundingClientRect();
      v.style.scrollBehavior = 'auto'; v.scrollTop += b.top - (where === 'top' ? vr.top + 60 : vr.bottom - 120);
    }, where);
    await p.waitForTimeout(500);
    return p.evaluate((where) => {
      const w = document.createTreeWalker(document.querySelector('#pdf-pages-container'), NodeFilter.SHOW_TEXT); let n, k = where === 'top' ? 0 : 1;
      while ((n = w.nextNode())) { const i = n.data.indexOf('1000'); if (i >= 0 && k-- === 0) {
        document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
        const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + 4); const s = getSelection(); s.removeAllRanges(); s.addRange(rg);
        const b = rg.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; } }
    }, where);
  }
  for (const where of ['top', 'bottom']) {
    const sel = await longPressSelect(where);
    const vh0 = await p.evaluate(() => innerHeight);
    assert.ok(sel.top > 0 && sel.bottom < vh0 && (where === 'top' ? sel.top < vh0 / 2 : sel.top > vh0 / 2), `${where}: words placed on screen ` + JSON.stringify(sel));
    await p.waitForSelector('#pl-ctx.touch', { timeout: 5000 });
    const m = await p.$eval('#pl-ctx', el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; });
    const vh = await p.evaluate(() => innerHeight);
    assert.ok(m.top >= 0 && m.bottom <= vh, 'menu on screen ' + JSON.stringify(m));
    assert.ok(m.top >= sel.bottom + 40 || m.bottom <= sel.top - 40, `${where}: menu clear of the words and handles ` + JSON.stringify({ sel, m }));
    const first = await p.$eval('#pl-ctx button.cx', b => b.textContent.trim());
    assert.match(first, /Redact everywhere/, 'redact comes first on touch');
    await p.screenshot({ path: `/tmp/repro/menu-${where}.png` });
    const ib = await (await p.$('#pl-ctx button.cx.lead')).boundingBox();
    await p.touchscreen.tap(ib.x + ib.width / 2, ib.y + ib.height / 2);
    await p.waitForSelector('#fr-burn', { timeout: 20000 });
    const st = await p.evaluate(() => ({ q: document.getElementById('fr-q').value, sel: getSelection().toString(), menu: !!document.getElementById('pl-ctx'), out: document.getElementById('fr-out').textContent }));
    assert.strictEqual(st.q, '1000'); assert.strictEqual(st.sel, '', 'selection cleared'); assert.ok(!st.menu);
    assert.match(st.out, /3 matches on 3 page/);
    await p.screenshot({ path: `/tmp/repro/after-${where}.png` });
    await p.$eval('#fr-clear', el => el.click());
    console.log(`ok - words near the ${where}: menu clear of them, one tap finds all 3`);
  }
  assert.deepStrictEqual(errors, []);
  console.log('\nall touch selection menu checks passed');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
