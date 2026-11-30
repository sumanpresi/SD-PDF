/* SD-PDF Smart search — finds passages by meaning, not only by the exact words.
 * The document is cut into short passages (a few sentences, each tagged with its page); each passage
 * becomes a meaning vector made on this phone by the all-MiniLM-L6-v2 model (sd-pdf-embed-worker.js).
 * A question is turned into a vector the same way and compared with every passage. The result is mixed
 * with ordinary keyword matching (BM25), so exact names and numbers still count.
 * Vectors are kept in IndexedDB (not in RAM-only mode), so a document is only read once.
 * Smart search is opt-in because the model is a one-time download of about 45 MB (model plus engine). Exposes window.sdpdfSemantic. */
(function () {
  'use strict';
  const LSKEY = 'sdpdf.semanticOn';
  const lsGet = () => { try { return localStorage.getItem(LSKEY) === '1'; } catch (e) { return false; } };
  const lsSet = (v) => { try { v ? localStorage.setItem(LSKEY, '1') : localStorage.removeItem(LSKEY); } catch (e) {} };

  // ---------- Worker client ----------
  let worker = null, seq = 0, status = 'off', lastError = '';
  const waiting = new Map();
  function getWorker() {
    if (worker) return worker;
    worker = new Worker('/sd-pdf-embed-worker.js', { type: 'module' });
    worker.onmessage = (ev) => {
      const m = ev.data || {}; const w = waiting.get(m.id); if (!w) return;
      if (m.type === 'progress') { if (w.onProgress) w.onProgress(m.loaded, m.total); return; }
      waiting.delete(m.id);
      if (m.ok) w.resolve(m); else w.reject(new Error(m.error || 'Smart search failed'));
    };
    worker.onerror = (e) => {
      const err = new Error('Smart search could not start (the model did not download). Check your connection.');
      waiting.forEach(w => w.reject(err)); waiting.clear();
      try { worker.terminate(); } catch (x) {}
      worker = null; status = 'failed'; lastError = err.message;
      if (e && e.preventDefault) e.preventDefault();
    };
    return worker;
  }
  function call(msg, onProgress, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); reject(new Error('Smart search timed out.')); } }, timeoutMs || 600000);
      waiting.set(id, { onProgress, resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      try { getWorker().postMessage({ id, ...msg }); } catch (e) { clearTimeout(timer); waiting.delete(id); reject(e); }
    });
  }
  let loading = null;
  function load(onProgress) {
    if (status === 'ready') return Promise.resolve();
    if (!loading) {
      status = 'loading';
      loading = call({ op: 'load' }, onProgress).then(() => { status = 'ready'; lastError = ''; })
        .catch((e) => { status = 'failed'; lastError = e.message; throw e; })
        .finally(() => { loading = null; });
    }
    return loading;
  }
  async function embed(texts, onProgress) {
    await load();
    const B = 16, out = [];
    for (let i = 0; i < texts.length; i += B) {
      const m = await call({ op: 'embed', texts: texts.slice(i, i + B) });
      for (let k = 0; k < m.vecs.length / m.dims; k++) out.push(m.vecs.subarray(k * m.dims, (k + 1) * m.dims));
      if (onProgress) onProgress(Math.min(texts.length, i + B), texts.length);
    }
    return out;
  }

  // ---------- Passages ----------
  const STOP = new Set('a an the and or but if then of to in on at by for with from as is are was were be been this that these those it its into than not no so only all any each more most some do does did have has had i me my we our you your he him his she her they them their what which who whom why how when where there here also about after before between out up down just per via use used'.split(' '));
  const tok = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 1 && !STOP.has(w));
  function passagesOf(doc) {
    const out = [];
    doc.pages.forEach((p, page) => {
      const txt = String(p.plainText || '').replace(/\s+/g, ' ').trim(); if (!txt) return;
      const sents = txt.split(/(?<=[.!?।]["')\]]*)\s+/);   // keeps 3.4 and e.g. together
      let cur = '';
      const push = () => { const c = cur.trim(); if (c.length >= 20) out.push({ s: c, page }); cur = ''; };
      sents.forEach(s => {
        s = s.trim(); if (!s) return;
        while (s.length > 600) { if (cur) push(); cur = s.slice(0, 500); push(); s = s.slice(500); }
        if (cur && (cur.length + s.length + 1) > 420) push();
        cur = cur ? cur + ' ' + s : s;
      });
      push();
    });
    return out;
  }
  function fingerprint(passages) {
    let h = 2166136261;
    passages.forEach(x => { const s = x.page + ':' + x.s; for (let i = 0; i < s.length; i += 7) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } });
    return passages.length + '-' + (h >>> 0).toString(36);
  }

  // ---------- Vector cache (IndexedDB) ----------
  const DB = 'sdpdf-semantic', STORE = 'vec', MAX_DOCS = 30;
  const mem = new Map();
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbGet(key) {
    try { const db = await idb(); return await new Promise((res) => { const q = db.transaction(STORE).objectStore(STORE).get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); }
    catch (e) { return null; }
  }
  async function idbPutPrune(key, val) {
    try {
      const db = await idb();
      await new Promise((res) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(val, key); tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
      const all = await new Promise((res) => { const out = []; const c = db.transaction(STORE).objectStore(STORE).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return res(out); out.push([cur.key, cur.value && cur.value.ts || 0]); cur.continue(); }; c.onerror = () => res(out); });
      if (all.length > MAX_DOCS) {
        const old = all.sort((a, b) => a[1] - b[1]).slice(0, all.length - MAX_DOCS);
        await new Promise((res) => { const tx = db.transaction(STORE, 'readwrite'); old.forEach(([k]) => tx.objectStore(STORE).delete(k)); tx.oncomplete = res; tx.onerror = res; });
      }
    } catch (e) {}
  }
  async function clearCache() {
    mem.clear();
    try { await new Promise((res) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => res(); }); } catch (e) {}
  }

  async function indexDoc(doc, onProgress) {
    if (typeof ensureAllTextExtracted === 'function') await ensureAllTextExtracted(doc);
    const passages = passagesOf(doc);
    const fp = fingerprint(passages);
    const key = doc.id;
    const hit = mem.get(key);
    if (hit && hit.fp === fp) return hit;
    const ram = typeof state !== 'undefined' && state.ephemeralMode;
    if (!ram) {
      const saved = await idbGet(key);
      if (saved && saved.fp === fp && saved.vecs && saved.dims) {
        const v = new Float32Array(saved.vecs);
        const entry = { fp, passages, dims: saved.dims, vecs: passages.map((_, i) => v.subarray(i * saved.dims, (i + 1) * saved.dims)) };
        mem.set(key, entry); return entry;
      }
    }
    if (!passages.length) { const e = { fp, passages, dims: 384, vecs: [] }; mem.set(key, e); return e; }
    const vecs = await embed(passages.map(p => p.s), onProgress);
    const dims = vecs[0] ? vecs[0].length : 384;
    const entry = { fp, passages, dims, vecs };
    mem.set(key, entry);
    if (!ram) {
      const flat = new Float32Array(vecs.length * dims); vecs.forEach((v, i) => flat.set(v, i * dims));
      idbPutPrune(key, { fp, dims, vecs: flat.buffer, ts: Date.now() });
    }
    return entry;
  }

  function bm25(passages, q) {
    const qt = tok(q); const N = passages.length; if (!qt.length || !N) return passages.map(() => 0);
    const toks = passages.map(p => tok(p.s));
    const df = {}; toks.forEach(t => new Set(t).forEach(w => { df[w] = (df[w] || 0) + 1; }));
    const avg = toks.reduce((a, t) => a + t.length, 0) / N || 1;
    return toks.map(t => {
      const tf = {}; t.forEach(w => { tf[w] = (tf[w] || 0) + 1; });
      let sc = 0; qt.forEach(w => { if (!tf[w]) return; const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5)); sc += idf * (tf[w] * 2.2) / (tf[w] + 1.2 * (0.25 + 0.75 * t.length / avg)); });
      return sc;
    });
  }
  function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

  /* Best passages for a question: [{ s, page, sc }]. Meaning + keywords when smart search is on and
     ready; keywords only otherwise. Never throws for a model problem: falls back to keywords. */
  async function search(doc, query, k = 5, onProgress) {
    let entry = null;
    if (lsGet()) { try { entry = await indexDoc(doc, onProgress); } catch (e) { console.warn('Smart search fell back to keywords', e); entry = null; } }
    const passages = entry ? entry.passages : (await (async () => { if (typeof ensureAllTextExtracted === 'function') await ensureAllTextExtracted(doc); return passagesOf(doc); })());
    if (!passages.length) return [];
    const kw = bm25(passages, query); const kwMax = kw.reduce((m, v) => (v > m ? v : m), 0);
    let sem = null;
    if (entry && entry.vecs.length === passages.length) {
      try { const [qv] = await embed([query]); sem = entry.vecs.map(v => dot(v, qv)); } catch (e) { sem = null; }
    }
    const scored = passages.map((p, i) => {
      const kn = kwMax > 0 ? kw[i] / kwMax : 0;
      const sc = sem ? 0.7 * Math.max(0, sem[i]) + 0.3 * kn : kn;
      return { s: p.s, page: p.page, sc, sem: sem ? sem[i] : null };
    }).filter(x => sem ? (x.sem > 0.15 || x.sc > 0.25) : x.sc > 0);
    return scored.sort((a, b) => b.sc - a.sc).slice(0, k);
  }

  window.sdpdfSemantic = {
    enabled: lsGet,
    setEnabled(v) { lsSet(!!v); if (!v) { clearCache(); try { if (worker) worker.terminate(); } catch (e) {} worker = null; status = 'off'; } },
    status: () => status, error: () => lastError,
    load, embed, indexDoc, search, passagesOf, clearCache
  };
})();
