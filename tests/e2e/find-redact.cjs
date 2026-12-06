/* Browser test for Find & Redact All (sd-pdf-findredact.js).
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
  const ctx = await browser.newContext({ viewport: { width: 904, height: 1000 }, serviceWorkers: 'block' });
  const cdn = process.env.SDPDF_CDN_DIR;
  if (cdn) await ctx.route(/^https?:\/\/(?!localhost)/, (route) => {
    const u = route.request().url();
    if (/cdn\.tailwindcss\.com/.test(u)) return route.fulfill({ contentType: 'application/javascript', body: 'window.tailwind={config:{}};' });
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
  const marks = () => p.evaluate(() => getActiveDoc().pages.map(pg => pg.annotations.filter(a => a.type === 'redact' && !a.applied).length));

  // ---- Find from the Redact panel
  await p.evaluate(() => { state.activePanel = 'redact'; renderToolPanel(); });
  await p.waitForSelector('#fr-q');
  assert.ok(await p.$('#btn-apply-redactions'), 'the Redact panel keeps its own buttons below');
  await p.fill('#fr-q', '4315 XXXX XXXX 1000');
  await tap('#fr-go');
  await p.waitForSelector('#fr-burn', { timeout: 20000 });
  assert.match(await p.textContent('#fr-out'), /3 matches on 3 page\(s\)/);
  assert.deepStrictEqual(await marks(), [1, 2, 1, 0], 'page 2 gets a box per piece');
  // each box sits over the number (page 1: the line at y=750 of 842 → about 11% from the top)
  const box = await p.evaluate(() => getActiveDoc().pages[0].annotations.find(a => a.type === 'redact'));
  assert.ok(box.y > 8 && box.y < 12 && box.x > 15 && box.x < 30 && box.w > 18 && box.w < 30, JSON.stringify(box));
  // untick → its box goes; tick → it's back
  await p.$eval('[data-hit="0"]', el => el.click());
  assert.deepStrictEqual(await marks(), [0, 2, 1, 0]);
  assert.match(await p.textContent('#fr-burn'), /Redact all 2/);
  await p.$eval('[data-hit="0"]', el => el.click());
  assert.deepStrictEqual(await marks(), [1, 2, 1, 0]);
  console.log('ok - finds every place, split pieces too, and marks them to check');

  // ---- Presets: PAN, phone and e-mail as well
  await p.$eval('#fr-more', el => { el.open = true; });
  for (const id of ['pan', 'phone', 'email']) await p.$eval(`.fr-preset[value="${id}"]`, el => el.click());
  await tap('#fr-go');
  await p.waitForFunction(() => /6 matches/.test(document.getElementById('fr-out').textContent), null, { timeout: 20000 });
  console.log('ok - personal details presets');

  // ---- Highlight instead (then search again)
  await tap('#fr-hl');
  const hl = await p.evaluate(() => getActiveDoc().pages.map(pg => pg.annotations.filter(a => a.type === 'highlight').length));
  assert.deepStrictEqual(hl, [2, 2, 3, 0]);
  assert.deepStrictEqual(await marks(), [0, 0, 0, 0]);
  await p.evaluate(() => getActiveDoc().pages.forEach(pg => { pg.annotations = pg.annotations.filter(a => a.type !== 'highlight'); }));
  console.log('ok - highlight instead');

  // ---- Redact everywhere… from a text selection
  await p.evaluate(() => window.sdpdfFindRedact.open('  4315 XXXX\nXXXX 1000 '));
  await p.waitForFunction(() => document.getElementById('fr-q') && document.getElementById('fr-q').value === '4315 XXXX XXXX 1000' && /3 matches/.test(document.getElementById('fr-out').textContent), null, { timeout: 20000 });
  console.log('ok - redact everywhere from selected text');

  // ---- Burn: the number is gone from the PDF; page 4 keeps its text
  await tap('#fr-burn');
  await p.waitForSelector('#pl-red-ok');      // the app's own "Apply redaction?" step (it keeps a backup, with Undo)
  await tap('#pl-red-ok');
  await p.waitForFunction(() => getActiveDoc().pages.every(pg => !pg.annotations.some(a => a.type === 'redact')) && getActiveDoc().pages[0].id.startsWith('p-red'), null, { timeout: 30000 });
  const texts = await p.evaluate(async () => {
    const proxy = pdfJsRegistry[getActiveDoc().id];
    const out = [];
    for (let i = 1; i <= proxy.numPages; i++) out.push((await (await proxy.getPage(i)).getTextContent()).items.map(it => it.str).join(' '));
    return out;
  });
  assert.strictEqual(texts.length, 4);
  assert.ok(texts.every(tx => !/4315/.test(tx)), 'the number is nowhere in the PDF: ' + JSON.stringify(texts));
  assert.match(texts[3], /Nothing private on this page/);
  console.log('ok - burned in: the number is gone, other pages keep their text');

  assert.deepStrictEqual(errors, []);
  await browser.close();
  console.log('\nall find & redact checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
