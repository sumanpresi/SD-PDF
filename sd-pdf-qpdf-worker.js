/* SD-PDF qpdf worker: real PDF passwords (AES-256), password removal and lossless compression,
   done on the device with qpdf compiled to WebAssembly (vendor/qpdf). Runs off the main thread.
   Message in:  { id, op: 'encrypt' | 'decrypt' | 'optimize' | 'inspect', bytes: Uint8Array, opts }
   Message out: { id, ok: true, bytes, info } or { id, ok: false, error, code } */
/* global importScripts, Module */
importScripts('/vendor/qpdf/qpdf.js');

let modPromise = null;
let errLines = [];
function getModule(fresh) {
  if (fresh || !modPromise) {
    modPromise = Module({
      noInitialRun: true,
      locateFile: (p) => '/vendor/qpdf/' + p,
      print: () => {},
      printErr: (s) => { errLines.push(String(s)); }
    });
  }
  return modPromise;
}

function cleanError(lines) {
  const txt = lines.join(' ').replace(/\/(in|out)\.pdf:?\s*/g, '').trim();
  if (/invalid password/i.test(txt)) return { code: 'bad-password', error: 'The password is not correct.' };
  if (/not encrypted/i.test(txt)) return { code: 'not-encrypted', error: 'This PDF has no password.' };
  return { code: 'failed', error: txt || 'qpdf could not process this PDF.' };
}

async function run(args, input) {
  let q = await getModule(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    errLines = [];
    try {
      try { q.FS.unlink('/out.pdf'); } catch (e) {}
      q.FS.writeFile('/in.pdf', input);
      let code;
      try { code = q.callMain(args); } catch (e) { code = (e && typeof e.status === 'number') ? e.status : -1; }
      let out = null;
      // 0 = success, 3 = success with warnings (the output file is still written)
      if ((code === 0 || code === 3)) { try { out = q.FS.readFile('/out.pdf'); } catch (e) { out = null; } }
      try { q.FS.unlink('/in.pdf'); } catch (e) {}
      try { q.FS.unlink('/out.pdf'); } catch (e) {}
      return { code, out, err: errLines.slice() };
    } catch (e) {
      // The WASM instance is in a bad state (out of memory, aborted): start a fresh one once.
      if (attempt === 0) { q = await getModule(true); continue; }
      return { code: -1, out: null, err: [String(e && e.message || e)] };
    }
  }
}

function randomPw() {
  const a = new Uint8Array(18); crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
}

self.onmessage = async (ev) => {
  const { id, op, bytes, opts = {} } = ev.data || {};
  try {
    const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let args;
    if (op === 'encrypt') {
      const user = String(opts.userPassword || '');
      if (!user) throw Object.assign(new Error('Enter a password.'), { code: 'no-password' });
      const restrict = !!(opts.noPrint || opts.noCopy || opts.noEdit);
      const owner = String(opts.ownerPassword || '') || (restrict ? randomPw() : user);
      args = ['--encrypt', '--user-password=' + user, '--owner-password=' + owner, '--bits=256'];
      if (opts.noPrint) args.push('--print=none');
      if (opts.noCopy) args.push('--extract=n');
      if (opts.noEdit) args.push('--modify=none');
      args.push('--', '/in.pdf', '/out.pdf');
    } else if (op === 'decrypt') {
      args = ['--password=' + String(opts.password || ''), '--decrypt', '/in.pdf', '/out.pdf'];
    } else if (op === 'optimize') {
      args = ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9',
        '--remove-unreferenced-resources=yes', '/in.pdf', '/out.pdf'];
    } else {
      throw Object.assign(new Error('Unknown operation ' + op), { code: 'failed' });
    }
    const r = await run(args, input);
    if (!r.out || !r.out.length) { const c = cleanError(r.err); self.postMessage({ id, ok: false, ...c }); return; }
    const outBytes = new Uint8Array(r.out);   // copy out of the WASM heap
    self.postMessage({ id, ok: true, bytes: outBytes, warnings: r.code === 3 }, [outBytes.buffer]);
  } catch (e) {
    self.postMessage({ id, ok: false, error: e.message || String(e), code: e.code || 'failed' });
  }
};
