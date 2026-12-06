/* SD-PDF — Compare PDFs, PDF to Markdown, Search all open PDFs.
 *
 * Compare: the text of two open documents, page by page. Pages are first matched (a page added or
 * removed in one document does not make every later page look different), then the words of each
 * pair are compared. Only text is compared: pictures, layout and colours are not, and a page with
 * no text (a scan that was not run through Recognize Text) is listed as "not compared".
 *
 * PDF to Markdown: headings (from text size), paragraphs and lists, with a preview. Headings are
 * guessed from the size of the text, and tables come out as plain lines; both are said in the
 * preview, so nothing is presented as more exact than it is.
 *
 * Search all open PDFs: one search over every open tab, with the page of each match.
 *
 * Everything runs on this device; nothing is uploaded. The pure functions at the top are also
 * loaded by the tests in Node (module.exports).
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- pure functions (tested)

  const words = (s) => String(s || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const norm = (w, o) => {
    let x = w;
    if (o && o.ignoreCase) x = x.toLowerCase();
    if (o && o.ignorePunct) x = x.replace(/[^\p{L}\p{N}]+/gu, '');
    return x;
  };

  /** Myers' diff of two word lists: [{op:'=', a:[...]}, {op:'-', a:[...]}, {op:'+', a:[...]}]. */
  function diffWords(A, B, o) {
    const a = A.map(w => norm(w, o)), b = B.map(w => norm(w, o));
    const n = a.length, m = b.length, max = n + m;
    if (!n && !m) return [];
    const off = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace = [];
    let found = false;
    // Memory grows with (differences × length): past about 32 MB, a page this different is shown
    // as replaced as a whole instead.
    const limit = Math.max(200, Math.floor(8e6 / (2 * max + 3)));
    for (let d = 0; d <= max && !found; d++) {
      if (d > limit) return [{ op: '-', a: A.slice() }, { op: '+', a: B.slice() }].filter(p => p.a.length);
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { found = true; break; }
      }
    }
    trace.push(v.slice());
    // Walk back through the trace.
    const ops = [];
    let x = n, y = m;
    for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
      const vv = trace[d], k = x - y;
      const prevK = (k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1])) ? k + 1 : k - 1;
      const px = vv[off + prevK], py = px - prevK;
      while (x > px && y > py) { ops.push(['=', A[x - 1]]); x--; y--; }
      if (d === 0) break;
      if (x === px) { ops.push(['+', B[y - 1]]); y--; } else { ops.push(['-', A[x - 1]]); x--; }
    }
    while (x > 0 && y > 0) { ops.push(['=', A[x - 1]]); x--; y--; }
    while (x > 0) { ops.push(['-', A[x - 1]]); x--; }
    while (y > 0) { ops.push(['+', B[y - 1]]); y--; }
    ops.reverse();
    const out = [];
    for (const [op, w] of ops) {
      const last = out[out.length - 1];
      if (last && last.op === op) last.a.push(w); else out.push({ op, a: [w] });
    }
    return out;
  }

  /** How alike two pages are (0–1), by the words they share. */
  function similarity(a, b) {
    const A = new Set(a), B = new Set(b);
    if (!A.size && !B.size) return 1;
    let both = 0;
    for (const w of A) if (B.has(w)) both++;
    return both / (A.size + B.size - both);
  }

  /**
   * Pairs the pages of two documents: [{a: index|null, b: index|null}], in order. Pages that are
   * alike (similarity ≥ 0.5) are matched in order; the pages between two matches are paired up
   * as "changed", and any left over are "added" (b only) or "removed" (a only).
   */
  function alignPages(pa, pb) {
    const n = pa.length, m = pb.length;
    const sets = (pages) => pages.map(p => words(p).map(w => w.toLowerCase()));
    const wa = sets(pa), wb = sets(pb);
    const like = (i, j) => similarity(wa[i], wb[j]) >= 0.5;
    // Longest chain of alike pages (dynamic programming over pages).
    const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i][j] = like(i, j) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    const anchors = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (like(i, j) && L[i][j] === L[i + 1][j + 1] + 1) { anchors.push([i, j]); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
    }
    anchors.push([n, m]);
    const out = [];
    let ai = 0, bj = 0;
    for (const [x, y] of anchors) {
      const ra = x - ai, rb = y - bj, both = Math.min(ra, rb);
      for (let k = 0; k < both; k++) out.push({ a: ai + k, b: bj + k });
      for (let k = both; k < ra; k++) out.push({ a: ai + k, b: null });
      for (let k = both; k < rb; k++) out.push({ a: null, b: bj + k });
      if (x < n && y < m) out.push({ a: x, b: y });
      ai = x + 1; bj = y + 1;
    }
    return out;
  }

  /**
   * Compares two documents' page texts. Pages with no text (null or "") are "notext": they cannot
   * be compared until the scan's text is recognised.
   */
  function compareDocs(pagesA, pagesB, o) {
    const pairs = alignPages(pagesA.map(t => t || ''), pagesB.map(t => t || ''));
    let added = 0, removed = 0, changedPages = 0;
    const rows = pairs.map(({ a, b }) => {
      const ta = a == null ? null : pagesA[a], tb = b == null ? null : pagesB[b];
      if (a == null) return { a, b, status: 'added', words: words(tb).length };
      if (b == null) return { a, b, status: 'removed', words: words(ta).length };
      if (!String(ta || '').trim() || !String(tb || '').trim()) {
        return { a, b, status: String(ta || '').trim() || String(tb || '').trim() ? 'notext' : 'same' };
      }
      const parts = diffWords(words(ta), words(tb), o);
      const add = parts.filter(p => p.op === '+').reduce((s, p) => s + p.a.length, 0);
      const del = parts.filter(p => p.op === '-').reduce((s, p) => s + p.a.length, 0);
      added += add; removed += del;
      if (add || del) changedPages++;
      return { a, b, status: add || del ? 'changed' : 'same', parts, add, del };
    });
    const pagesAdded = rows.filter(r => r.status === 'added').length;
    const pagesRemoved = rows.filter(r => r.status === 'removed').length;
    const noText = rows.filter(r => r.status === 'notext').length;
    return { rows, summary: { changedPages, pagesAdded, pagesRemoved, noText, wordsAdded: added, wordsRemoved: removed } };
  }

  /**
   * Text lines of one page (from pdf.js text items) into Markdown blocks. Heading level from the
   * size of the text compared with the page's usual size; "uncertain" marks guesses.
   */
  function linesToBlocks(lines, bodySize) {
    const med = bodySize || bodyTextSize(lines);
    const blocks = [];
    let para = null, prevY = null;
    for (const l of lines) {
      const t = String(l.text).replace(/\s+/g, ' ').trim();
      if (!t) continue;
      const r = l.h / med, gap = prevY == null ? 0 : Math.abs(prevY - l.y);
      prevY = l.y;
      if (r >= 1.25 && t.length < 140) {
        const level = r >= 1.8 ? 1 : r >= 1.45 ? 2 : 3;
        blocks.push({ type: 'h', level, text: t });
        para = null;
        continue;
      }
      const bullet = t.match(/^([•▪●◦‣\-–*])\s+(.*)$/), num = t.match(/^(\d{1,3})[.)]\s+(.*)$/);
      if (bullet) { para = { type: 'li', text: bullet[2] }; blocks.push(para); continue; }
      if (num) { para = { type: 'oli', n: +num[1], text: num[2] }; blocks.push(para); continue; }
      // Many short pieces spread across the line: probably a table row.
      if ((l.cells || 0) >= 3) { para = null; blocks.push({ type: 'row', cells: l.cellTexts || [t] }); continue; }
      if (!para || para.type === 'h' || gap > med * 1.9) { para = { type: 'p', text: t }; blocks.push(para); continue; }
      para.text = para.text.endsWith('-') ? para.text.slice(0, -1) + t : para.text + ' ' + t;
    }
    return blocks;
  }

  /**
   * The usual text size: the size most of the characters are in (a page with a big title and one
   * short line would otherwise take the title as normal text). Pass every line of the document.
   */
  function bodyTextSize(lines) {
    const by = new Map();
    for (const l of lines) {
      if (!l.h) continue;
      const k = Math.round(l.h * 2) / 2;
      by.set(k, (by.get(k) || 0) + String(l.text || '').length);
    }
    let best = 10, most = -1;
    for (const [h, n] of by) if (n > most || (n === most && h < best)) { best = h; most = n; }
    return best;
  }

  const mdEscape = (s) => String(s).replace(/([\\`*_[\]#<>|])/g, '\\$1');

  /** Markdown for pages of blocks: [{page, blocks}] → { md, notes } */
  function blocksToMarkdown(pages, o) {
    const out = [], notes = { noText: [], tables: 0, headings: 0 };
    for (const pg of pages) {
      if (o && o.pageMarks) out.push(`<!-- page ${pg.page + 1} -->`);
      if (!pg.blocks.length) { notes.noText.push(pg.page + 1); continue; }
      let inTable = false;
      for (const b of pg.blocks) {
        if (b.type !== 'row' && inTable) { inTable = false; out.push(''); }
        if (b.type === 'h') { notes.headings++; out.push(`${'#'.repeat(b.level)} ${mdEscape(b.text)}`, ''); }
        else if (b.type === 'li') out.push(`- ${mdEscape(b.text)}`);
        else if (b.type === 'oli') out.push(`${b.n}. ${mdEscape(b.text)}`);
        else if (b.type === 'row') {
          const cells = b.cells.map(c => mdEscape(c).replace(/\n/g, ' '));
          if (!inTable) { notes.tables++; out.push(`| ${cells.join(' | ')} |`, `| ${cells.map(() => '---').join(' | ')} |`); inTable = true; }
          else out.push(`| ${cells.join(' | ')} |`);
        } else out.push(mdEscape(b.text), '');
      }
      out.push('');
    }
    const md = out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
    return { md, notes };
  }

  /** Finds every match of a query in page texts: [{page, index, snippet:[before, match, after]}]. */
  function findInPages(pages, query, o) {
    const q = String(query || '').trim();
    if (!q) return [];
    const flags = o && o.matchCase ? 'g' : 'gi';
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(o && o.wholeWord ? `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])` : esc, flags + 'u');
    const out = [];
    pages.forEach((t, page) => {
      const s = String(t || '').replace(/\s+/g, ' ');
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s))) {
        const at = m.index;
        out.push({ page, index: at, snippet: [s.slice(Math.max(0, at - 60), at), m[0], s.slice(at + m[0].length, at + m[0].length + 60)] });
        if (m[0].length === 0) re.lastIndex++;
        if (out.length > 2000) return;
      }
    });
    return out;
  }

  const core = { words, diffWords, similarity, alignPages, compareDocs, bodyTextSize, linesToBlocks, blocksToMarkdown, findInPages };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }
  root.sdpdfCompareCore = core;

  // ---------------------------------------------------------------- the app (browser only)

  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const note = (html, tone = 'slate') => `<div class="p-3 rounded-xl bg-${tone}-50 border border-${tone}-200 text-xs text-${tone}-900 leading-relaxed">${html}</div>`;
  const btn = (id, label, tone = 'blue', icon = '') => `<button id="${id}" class="w-full py-2.5 rounded-xl bg-${tone}-600 hover:bg-${tone}-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50">${icon ? `<i data-lucide="${icon}" class="w-4 h-4"></i>` : ''}${label}</button>`;
  const btn2 = (id, label, icon = '') => `<button id="${id}" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50">${icon ? `<i data-lucide="${icon}" class="w-4 h-4"></i>` : ''}${label}</button>`;
  const check = (id, label, on) => `<label class="flex items-center gap-2 text-xs text-slate-700 min-h-[36px]"><input id="${id}" type="checkbox" ${on ? 'checked' : ''} class="w-4 h-4"/> ${label}</label>`;

  const openDocs = () => state.openTabIds.map(id => state.docs.find(d => d.id === id)).filter(Boolean);
  const isLocked = (d) => d.locked && !(state.unlockedDocIds && state.unlockedDocIds.has(d.id));
  const docOptions = (sel) => openDocs().map(d => `<option value="${esc(d.id)}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)} (${d.pages.length}p)</option>`).join('');

  /** Text items of one page as lines (with heights and how spread out the pieces are). */
  async function pageLines(doc, p) {
    const proxy = pdfJsRegistry[p.sourcePdfDocId || doc.id];
    if (!proxy || !p.sourcePageNumber || p.ocr) return null;
    const pg = await proxy.getPage(p.sourcePageNumber);
    const tc = await pg.getTextContent();
    const lines = [];
    let cur = null;
    for (const it of tc.items) {
      if (!it.str) continue;
      const y = it.transform[5], x = it.transform[4], h = Math.abs(it.transform[3]) || it.height || 10;
      if (!cur || Math.abs(cur.y - y) > h * 0.5) { cur = { y, h, text: it.str, pieces: [{ x, w: it.width || 0, s: it.str }] }; lines.push(cur); }
      else {
        cur.text += (cur.text.endsWith(' ') || it.str.startsWith(' ') ? '' : ' ') + it.str;
        cur.h = Math.max(cur.h, h);
        cur.pieces.push({ x, w: it.width || 0, s: it.str });
      }
    }
    // A line of three or more pieces with wide gaps between them reads as a table row.
    for (const l of lines) {
      const ps = l.pieces.filter(q => q.s.trim()).sort((a, b) => a.x - b.x);
      const cells = [];
      for (const q of ps) {
        const last = cells[cells.length - 1];
        if (last && q.x - last.end < l.h * 1.6) { last.s += (last.s.endsWith(' ') ? '' : ' ') + q.s.trim(); last.end = q.x + q.w; }
        else cells.push({ s: q.s.trim(), end: q.x + q.w });
      }
      if (cells.length >= 3) { l.cells = cells.length; l.cellTexts = cells.map(c => c.s); }
    }
    return lines;
  }

  /** Plain text of every page ('' for a page with none). */
  async function pageTexts(doc, progress) {
    const out = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const p = doc.pages[i];
      let t = p.textExtracted || p.ocr || !p.sourcePageNumber ? (p.plainText || '') : null;
      if (t == null) {
        try {
          const lines = await pageLines(doc, p);
          t = lines ? lines.map(l => l.text).join('\n') : (p.plainText || '');
        } catch (e) { t = p.plainText || ''; }
      }
      out.push(t);
      if (progress) progress(i + 1, doc.pages.length);
    }
    return out;
  }

  const download = (text, name, type) => {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };
  const baseName = (d) => d.name.replace(/\.pdf$/i, '');
  const goTo = (docId, page) => {
    if (state.activeDocId !== docId) openDocument(docId);
    setTimeout(() => jumpToPage(page), 120);
  };

  const css = document.createElement('style');
  css.textContent = `
  .pl-cmp-del{background:#fee2e2;color:#991b1b;text-decoration:line-through;border-radius:3px;padding:0 2px}
  .pl-cmp-ins{background:#dcfce7;color:#166534;border-radius:3px;padding:0 2px}
  .pl-cmp-page{border:1px solid #e2e8f0;border-radius:12px;padding:10px;font-size:12px;line-height:1.6}
  .pl-cmp-page .eq{color:#64748b}
  .pl-md-pre{white-space:pre-wrap;word-break:break-word;font:12px/1.55 ui-monospace,Menlo,Consolas,monospace;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px;max-height:52vh;overflow:auto}
  .pl-sa-hit{display:block;width:100%;text-align:left;padding:8px;border-radius:10px;font-size:12px;line-height:1.5}
  .pl-sa-hit:hover{background:#f1f5f9}
  .pl-sa-hit mark{background:#fde68a;border-radius:3px;padding:0 1px}
  `;
  document.head.appendChild(css);

  // ---- Compare -------------------------------------------------------------------------------

  /** Long runs of unchanged words are shortened to their ends, so the changes stand out. */
  function partsHtml(parts) {
    return parts.map(p => {
      if (p.op === '-') return `<span class="pl-cmp-del">${esc(p.a.join(' '))}</span>`;
      if (p.op === '+') return `<span class="pl-cmp-ins">${esc(p.a.join(' '))}</span>`;
      const w = p.a;
      return `<span class="eq">${esc(w.length > 24 ? w.slice(0, 10).join(' ') + ' … ' + w.slice(-10).join(' ') : w.join(' '))}</span>`;
    }).join(' ');
  }

  function compareReport(da, db, res) {
    const s = res.summary, lines = [`# Comparison: ${da.name} → ${db.name}`, '',
      `- Pages changed: ${s.changedPages}`, `- Pages added: ${s.pagesAdded}`, `- Pages removed: ${s.pagesRemoved}`,
      `- Words added: ${s.wordsAdded}`, `- Words removed: ${s.wordsRemoved}`];
    if (s.noText) lines.push(`- Pages not compared (no text, e.g. scans): ${s.noText}`);
    lines.push('', 'Only the text is compared; pictures, layout, colours and annotations are not.', '');
    for (const r of res.rows) {
      const where = `${r.a == null ? '—' : 'p.' + (r.a + 1)} → ${r.b == null ? '—' : 'p.' + (r.b + 1)}`;
      if (r.status === 'added') lines.push(`## Page added (${where})`, '');
      else if (r.status === 'removed') lines.push(`## Page removed (${where})`, '');
      else if (r.status === 'notext') lines.push(`## Not compared: no text (${where})`, '');
      else if (r.status === 'changed') {
        lines.push(`## Changed (${where}): +${r.add} / −${r.del} words`, '');
        lines.push(r.parts.map(p => p.op === '=' ? (p.a.length > 24 ? p.a.slice(0, 10).join(' ') + ' … ' + p.a.slice(-10).join(' ') : p.a.join(' ')) : p.op === '+' ? `**[+ ${p.a.join(' ')}]**` : `~~[− ${p.a.join(' ')}]~~`).join(' '), '');
      }
    }
    return lines.join('\n');
  }

  function comparePanel(body, doc) {
    const docs = openDocs();
    if (docs.length < 2) {
      body.innerHTML = note('Open both documents first (each in its own tab), then come back here. <strong>Compare</strong> shows the words added and removed, page by page.', 'amber');
      return;
    }
    const other = docs.find(d => d.id !== doc.id) || docs[1];
    body.innerHTML = `
      ${note('Compares the <strong>text</strong> of two open documents, page by page. Pictures, layout and colours are not compared. Scanned pages need <strong>Recognize Text</strong> first. Nothing leaves this device.')}
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Older version</span><select id="pl-cmp-a" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${docOptions(other.id)}</select></label>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Newer version</span><select id="pl-cmp-b" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${docOptions(doc.id)}</select></label>
      ${check('pl-cmp-case', 'Ignore capital letters', true)}
      ${check('pl-cmp-punct', 'Ignore punctuation', false)}
      ${btn('pl-cmp-run', 'Compare', 'blue', 'git-compare')}
      <div id="pl-cmp-out" class="space-y-2"></div>`;
    $('pl-cmp-run').onclick = async () => {
      const da = state.docs.find(d => d.id === $('pl-cmp-a').value), db = state.docs.find(d => d.id === $('pl-cmp-b').value);
      const out = $('pl-cmp-out');
      if (!da || !db || da.id === db.id) { out.innerHTML = note('Choose two different documents.', 'amber'); return; }
      if (isLocked(da) || isLocked(db)) { out.innerHTML = note('Unlock both documents first.', 'amber'); return; }
      $('pl-cmp-run').disabled = true;
      try {
        out.innerHTML = note('Reading the text…');
        const ta = await pageTexts(da, (i, n) => { out.innerHTML = note(`Reading ${esc(da.name)}… ${i}/${n}`); });
        const tb = await pageTexts(db, (i, n) => { out.innerHTML = note(`Reading ${esc(db.name)}… ${i}/${n}`); });
        out.innerHTML = note('Comparing…');
        await new Promise(r => setTimeout(r, 0));
        const res = compareDocs(ta, tb, { ignoreCase: $('pl-cmp-case').checked, ignorePunct: $('pl-cmp-punct').checked });
        const s = res.summary;
        const same = !s.changedPages && !s.pagesAdded && !s.pagesRemoved;
        let html = note(same
          ? `The text is the same${s.noText ? `, apart from ${s.noText} page(s) with no text that could not be compared` : ''}.`
          : `<strong>${s.changedPages}</strong> page(s) changed · <strong>${s.pagesAdded}</strong> added · <strong>${s.pagesRemoved}</strong> removed<br/><span class="pl-cmp-ins">+${s.wordsAdded} words</span> <span class="pl-cmp-del">−${s.wordsRemoved} words</span>${s.noText ? `<br/>${s.noText} page(s) have no text and were not compared (run Recognize Text on scans).` : ''}`,
          same ? 'emerald' : 'sky');
        for (const r of res.rows) {
          if (r.status === 'same') continue;
          const label = r.status === 'added' ? `Page ${r.b + 1} added` : r.status === 'removed' ? `Page ${r.a + 1} removed`
            : r.status === 'notext' ? `Page ${r.a + 1} → ${r.b + 1}: no text, not compared` : `Page ${r.a + 1} → ${r.b + 1}: +${r.add} −${r.del}`;
          const jump = r.b != null ? `<button data-go="${esc(db.id)}" data-pg="${r.b}" class="text-blue-600 font-semibold">Open</button>` : r.a != null ? `<button data-go="${esc(da.id)}" data-pg="${r.a}" class="text-blue-600 font-semibold">Open</button>` : '';
          html += `<div class="pl-cmp-page"><div class="flex justify-between font-semibold text-slate-800 mb-1"><span>${label}</span>${jump}</div>${r.parts ? partsHtml(r.parts) : ''}</div>`;
        }
        html += btn2('pl-cmp-save', 'Download report (.md)', 'download');
        out.innerHTML = html;
        out.querySelectorAll('[data-go]').forEach(b => b.onclick = () => goTo(b.dataset.go, +b.dataset.pg));
        $('pl-cmp-save').onclick = () => download(compareReport(da, db, res), `Comparison - ${baseName(da)} vs ${baseName(db)}.md`, 'text/markdown;charset=utf-8');
        icons();
      } catch (e) {
        out.innerHTML = note('Could not compare: ' + esc(e.message || e), 'rose');
      } finally {
        $('pl-cmp-run').disabled = false;
      }
    };
  }

  // ---- Markdown ------------------------------------------------------------------------------

  async function toMarkdown(doc, progress, o) {
    const all = [];
    for (let i = 0; i < doc.pages.length; i++) {
      let lines = null;
      try { lines = await pageLines(doc, doc.pages[i]); } catch (e) { lines = null; }
      all.push(lines);
      if (progress) progress(i + 1, doc.pages.length);
    }
    const body = bodyTextSize(all.flatMap(l => l || []));
    const pages = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const p = doc.pages[i];
      let blocks = all[i] ? linesToBlocks(all[i], body) : [];
      if (!blocks.length && (p.plainText || '').trim()) {
        blocks = String(p.plainText).split(/\n\s*\n/).map(t => ({ type: 'p', text: t.replace(/\s*\n\s*/g, ' ') }));
      }
      pages.push({ page: i, blocks });
    }
    return blocksToMarkdown(pages, o);
  }

  function markdownPanel(body, doc) {
    body.innerHTML = `
      ${note('Turns the text of this PDF into Markdown: headings, paragraphs, lists and simple tables. The original PDF is not changed.')}
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-900 truncate">${esc(doc.name)} (${doc.pages.length}p)</div>
      ${check('pl-md-marks', 'Mark where each page starts', false)}
      ${btn('pl-md-run', 'Make Markdown', 'blue', 'file-code-2')}
      <div id="pl-md-out" class="space-y-2"></div>`;
    $('pl-md-run').onclick = async () => {
      const out = $('pl-md-out');
      if (isLocked(doc)) { out.innerHTML = note('Unlock the document first.', 'amber'); return; }
      $('pl-md-run').disabled = true;
      try {
        const { md, notes } = await toMarkdown(doc, (i, n) => { out.innerHTML = note(`Reading page ${i} of ${n}…`); }, { pageMarks: $('pl-md-marks').checked });
        const flags = [];
        if (notes.headings) flags.push(`${notes.headings} heading(s) were guessed from the size of the text — check them.`);
        if (notes.tables) flags.push(`${notes.tables} table(s) were found by spacing; complex tables (joined cells, wrapped text) may need fixing.`);
        if (notes.noText.length) flags.push(`Page(s) ${notes.noText.slice(0, 12).join(', ')}${notes.noText.length > 12 ? '…' : ''} have no text (scans?). Run <strong>Recognize Text</strong> first to include them.`);
        flags.push('Pictures, colours and exact layout are not carried over.');
        out.innerHTML = `${note(flags.map(f => '• ' + f).join('<br/>'), notes.noText.length ? 'amber' : 'slate')}
          <pre class="pl-md-pre" id="pl-md-text" tabindex="0" aria-label="Markdown preview"></pre>
          <div class="grid grid-cols-2 gap-2">${btn('pl-md-dl', 'Download .md', 'blue', 'download')}${btn2('pl-md-copy', 'Copy', 'copy')}</div>`;
        $('pl-md-text').textContent = md;
        $('pl-md-dl').onclick = () => download(md, `${baseName(doc)}.md`, 'text/markdown;charset=utf-8');
        $('pl-md-copy').onclick = async () => {
          try { await navigator.clipboard.writeText(md); showToast('Markdown copied', 'success'); } catch (e) { showToast('Could not copy: select the text and copy it instead', 'error'); }
        };
        icons();
      } catch (e) {
        out.innerHTML = note('Could not convert: ' + esc(e.message || e), 'rose');
      } finally {
        $('pl-md-run').disabled = false;
      }
    };
  }

  // ---- Search all open PDFs -----------------------------------------------------------------

  const textCache = new Map(); // doc id + page count → page texts (kept while the app is open)

  function searchAllPanel(body) {
    const docs = openDocs();
    body.innerHTML = `
      <input id="pl-sa-q" type="search" placeholder="Search every open PDF…" aria-label="Search every open PDF" class="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm outline-none focus:border-blue-500" />
      <div class="flex gap-3">${check('pl-sa-case', 'Match capital letters', false)}${check('pl-sa-word', 'Whole words', false)}</div>
      <div class="text-[11px] text-slate-500">${docs.length} open document(s). Open more in tabs to include them.</div>
      <div id="pl-sa-out" class="space-y-2"></div>`;
    let timer = 0, run = 0;
    const go = async () => {
      const q = $('pl-sa-q').value.trim(), out = $('pl-sa-out'), my = ++run;
      if (q.length < 2) { out.innerHTML = ''; return; }
      out.innerHTML = note('Searching…');
      let html = '', total = 0;
      const skipped = [];
      for (const d of openDocs()) {
        if (isLocked(d)) { skipped.push(`${esc(d.name)} (locked)`); continue; }
        const key = d.id + ':' + d.pages.length;
        let texts = textCache.get(key);
        if (!texts) { texts = await pageTexts(d); textCache.set(key, texts); }
        if (my !== run) return;
        const empty = texts.filter(t => !String(t).trim()).length;
        if (empty) skipped.push(`${esc(d.name)}: ${empty} page(s) without text`);
        const hits = findInPages(texts, q, { matchCase: $('pl-sa-case').checked, wholeWord: $('pl-sa-word').checked });
        if (!hits.length) continue;
        total += hits.length;
        html += `<div class="text-xs font-bold text-slate-800 pt-2">${esc(d.name)} <span class="font-normal text-slate-500">— ${hits.length} match${hits.length === 1 ? '' : 'es'}</span></div>`;
        html += hits.slice(0, 60).map(h => `<button class="pl-sa-hit" data-go="${esc(d.id)}" data-pg="${h.page}"><span class="text-slate-500">p.${h.page + 1}</span> …${esc(h.snippet[0])}<mark>${esc(h.snippet[1])}</mark>${esc(h.snippet[2])}…</button>`).join('');
        if (hits.length > 60) html += `<div class="text-[11px] text-slate-500 px-2">and ${hits.length - 60} more in this document</div>`;
      }
      if (my !== run) return;
      out.innerHTML = (total ? `<div class="text-xs text-slate-600">${total} match${total === 1 ? '' : 'es'}</div>` + html : note(`No matches for “${esc(q)}”.`))
        + (skipped.length ? note('Not searched: ' + skipped.join('; ') + '. Scanned pages need <strong>Recognize Text</strong>.', 'amber') : '');
      out.querySelectorAll('[data-go]').forEach(b => b.onclick = () => goTo(b.dataset.go, +b.dataset.pg));
    };
    $('pl-sa-q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(go, 300); });
    ['pl-sa-case', 'pl-sa-word'].forEach(id => $(id).addEventListener('change', go));
    setTimeout(() => $('pl-sa-q').focus(), 50);
  }

  function register() {
    if (!window.sdpdfRegisterTool) return setTimeout(register, 200);
    window.sdpdfRegisterTool({ id: 'compare', name: 'Compare PDFs', desc: 'Words added and removed, page by page', icon: 'git-compare', color: 'text-rose-600 bg-rose-50' }, comparePanel);
    window.sdpdfRegisterTool({ id: 'markdown', name: 'PDF to Markdown', desc: 'Headings, lists and tables as text', icon: 'file-code-2', color: 'text-slate-700 bg-slate-100' }, markdownPanel);
    window.sdpdfRegisterTool({ id: 'searchall', name: 'Search All Open PDFs', desc: 'One search across every tab, with pages', icon: 'search', color: 'text-amber-600 bg-amber-50' }, searchAllPanel);
  }
  register();
})(typeof window !== 'undefined' ? window : globalThis);
