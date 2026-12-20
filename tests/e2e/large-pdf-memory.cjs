/* Regression test for the large-PDF crash on the Galaxy Z Fold: drawn pages must not pile up in
 * memory while scrolling, every page must stay under the size cap, pages let go must be drawn again
 * when scrolled back to, and the floating tools must not cover the page after folding/unfolding.
 *   node tests/e2e/large-pdf-memory.cjs     (serve the repo at http://localhost:8765 first,
 *                                             e.g. `python3 -m http.server 8765`)
 * Emulates the Fold's inner screen (841 x 750 CSS px at 2.625x). The file is opened the way the
 * Android app sends it (see native-file-transfer.cjs). */
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const CHUNK = 160 * 1024;

async function makePdf(pages, size) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage(size);
    p.drawText(`Survey sheet ${i + 1}`, { x: 50, y: size[1] - 80, size: 28, font });
  }
  return Buffer.from(await doc.save());
}

async function openOnFold(browser, bytes, name) {
  const ctx = await browser.newContext({ viewport: { width: 841, height: 750 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('crash', () => errors.push('renderer crashed'));
  await page.goto('http://localhost:8765/?nativefile=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.pdfjsLib && window.sdpdfNativeFiles && window.sdpdfCanvasBudget, null, { timeout: 30000 });
  const n = Math.max(1, Math.ceil(bytes.length / CHUNK));
  const msgs = [JSON.stringify({ t: 'file', i: 0, name, mime: 'application/pdf', size: bytes.length, n })];
  for (let k = 0; k < n; k++) msgs.push(JSON.stringify({ t: 'chunk', i: 0, k, d: bytes.subarray(k * CHUNK, (k + 1) * CHUNK).toString('base64') }));
  msgs.push(JSON.stringify({ t: 'done', count: 1 }));
  await page.evaluate((msgs) => new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'ready') msgs.forEach(s => ch.port1.postMessage(s)); if (m.t === 'ok' || m.t === 'error') resolve(); };
    window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'hello' }), origin: location.origin, ports: [ch.port2] }));
  }), msgs);
  await page.waitForFunction((name) => state.docs.some(d => d.name === name) && document.querySelector('#pdf-viewport canvas'), name, { timeout: 60000 });
  await page.waitForTimeout(1500);
  return { ctx, page, errors };
}

const drawn = (page) => page.evaluate(() => {
  let px = 0, biggest = 0, n = 0;
  document.querySelectorAll('#pdf-pages-container canvas').forEach(c => { const a = c.width * c.height; px += a; biggest = Math.max(biggest, a); if (a) n++; });
  return { px, biggest, n };
});

(async () => {
  const browser = await chromium.launch();
  const results = []; const check = (name, ok, detail) => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };

  { // 60 A4 pages: scroll to the end
    const { ctx, page, errors } = await openOnFold(browser, await makePdf(60, [595, 842]), 'Long report.pdf');
    const { MAX_PAGE_PIXELS, DRAWN_PAGES_BUDGET } = await page.evaluate(() => window.sdpdfCanvasBudget);
    let peak = 0, biggest = 0;
    const H = await page.evaluate(() => document.getElementById('pdf-viewport').scrollHeight);
    for (let y = 0; y < H; y += 700) {
      await page.evaluate((y) => document.getElementById('pdf-viewport').scrollTo(0, y), y);
      await page.waitForTimeout(350);
      const d = await drawn(page); peak = Math.max(peak, d.px); biggest = Math.max(biggest, d.biggest);
    }
    await page.waitForTimeout(1200);
    const settled = await drawn(page);
    check('every page is under the size cap', biggest <= MAX_PAGE_PIXELS, `${(biggest / 1e6).toFixed(1)} MP`);
    // what is on screen and one screen around it is never let go, so allow a little over while scrolling
    check('drawn pages stay within the memory budget', settled.px <= DRAWN_PAGES_BUDGET * 1.25, `${(settled.px / 1e6).toFixed(1)} MP of ${(DRAWN_PAGES_BUDGET / 1e6).toFixed(0)} MP (peak ${(peak / 1e6).toFixed(1)})`);
    await page.evaluate(() => document.getElementById('pdf-viewport').scrollTo(0, 0));
    await page.waitForFunction(() => { const c = document.querySelector('[data-page-index="0"] canvas'); return c && c.width > 0; }, null, { timeout: 15000 }).catch(() => {});
    const first = await page.evaluate(() => { const c = document.querySelector('[data-page-index="0"] canvas'); return c ? c.width : 0; });
    check('page 1 is drawn again after scrolling back', first > 0, `width ${first}`);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  { // A0 map sheets: one page alone used to be a 60+ MB picture
    const { ctx, page } = await openOnFold(browser, await makePdf(4, [2384, 3370]), 'A0 maps.pdf');
    const { MAX_PAGE_PIXELS } = await page.evaluate(() => window.sdpdfCanvasBudget);
    const d = await drawn(page);
    check('A0 page is capped', d.biggest > 0 && d.biggest <= MAX_PAGE_PIXELS, `${(d.biggest / 1e6).toFixed(1)} MP`);
    await ctx.close();
  }

  { // fold, unfold: the quick tools must not cover the page
    const { ctx, page } = await openOnFold(browser, await makePdf(3, [595, 842]), 'Fold.pdf');
    const overlap = () => page.evaluate(() => { const b = document.getElementById('floating-quick-tools').getBoundingClientRect(), c = document.querySelector('.pdf-page-card').getBoundingClientRect(); return b.right > c.left + 1 && b.left < c.left + 40 ? Math.round(b.right - c.left) : 0; });
    check('unfolded: tools beside the page', (await overlap()) === 0);
    await page.setViewportSize({ width: 412, height: 900 }); await page.waitForTimeout(1200);
    check('folded: tools clear of the page start', (await overlap()) === 0);
    await page.setViewportSize({ width: 841, height: 750 }); await page.waitForTimeout(1500);
    check('unfolded again: tools beside the page', (await overlap()) === 0, `overlap ${await overlap()} px`);
    await ctx.close();
  }

  await browser.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
