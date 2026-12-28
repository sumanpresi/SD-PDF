/* Regression test for Combine PDFs (sd-pdf-core.js, 'combine' panel).
 * Checks: files added from the panel are ticked, numbered and joined in the order they were picked;
 * the user's open PDF comes first; unticking and ticking changes the order; a filled form keeps its
 * values; a PDF saved in an earlier visit but not read back yet is joined with its real pages; a
 * saved PDF whose data is gone gives an error naming it, not a file with wrong pages.
 *   node tests/e2e/combine-pdfs.cjs   (repo served at http://localhost:8765) */
const { chromium } = require('playwright');

async function open(browser, viewport) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const p = await ctx.newPage(); p.setDefaultTimeout(8000);
  await p.goto('http://localhost:8765/', { waitUntil: 'load' });
  await ready(p);
  return { ctx, p };
}
async function ready(p) {
  await p.waitForFunction(() => window.pdfjsLib && window.PDFLib && window.sdpdfOpenTool && typeof getActiveDoc === 'function' && getActiveDoc(), null, { timeout: 30000 });
  await p.waitForTimeout(1200);
}
async function pdf(p, name, n, form) {
  const bytes = await p.evaluate(async ([name, n, form]) => {
    const d = await PDFLib.PDFDocument.create();
    for (let i = 1; i <= n; i++) d.addPage([595, 842]).drawText(`${name} ${i}`, { x: 50, y: 700 });
    if (form) { const f = d.getForm().createTextField('who'); f.addToPage(d.getPage(0), { x: 50, y: 600, width: 200, height: 24 }); }
    return Array.from(await d.save());
  }, [name, n, form]);
  return { name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) };
}
const add = async (p, files) => {
  const n = await p.evaluate(() => state.docs.length);
  await p.setInputFiles('#file-merge-input', files);
  await p.waitForFunction((n) => state.docs.length === n, n + files.length);
  await p.waitForTimeout(500);
};
const combine = async (p) => {
  await p.click('#btn-merge-execute');
  await p.waitForFunction(() => /^Combined_/.test(getActiveDoc().name));
  await p.waitForTimeout(300);
  return p.evaluate(async () => {
    const d = await pdfjsLib.getDocument({ data: rawBytesRegistry[getActiveDoc().id].slice(0) }).promise, out = [];
    for (let i = 1; i <= d.numPages; i++) out.push((await (await d.getPage(i)).getTextContent()).items.map(x => x.str).join(' ').trim());
    return out;
  });
};
const order = (p) => p.evaluate(() => [...document.querySelectorAll('[data-merge-pos]')].filter(e => e.textContent).map(e => e.textContent + ':' + state.docs.find(d => d.id === e.dataset.mergePos).name).join(' '));

(async () => {
  const browser = await chromium.launch(); let fails = 0;
  const check = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`)); };

  await Promise.all([['desktop', { width: 1366, height: 800 }], ['phone', { width: 412, height: 860 }]].map(async ([label, viewport]) => {
    const { ctx, p } = await open(browser, viewport);
    await p.evaluate(() => { state.view = 'home'; renderAll(); });
    await p.click('[data-home-tool="combine"]');
    await add(p, [await pdf(p, 'Alpha', 2), await pdf(p, 'Beta', 1)]);
    check(`${label}: added files are ticked in the order picked`, await order(p), '1:Alpha.pdf 2:Beta.pdf');
    check(`${label}: Combine joins them in that order`, await combine(p), ['Alpha 1', 'Alpha 2', 'Beta 1']);
    check(`${label}: panel ${label === 'phone' ? 'closes to show the result' : 'stays open'}`, await p.evaluate(() => state.activePanel), label === 'phone' ? null : 'combine');
    await ctx.close();
  }).concat([(async () => {
    const { ctx, p } = await open(browser, { width: 1366, height: 800 });
    await p.setInputFiles('#file-open-input', await pdf(p, 'Mine', 1, true));
    await p.waitForFunction(() => getActiveDoc().name === 'Mine.pdf' && getActiveDoc().acroFormFields.length);
    await p.evaluate(() => { state.formValues[getActiveDoc().id] = { who: 'Filled in' }; sdpdfOpenTool('combine'); });
    await add(p, [await pdf(p, 'Beta', 1)]);
    check('the open PDF comes first', await order(p), '1:Mine.pdf 2:Beta.pdf');
    await p.click('label:has-text("Mine.pdf")'); await p.click('label:has-text("Mine.pdf")');
    const text = await combine(p);
    check('ticking again moves a file to the end', text.map(t => t.split(' ')[0]), ['Beta', 'Mine']);
    check('filled form value is kept', /Filled in/.test(text[1]), true);

    // Next visit: the saved PDFs have not been read back from the device yet
    await p.waitForTimeout(1500);
    await p.reload(); await ready(p);
    const forget = () => p.evaluate(() => {
      for (const d of state.docs) { delete rawBytesRegistry[d.id]; delete pdfJsRegistry[d.id]; delete savedPdfLoads[d.id]; }
      state.activeDocId = state.docs.find(d => d.name === 'Mine.pdf').id; sdpdfOpenTool('combine');
    });
    await forget();
    await p.click('#merge-doc-checks label:has-text("Beta.pdf")');
    check('saved PDFs are read back before joining', (await combine(p)).map(t => t.split(' ')[0]), ['Mine', 'Beta']);

    await forget();
    await p.evaluate(async () => { await idbPut(IDB_PDF_STORE, state.docs.find(d => d.name === 'Beta.pdf').id, new Uint8Array(0)); });
    await p.click('#merge-doc-checks label:has-text("Beta.pdf")');
    const n = await p.evaluate(() => state.docs.length);
    await p.click('#btn-merge-execute');
    await p.waitForSelector('#toast-container :text("Could not read Beta.pdf")');
    check('missing saved PDF: named in the error, nothing built', await p.evaluate(() => state.docs.length), n);
    await ctx.close();
  })()]));

  await browser.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
