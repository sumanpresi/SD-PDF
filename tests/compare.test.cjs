/* Unit tests for sd-pdf-compare.js (Compare PDFs, PDF to Markdown, Search all open PDFs).
 *   node tests/compare.test.cjs */
const assert = require('assert');
const c = require('../sd-pdf-compare.js');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const flat = (parts) => parts.map(p => (p.op === '=' ? '' : p.op) + p.a.join(' ')).join(' | ');

t('word diff finds one changed word', () => {
  const d = c.diffWords(c.words('The sample was collected in 2019 near Ranchi'), c.words('The sample was collected in 2021 near Ranchi'));
  assert.strictEqual(flat(d), 'The sample was collected in | -2019 | +2021 | near Ranchi');
});

t('word diff: additions, removals, empty sides', () => {
  assert.strictEqual(flat(c.diffWords(c.words('a b c'), c.words('a x b c y'))), 'a | +x | b c | +y');
  assert.strictEqual(flat(c.diffWords(c.words('a b c'), c.words('a c'))), 'a | -b | c');
  assert.strictEqual(flat(c.diffWords([], c.words('new text'))), '+new text');
  assert.strictEqual(flat(c.diffWords(c.words('old'), [])), '-old');
  assert.deepStrictEqual(c.diffWords([], []), []);
});

t('ignore capital letters and punctuation when asked; original words are shown', () => {
  const d = c.diffWords(c.words('Gold, Copper.'), c.words('gold copper'), { ignoreCase: true, ignorePunct: true });
  assert.strictEqual(flat(d), 'Gold, Copper.');
  assert.notStrictEqual(flat(c.diffWords(c.words('Gold'), c.words('gold'))), 'Gold');
});

t('the diff always rebuilds both texts', () => {
  const rnd = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const r = rnd(7);
  for (let k = 0; k < 200; k++) {
    const A = Array.from({ length: Math.floor(r() * 40) }, () => 'w' + Math.floor(r() * 8));
    const B = Array.from({ length: Math.floor(r() * 40) }, () => 'w' + Math.floor(r() * 8));
    const d = c.diffWords(A, B);
    assert.deepStrictEqual(d.filter(p => p.op !== '+').flatMap(p => p.a), A);
    assert.deepStrictEqual(d.filter(p => p.op !== '-').flatMap(p => p.a), B);
  }
});

t('a very long, completely different page is shown as replaced (memory stays bounded)', () => {
  const A = Array.from({ length: 6000 }, (_, i) => 'a' + i), B = Array.from({ length: 6000 }, (_, i) => 'b' + i);
  const d = c.diffWords(A, B);
  assert.strictEqual(d.length, 2);
  assert.strictEqual(d[0].a.length + d[1].a.length, 12000);
});

const page = (k) => `Chapter ${k} ` + Array.from({ length: 30 }, (_, i) => `word${k}_${i}`).join(' ');

t('a page inserted in the middle does not make later pages look changed', () => {
  const A = [page(1), page(2), page(3)];
  const B = [page(1), 'A brand new page about drilling logs and core recovery', page(2), page(3)];
  const r = c.compareDocs(A, B);
  assert.deepStrictEqual(r.rows.map(x => x.status), ['same', 'added', 'same', 'same']);
  assert.strictEqual(r.summary.pagesAdded, 1);
  assert.strictEqual(r.summary.changedPages, 0);
});

t('removed page, changed page, and pages with no text are reported separately', () => {
  const A = [page(1), page(2), page(3), ''];
  const B = [page(1), page(3).replace('word3_5', 'CHANGED'), 'scanned page text?'];
  const r = c.compareDocs(A, B);
  const st = r.rows.map(x => `${x.status}:${x.a}>${x.b}`);
  assert.deepStrictEqual(st, ['same:0>0', 'removed:1>null', 'changed:2>1', 'notext:3>2']);
  assert.strictEqual(r.summary.wordsAdded, 1);
  assert.strictEqual(r.summary.wordsRemoved, 1);
  assert.strictEqual(r.summary.noText, 1);
});

