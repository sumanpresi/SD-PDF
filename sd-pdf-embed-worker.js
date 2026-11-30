/* SD-PDF embedding worker (module worker). Turns text into meaning vectors with the
   all-MiniLM-L6-v2 model (quantised, about 23 MB plus the 21 MB engine, downloaded once and then cached by the browser),
   using Transformers.js. Runs off the main thread so the app stays responsive.
   In:  { id, op: 'load' } | { id, op: 'embed', texts: string[] }
   Out: { id, type: 'progress', loaded, total } | { id, ok: true, dims, vecs: Float32Array } | { id, ok: false, error } */
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
const MODEL = 'Xenova/all-MiniLM-L6-v2';

let extractorPromise = null;
function load(onProgress) {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import(TRANSFORMERS);
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      try { env.backends.onnx.wasm.numThreads = 1; } catch (e) {}
      const files = {};
      return pipeline('feature-extraction', MODEL, {
        dtype: 'q8', device: 'wasm',
        progress_callback: (p) => {
          if (!p || !p.file) return;
          if (typeof p.total === 'number' && p.total > 0) files[p.file] = { loaded: p.loaded || 0, total: p.total };
          if (p.status === 'done' && files[p.file]) files[p.file].loaded = files[p.file].total;
          let loaded = 0, total = 0; Object.values(files).forEach(f => { loaded += f.loaded; total += f.total; });
          if (onProgress && total) onProgress(loaded, total);
        }
      });
    })();
    extractorPromise.catch(() => { extractorPromise = null; });   // allow a retry after a failed download
  }
  return extractorPromise;
}

self.onmessage = async (ev) => {
  const { id, op, texts } = ev.data || {};
  try {
    const ex = await load((loaded, total) => self.postMessage({ id, type: 'progress', loaded, total }));
    if (op === 'load') { self.postMessage({ id, ok: true, dims: 384, vecs: new Float32Array(0) }); return; }
    if (op !== 'embed') throw new Error('Unknown operation ' + op);
    const list = (texts || []).map(t => String(t || ' ').slice(0, 2000));
    if (!list.length) { self.postMessage({ id, ok: true, dims: 384, vecs: new Float32Array(0) }); return; }
    const out = await ex(list, { pooling: 'mean', normalize: true });
    const dims = out.dims[out.dims.length - 1];
    const vecs = new Float32Array(out.data);   // copy, then hand over without another copy
    self.postMessage({ id, ok: true, dims, vecs }, [vecs.buffer]);
  } catch (e) {
    self.postMessage({ id, ok: false, error: (e && e.message) || String(e) });
  }
};
