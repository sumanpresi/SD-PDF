/* Unit tests for sd-pdf-findredact.js (Find & Redact All): what is found, and where.
 *   node tests/findredact.test.cjs */
const assert = require('assert');
const f = require('../sd-pdf-findredact.js');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
const preset = (id) => f.PRESETS.find((p) => p.id === id);
const found = (text, finds) => f.findMatches(text, finds).map((m) => text.slice(m.s, m.e));

t('the typed number, with flexible spaces and any letter case', () => {
  const re = f.queryRegex('4315 XXXX XXXX 1000');
  const text = 'Card 4315 XXXX XXXX 1000 paid. Again: 4315xxxxXXXX1000 and 4315  XXXX\nXXXX 1000.';
  assert.deepStrictEqual(found(text, [{ re, label: 'q' }]), ['4315 XXXX XXXX 1000', '4315xxxxXXXX1000', '4315  XXXX\nXXXX 1000']);
  assert.deepStrictEqual(found('4315 XXXX XXXX 1001', [{ re, label: 'q' }]), []);
});

t('match case and whole words when asked', () => {
  assert.deepStrictEqual(found('Ram ram RAM', [{ re: f.queryRegex('Ram', { matchCase: true }) }]), ['Ram']);
  assert.deepStrictEqual(found('Ramesh Ram', [{ re: f.queryRegex('Ram', { wholeWord: true }) }]), ['Ram']);
  assert.strictEqual(f.queryRegex('   '), null);
  // characters with a meaning in patterns are just text
  assert.deepStrictEqual(found('cost (Rs. 1,000)*', [{ re: f.queryRegex('(Rs. 1,000)*') }]), ['(Rs. 1,000)*']);
});

t('card numbers, full or masked, but not other long numbers', () => {
  const text = 'Paid by 4315 XXXX XXXX 1000; old card 4111-1111-1111-1111; ref 43151000; phone 9876543210; 12345678901234567890';
  assert.deepStrictEqual(found(text, [preset('card')]), ['4315 XXXX XXXX 1000', '4111-1111-1111-1111']);
});

t('Aadhaar (masked too), without biting into a card number', () => {
  const text = 'Aadhaar 2345 6789 0123, masked XXXX XXXX 4321, card 4315 XXXX XXXX 1000';
  assert.deepStrictEqual(found(text, [preset('aadhaar')]), ['2345 6789 0123', 'XXXX XXXX 4321']);
});

t('PAN, phone, e-mail, IFSC', () => {
  assert.deepStrictEqual(found('PAN ABCDE1234F, not abcde1234f or XABCDE1234F', [preset('pan')]), ['ABCDE1234F']);
  assert.deepStrictEqual(found('Call +91 98765 43210 or 09876543210 or 9876543210; not 1234567890', [preset('phone')]), ['+91 98765 43210', '09876543210', '9876543210']);
  assert.deepStrictEqual(found('Mail ddg.m3c@gsi.gov.in or a.b@x.co today', [preset('email')]), ['ddg.m3c@gsi.gov.in', 'a.b@x.co']);
  assert.deepStrictEqual(found('IFSC SBIN0001234 and HDFC0ABC123', [preset('ifsc')]), ['SBIN0001234', 'HDFC0ABC123']);
});

t('overlapping finds become one match with both kinds', () => {
  const ms = f.findMatches('card 4315 XXXX XXXX 1000.', [{ re: f.queryRegex('XXXX 1000'), label: 'typed' }, preset('card')]);
  assert.strictEqual(ms.length, 1);
  assert.deepStrictEqual(ms[0].kinds.sort(), ['typed', preset('card').label].sort());
});

t('pieces of a page join into lines, and a match knows its pieces', () => {
  // "4315 XXXX" and "XXXX 1000" drawn as two pieces on one line, a gap between them; then a new line
  const pieces = [
    { str: 'Card: 4315 XXXX', x: 50, w: 100, top: 100, size: 10 },
    { str: 'XXXX 1000', x: 160, w: 60, top: 100.5, size: 10 },
    { str: 'Next line', x: 50, w: 50, top: 120, size: 10, eol: true },
  ];
  const { text, at } = f.joinPieces(pieces);
  assert.strictEqual(text, 'Card: 4315 XXXX XXXX 1000\nNext line');
  const [m] = f.findMatches(text, [{ re: f.queryRegex('4315 XXXX XXXX 1000') }]);
  assert.deepStrictEqual(f.piecesOf(m, at), [{ piece: 0, from: 6, to: 15 }, { piece: 1, from: 0, to: 9 }]);
});

t('a snippet shows the match with a little text around it', () => {
  const text = 'The payment was made with card 4315 XXXX XXXX 1000 on 3 December at the counter.';
  const [m] = f.findMatches(text, [{ re: f.queryRegex('4315 XXXX XXXX 1000') }]);
  const s = f.snippet(text, m, 12);
  assert.deepStrictEqual(s, { before: '…e with card ', hit: '4315 XXXX XXXX 1000', after: ' on 3 Decemb…' });
});

console.log(`\n${n} tests passed`);
