/* Regression test: a file the Android app reads natively reaches the viewer over the
 * Trusted Web Activity message channel (see OpenFileTwaActivity.java and nativeFiles in
 * sd-pdf-plus.js). Chrome's real channel is replaced by a MessageChannel that speaks the same
 * protocol, so this runs in desktop Chromium:
 *   node tests/e2e/native-file-transfer.cjs        (serve the repo at http://localhost:8765 first,
 *                                                    e.g. `python3 -m http.server 8765`)
 * Set SDPDF_CDN_DIR to serve the CDN libraries from a local folder when offline.
 * Checks: a 1-piece PDF, a multi-piece PDF (> 160 KB pieces, as the app sends them), two files at
 * once, and a transfer with a missing piece, which must be reported and not opened. */
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const fs = require('fs'), path = require('path');
const CHUNK = 160 * 1024;

async function makePdf(pages, title) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`${title} page ${i + 1}`, { x: 50, y: 780, size: 24, font });
    // Incompressible filler so the file is big enough to need many pieces.
    const noise = Buffer.alloc(40 * 1024); for (let j = 0; j < noise.length; j++) noise[j] = (Math.random() * 256) | 0;
    p.drawText(noise.toString('base64').slice(0, 2000), { x: 10, y: 10, size: 1, font });
    if (pages > 1) doc.attach(noise, `filler${i}.bin`, { mimeType: 'application/octet-stream' });
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

function messagesFor(files, { dropPiece } = {}) {
  const out = [];
  files.forEach((f, i) => {
    const n = Math.max(1, Math.ceil(f.bytes.length / CHUNK));
    out.push({ t: 'file', i, name: f.name, mime: 'application/pdf', size: f.bytes.length, n });
    for (let k = 0; k < n; k++) {
      if (dropPiece && dropPiece.i === i && dropPiece.k === k) continue;
      out.push({ t: 'chunk', i, k, d: f.bytes.subarray(k * CHUNK, (k + 1) * CHUNK).toString('base64') });
    }
  });
  out.push({ t: 'done', count: files.length });
  return out.map(m => JSON.stringify(m));
}

async function openPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, serviceWorkers: 'block' });
  const cdn = process.env.SDPDF_CDN_DIR;
  if (cdn) {
    const MAP = [
      [/cdnjs\.cloudflare\.com\/ajax\/libs\/pdf\.js\/3\.11\.174\/(.*)$/, m => `${cdn}/pdfjs-dist-3.11.174/package/build/${m[1]}`],
      [/cdn\.jsdelivr\.net\/npm\/pdf-lib@1\.17\.1\/(.*)$/, m => `${cdn}/pdf-lib-1.17.1/package/${m[1]}`],
      [/unpkg\.com\/lucide@0\.460\.0\/(.*)$/, m => `${cdn}/lucide-0.460.0/package/${m[1]}`],
      [/cdn\.jsdelivr\.net\/npm\/tesseract\.js@5\.1\.1\/(.*)$/, m => `${cdn}/tesseract.js-5.1.1/package/${m[1]}`],
    ];
    await ctx.route(/^https?:\/\/(?!localhost)/, async (route) => {
      const u = route.request().url();
      if (/cdn\.tailwindcss\.com/.test(u)) return route.fulfill({ contentType: 'application/javascript', body: 'window.tailwind={config:{}};' });
      for (const [re, f] of MAP) { const m = u.match(re); if (m && fs.existsSync(f(m))) return route.fulfill({ body: fs.readFileSync(f(m)), contentType: 'application/javascript' }); }
      return route.fulfill({ status: 404, body: '' });
    });
  }
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://localhost:8765/?nativefile=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.pdfjsLib && window.sdpdfNativeFiles, null, { timeout: 30000 });
  return { ctx, page, errors };
}

// Plays the app's side: sends hello with the port, waits for "ready", sends the messages, returns
// what the page answered at the end.
async function transfer(page, msgs) {
  return page.evaluate(async (msgs) => {
    const ch = new MessageChannel();
    const replies = [];
    const answered = new Promise((resolve) => {
      ch.port1.onmessage = (e) => {
        const m = JSON.parse(e.data); replies.push(m);
        if (m.t === 'ready') msgs.forEach(s => ch.port1.postMessage(s));
        if (m.t === 'ok' || m.t === 'error') resolve();
      };
    });
    window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ t: 'hello' }), origin: location.origin, ports: [ch.port2] }));
    await Promise.race([answered, new Promise(r => setTimeout(r, 30000))]);
    return replies;
  }, msgs);
}

const docNames = (page) => page.evaluate(() => state.docs.map(d => d.name));

(async () => {
  const browser = await chromium.launch();
  const results = []; const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
  const small = await makePdf(1, 'Small'), big = await makePdf(30, 'Big');
  console.log(`test files: small ${small.length} B, big ${big.length} B (${Math.ceil(big.length / CHUNK)} pieces)`);

  { const { ctx, page, errors } = await openPage(browser);
    check('nativefile=1 is removed from the address', !(await page.evaluate(() => location.search)).includes('nativefile'));
    const r = await transfer(page, messagesFor([{ name: 'WhatsApp small.pdf', bytes: small }]));
    await page.waitForFunction(() => state.docs.some(d => d.name === 'WhatsApp small.pdf'), null, { timeout: 30000 }).catch(() => {});
    check('one-piece PDF opens', (await docNames(page)).includes('WhatsApp small.pdf'), JSON.stringify(r.map(m => m.t)));
    check('page answers ok', r.some(m => m.t === 'ok' && m.count === 1));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close(); }

  { const { ctx, page } = await openPage(browser);
    const r = await transfer(page, messagesFor([{ name: 'Big report.pdf', bytes: big }]));
    await page.waitForFunction(() => state.docs.some(d => d.name === 'Big report.pdf'), null, { timeout: 60000 }).catch(() => {});
    const pages = await page.evaluate(() => { const d = state.docs.find(d => d.name === 'Big report.pdf'); return d ? d.pages.length : 0; });
    check('multi-piece PDF opens with all pages', pages === 30, `pages ${pages}, reply ${JSON.stringify(r.slice(-1))}`);
    await ctx.close(); }

  { const { ctx, page } = await openPage(browser);
    await transfer(page, messagesFor([{ name: 'A.pdf', bytes: small }, { name: 'B.pdf', bytes: small }]));
    await page.waitForFunction(() => ['A.pdf', 'B.pdf'].every(n => state.docs.some(d => d.name === n)), null, { timeout: 30000 }).catch(() => {});
    const names = await docNames(page);
    check('two files at once both open', names.includes('A.pdf') && names.includes('B.pdf'), names.join(', '));
    await ctx.close(); }

  { const { ctx, page } = await openPage(browser);
    const r = await transfer(page, messagesFor([{ name: 'Broken.pdf', bytes: big }], { dropPiece: { i: 0, k: 3 } }));
    await page.waitForTimeout(1500);
    check('missing piece is reported, not opened', r.some(m => m.t === 'error') && !(await docNames(page)).includes('Broken.pdf'), JSON.stringify(r.slice(-1)));
    await ctx.close(); }

  await browser.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
