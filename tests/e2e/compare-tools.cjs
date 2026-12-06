/* Browser test for Compare PDFs, PDF to Markdown and Search All Open PDFs (sd-pdf-compare.js).
 * Makes two small real PDFs (the second has one word changed and one page added), opens both,
 * then uses each tool the way a person would.
 *   node tests/e2e/compare-tools.cjs   (SDPDF_CDN_DIR as in native-file-transfer.cjs when offline;
 *                                        CHROME_PATH optional). Without SDPDF_URL the repo's own
 *                                        files are served to the page by the test itself. */
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ROOT = path.resolve(__dirname, '../..');
const URL0 = process.env.SDPDF_URL || 'http://localhost:8765/';
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.json': 'application/json' };

async function makePdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const p = doc.addPage([595, 842]);
    let y = 780;
    for (const [size, text] of lines) { p.drawText(text, { x: 50, y, size, font }); y -= size * 1.8; }
  }
  return Buffer.from(await doc.save());
}

(async () => {
  const old = await makePdf([
    [[24, 'Survey Report'], [11, 'The sample was collected in 2019 near Ranchi.'], [11, '• Granite outcrops'], [11, '• Quartz veins']],
    [[16, 'Results'], [11, 'Gold values were low in the northern block.']],
  ]);
  const neu = await makePdf([
    [[24, 'Survey Report'], [11, 'The sample was collected in 2021 near Ranchi.'], [11, '• Granite outcrops'], [11, '• Quartz veins']],
    [[16, 'Appendix'], [11, 'Drill hole DH-7 core recovery was 92 percent.']],
    [[16, 'Results'], [11, 'Gold values were low in the northern block.']],
  ]);
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const ctx = await browser.newContext({ viewport: { width: 904, height: 1000 }, serviceWorkers: 'block', acceptDownloads: true });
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
  // Pressed through the page: without the Tailwind stylesheet (offline runs) panels can overlap.
  const tap = (sel) => p.$eval(sel, el => el.click());
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(URL0, { waitUntil: 'load' });
  await p.waitForFunction(() => window.pdfjsLib && window.PDFLib && typeof getActiveDoc === 'function' && window.sdpdfOpenFiles && window.sdpdfTools().some(t => t.id === 'compare'), null, { timeout: 30000 });
  await p.evaluate(async ([a, b]) => {
    const f = (b64, name) => new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], name, { type: 'application/pdf' });
    await window.sdpdfOpenFiles([f(a, 'Report v1.pdf')]);
    await window.sdpdfOpenFiles([f(b, 'Report v2.pdf')]);
  }, [old.toString('base64'), neu.toString('base64')]);
  await p.waitForFunction(() => state.docs.filter(d => /Report v/.test(d.name)).length === 2 && getActiveDoc().name === 'Report v2.pdf');

  // ---- Compare
  await p.evaluate(() => window.sdpdfOpenTool('compare'));
  await p.selectOption('#pl-cmp-a', { label: 'Report v1.pdf (2p)' });
  await p.selectOption('#pl-cmp-b', { label: 'Report v2.pdf (3p)' });
  await tap('#pl-cmp-run');
  await p.waitForSelector('#pl-cmp-save', { timeout: 20000 });
  const out = await p.textContent('#pl-cmp-out');
  assert.match(out, /1 page\(s\) changed · 1 added · 0 removed/);
  assert.match(out, /Page 2 added/);
  assert.strictEqual(await p.textContent('#pl-cmp-out .pl-cmp-page .pl-cmp-del'), '2019');
  assert.strictEqual((await p.$$eval('#pl-cmp-out .pl-cmp-page .pl-cmp-ins', els => els.map(e => e.textContent)))[0], '2021');
  const [dl] = await Promise.all([p.waitForEvent('download'), tap('#pl-cmp-save')]);
  assert.strictEqual(dl.suggestedFilename(), 'Comparison - Report v1 vs Report v2.md');
  // "Open" goes to the changed page of the newer version.
  await tap('#pl-cmp-out [data-go][data-pg="1"]');
  await p.waitForFunction(() => state.currentPage === 1);
  console.log('ok - compare');

  // ---- Markdown
  await p.evaluate(() => window.sdpdfOpenTool('markdown'));
  await tap('#pl-md-run');
  await p.waitForSelector('#pl-md-text', { timeout: 20000 });
  const md = await p.textContent('#pl-md-text');
  assert.match(md, /^# Survey Report\n\nThe sample was collected in 2021 near Ranchi\.\n\n- Granite outcrops\n- Quartz veins\n/);
  assert.match(md, /## Appendix/);
  assert.match(await p.textContent('#pl-md-out'), /guessed from the size of the text/);
  const [dl2] = await Promise.all([p.waitForEvent('download'), tap('#pl-md-dl')]);
  assert.strictEqual(dl2.suggestedFilename(), 'Report v2.md');
  console.log('ok - markdown');

  // ---- Search all open PDFs
  await p.evaluate(() => window.sdpdfOpenTool('searchall'));
  await p.fill('#pl-sa-q', 'gold');
  await p.waitForFunction(() => /match/.test(document.getElementById('pl-sa-out').textContent) && !/Searching/.test(document.getElementById('pl-sa-out').textContent), null, { timeout: 20000 });
  const hits = await p.$$eval('#pl-sa-out [data-go]', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  assert.strictEqual(hits.length, 2, hits.join('\n'));
  assert.ok(hits.every(h => /^p\.(2|3) …Results Gold values/.test(h)), hits.join('\n'));
  await tap('#pl-sa-out [data-go]');
  await p.waitForFunction(() => getActiveDoc().name === 'Report v1.pdf' && state.currentPage === 1);
  console.log('ok - search all');

  // Tool search finds the new tools by plain words.
  assert.ok(await p.evaluate(() => window.sdpdfToolSearch.rank('compare two versions').includes('compare')));
  assert.deepStrictEqual(errors, []);
  await p.screenshot({ path: process.env.SHOT || '/tmp/sdpdf-searchall.png' });
  await browser.close();
  console.log('all passed');
})().catch(e => { console.error(e); process.exit(1); });