t('Markdown: headings by size, lists, numbered lists, paragraphs joined, hyphen joins', () => {
  const lines = [
    { y: 800, h: 24, text: 'Geological Report' },
    { y: 770, h: 15, text: 'Field Work' },
    { y: 750, h: 10, text: 'The survey covered the north-' },
    { y: 738, h: 10, text: 'ern block of the area.' },
    { y: 700, h: 10, text: '• Granite outcrops' },
    { y: 688, h: 10, text: '• Quartz veins' },
    { y: 660, h: 10, text: '1. Map the contacts' },
  ];
  const { md, notes } = c.blocksToMarkdown([{ page: 0, blocks: c.linesToBlocks(lines) }]);
  assert.strictEqual(md, '# Geological Report\n\n## Field Work\n\nThe survey covered the northern block of the area.\n\n- Granite outcrops\n- Quartz veins\n1. Map the contacts\n');
  assert.strictEqual(notes.headings, 2);
});

t('Markdown: table rows, page marks, pages without text, special characters escaped', () => {
  const lines = [
    { y: 700, h: 10, text: 'Sample Au Cu', cells: 3, cellTexts: ['Sample', 'Au (g/t)', 'Cu %'] },
    { y: 688, h: 10, text: 'S-1 0.8 1.2', cells: 3, cellTexts: ['S-1', '0.8', '1.2'] },
    { y: 660, h: 10, text: 'Note: values are *provisional*' },
  ];
  const { md, notes } = c.blocksToMarkdown([{ page: 0, blocks: c.linesToBlocks(lines) }, { page: 1, blocks: [] }], { pageMarks: true });
  assert.strictEqual(md, '<!-- page 1 -->\n| Sample | Au (g/t) | Cu % |\n| --- | --- | --- |\n| S-1 | 0.8 | 1.2 |\n\nNote: values are \\*provisional\\*\n\n<!-- page 2 -->\n');
  assert.deepStrictEqual(notes.noText, [2]);
  assert.strictEqual(notes.tables, 1);
});

t('search: every match with its page and words around it; case and whole words', () => {
  const pages = ['Copper and gold.', '', 'GOLD reserves; goldsmith'];
  const all = c.findInPages(pages, 'gold');
  assert.deepStrictEqual(all.map(h => h.page), [0, 2, 2]);
  assert.deepStrictEqual(all[0].snippet, ['Copper and ', 'gold', '.']);
  assert.deepStrictEqual(c.findInPages(pages, 'gold', { matchCase: true }).map(h => h.page), [0, 2]);
  assert.deepStrictEqual(c.findInPages(pages, 'gold', { wholeWord: true }).map(h => h.page), [0, 2]);
  assert.strictEqual(c.findInPages(pages, 'gold', { wholeWord: true, matchCase: true }).length, 1);
  assert.deepStrictEqual(c.findInPages(pages, 'a.b'), []); // a dot is a dot
});

t('body text size is the size most characters are in, so a short page keeps its heading', () => {
  const doc = [{ h: 11, text: 'x'.repeat(400) }, { h: 16, text: 'Appendix' }, { h: 11, text: 'Drill hole DH-7 core recovery.' }];
  assert.strictEqual(c.bodyTextSize(doc), 11);
  const blocks = c.linesToBlocks(doc.slice(1).map((l, i) => ({ ...l, y: 800 - i * 20 })), c.bodyTextSize(doc));
  assert.deepStrictEqual(blocks.map(b => b.type + (b.level || '')), ['h2', 'p']);
});

t('pages are separated by a blank line even when one ends in a list', () => {
  const { md } = c.blocksToMarkdown([{ page: 0, blocks: [{ type: 'li', text: 'a' }] }, { page: 1, blocks: [{ type: 'p', text: 'b' }] }]);
  assert.strictEqual(md, '- a\n\nb\n');
});

console.log(`\n${n} tests passed`);
