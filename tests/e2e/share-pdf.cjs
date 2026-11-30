/* Regression test for "Share PDF" in the Export & Share dialog (index.html, btn-share-top).
 * Desktop Chromium has no Android share sheet, so navigator.share/canShare are replaced with a
 * recorder that behaves like Chrome on Android. Checks: the button appears, waits until the PDF
 * is built, hands over one application/pdf file with the document's name, and a browser without
 * file sharing still gets the download button and an explanation.
 *   node tests/e2e/share-pdf.cjs   (repo served at http://localhost:8765; SDPDF_CDN_DIR as in
 *                                   native-file-transfer.cjs when offline) */
const { chromium } = require('playwright');
const fs = require('fs');

async function page(browser, withShare) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, serviceWorkers: 'block' });
  const cdn = process.env.SDPDF_CDN_DIR;
  if (cdn) await ctx.route(/^https?:\/\/(?!localhost)/, (route) => {
    const u = route.request().url();
    if (/cdn\.tailwindcss\.com/.test(u)) return route.fulfill({ contentType: 'application/javascript', body: 'window.tailwind={config:{}};' });
    const map = [[/pdf\.js\/3\.11\.174\/(.*)$/, m => `${cdn}/pdfjs-dist-3.11.174/package/build/${m[1]}`], [/pdf-lib@1\.17\.1\/(.*)$/, m => `${cdn}/pdf-lib-1.17.1/package/${m[1]}`], [/lucide@0\.460\.0\/(.*)$/, m => `${cdn}/lucide-0.460.0/package/${m[1]}`]];
    for (const [re, f] of map) { const m = u.match(re); if (m && fs.existsSync(f(m))) return route.fulfill({ body: fs.readFileSync(f(m)), contentType: 'application/javascript' }); }
    return route.fulfill({ status: 404, body: '' });
  });
  if (withShare) await ctx.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = (d) => !!(d && d.files && d.files.every(f => f.type === 'application/pdf'));
    navigator.share = async (d) => { window.__shared.push({ n: d.files.length, name: d.files[0].name, type: d.files[0].type, size: d.files[0].size, head: await d.files[0].slice(0, 5).text() }); };
  });
  else await ctx.addInitScript(() => { try { delete Navigator.prototype.share; delete Navigator.prototype.canShare; } catch (e) {} navigator.share = undefined; navigator.canShare = undefined; });
  const p = await ctx.newPage();
  await p.goto('http://localhost:8765/', { waitUntil: 'load' });
  await p.waitForFunction(() => window.pdfjsLib && window.PDFLib && typeof getActiveDoc === 'function' && getActiveDoc() && getActiveDoc().pages.length, null, { timeout: 30000 });
  await p.evaluate(() => { state.view = 'reader'; renderAll(); });
  return { ctx, p };
}

(async () => {
  const browser = await chromium.launch(); let fails = 0;
  const check = (n, ok, d) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };

  { const { ctx, p } = await page(browser, true);
    await p.click('#btn-share-top');
    await p.waitForSelector('#btn-share-send');
    await p.waitForFunction(() => !document.getElementById('btn-share-send').disabled, null, { timeout: 30000 });
    await p.click('#btn-share-send');
    await p.waitForFunction(() => window.__shared.length > 0, null, { timeout: 10000 }).catch(() => {});
    const s = await p.evaluate(() => window.__shared[0]);
    const doc = await p.evaluate(() => getActiveDoc().name.replace(/\.pdf$/i, '') + '.pdf');
    check('Share PDF hands one real PDF to the share sheet', s && s.n === 1 && s.type === 'application/pdf' && s.head === '%PDF-' && s.size > 500 && s.name === doc, JSON.stringify(s));
    check('dialog closes after sharing', await p.evaluate(() => document.getElementById('app-modal-backdrop').classList.contains('hidden')));
    await ctx.close(); }

  { const { ctx, p } = await page(browser, false);
    await p.click('#btn-share-top');
    await p.waitForSelector('#btn-share-download');
    check('without file sharing: no Share button, download kept, reason shown', !(await p.$('#btn-share-send')) && /not available in this browser/.test(await p.textContent('body')));
    await ctx.close(); }

  await browser.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
