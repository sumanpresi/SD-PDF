/* SD-PDF Password Protect — real PDF passwords, made on the device.
 * Uses qpdf (WebAssembly, in a worker: sd-pdf-qpdf-worker.js) to:
 *   - add a password with AES-256 encryption (the strongest standard PDF encryption), optionally
 *     blocking printing, copying or editing;
 *   - unlock password-protected PDFs when they are opened, so editing and saving work;
 *   - squeeze extra bytes out of "lossless" compression.
 * Nothing is uploaded. Exposes window.sdpdfQpdf. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- Worker client ----------
  let worker = null, seq = 0;
  const waiting = new Map();
  function getWorker() {
    if (worker) return worker;
    worker = new Worker('/sd-pdf-qpdf-worker.js');
    worker.onmessage = (ev) => {
      const m = ev.data || {}; const w = waiting.get(m.id); if (!w) return;
      waiting.delete(m.id);
      if (m.ok) w.resolve(m.bytes);
      else w.reject(Object.assign(new Error(m.error || 'qpdf failed'), { code: m.code || 'failed' }));
    };
    worker.onerror = (e) => {
      // The worker itself failed (e.g. the engine could not be downloaded): fail every waiting job.
      const err = Object.assign(new Error('The PDF security engine could not start. Check your connection and try again.'), { code: 'engine' });
      waiting.forEach(w => w.reject(err)); waiting.clear();
      try { worker.terminate(); } catch (x) {}
      worker = null;
      if (e && e.preventDefault) e.preventDefault();
    };
    return worker;
  }
  function call(op, bytes, opts, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const copy = new Uint8Array(bytes);   // the caller keeps its own bytes
      const timer = setTimeout(() => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        reject(Object.assign(new Error('This took too long. The PDF may be too large for this phone.'), { code: 'timeout' }));
      }, timeoutMs);
      waiting.set(id, { resolve: (b) => { clearTimeout(timer); resolve(b); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      try { getWorker().postMessage({ id, op, bytes: copy, opts: opts || {} }, [copy.buffer]); }
      catch (e) { clearTimeout(timer); waiting.delete(id); reject(e); }
    });
  }

  const api = {
    encrypt: (bytes, opts) => call('encrypt', bytes, opts),
    decrypt: (bytes, password) => call('decrypt', bytes, { password: password || '' }),
    optimize: (bytes) => call('optimize', bytes, {}),
    /* Called when a PDF is opened. If pdf.js says it is encrypted, returns the same PDF without
       encryption (using the password the person typed, or none for "owner password only" files),
       so every tool can edit and save it. Returns null when nothing needed doing or it failed. */
    async unlockIfEncrypted(rawBytes, pdfProxy, password) {
      try {
        const meta = await pdfProxy.getMetadata();
        if (!meta || !meta.info || !meta.info.EncryptFilterName) return null;
      } catch (e) { return null; }
      try {
        const out = await api.decrypt(rawBytes, password || '');
        return out && out.length > 8 ? out : null;
      } catch (e) {
        console.warn('SD-PDF: could not remove PDF encryption', e);
        return null;
      }
    }
  };
  window.sdpdfQpdf = api;

  // ---------- Password tool ----------
  function panel(body, doc) {
    if (!doc) { body.innerHTML = '<div class="text-xs text-slate-500">Open a PDF first.</div>'; return; }
    const unlocked = !!doc.unlockedFromPassword;
    body.innerHTML = `
      ${unlocked ? `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed"><strong>This PDF had a password.</strong> SD-PDF unlocked it so you can read and edit it. Copies you download or save have <strong>no password</strong> unless you add one below.</div>` : ''}
      <div class="p-3 rounded-xl bg-violet-50 border border-violet-200 text-xs text-violet-900 leading-relaxed">Adds a real PDF password with <strong>AES-256</strong> encryption. The file can only be opened with the password, in any PDF app. Done on this phone; nothing is uploaded.</div>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Password to open the PDF</span>
        <div class="flex gap-1.5"><input id="pp-pw" type="password" autocomplete="new-password" class="flex-1 min-w-0 px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-violet-500" />
        <button id="pp-eye" type="button" class="px-2.5 rounded-lg border border-slate-300 text-slate-600" title="Show password"><i data-lucide="eye" class="w-4 h-4"></i></button></div></label>
      <label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">Type it again</span>
        <input id="pp-pw2" type="password" autocomplete="new-password" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-violet-500" /></label>
      <div id="pp-strength" class="text-[11px] text-slate-500"></div>
      <details class="rounded-xl border border-slate-200 p-2.5 text-xs">
        <summary class="font-semibold text-slate-700 cursor-pointer">Restrictions (optional)</summary>
        <div class="space-y-1.5 mt-2">
          <label class="flex items-center gap-2"><input id="pp-noprint" type="checkbox" class="accent-violet-600" /> Block printing</label>
          <label class="flex items-center gap-2"><input id="pp-nocopy" type="checkbox" class="accent-violet-600" /> Block copying text and images</label>
          <label class="flex items-center gap-2"><input id="pp-noedit" type="checkbox" class="accent-violet-600" /> Block editing</label>
          <label class="block space-y-1 pt-1"><span class="text-slate-600">Permissions password (lifts the restrictions; leave empty to make one up)</span>
            <input id="pp-owner" type="password" autocomplete="new-password" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-violet-500" /></label>
          <div class="text-[11px] text-slate-500">Restrictions are honoured by most PDF apps but cannot stop every app.</div>
        </div>
      </details>
      <button id="pp-go" class="w-full py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"><i data-lucide="lock" class="w-4 h-4"></i>Download password-protected PDF</button>
      <div id="pp-msg"></div>`;
    const pw = $('pp-pw'), pw2 = $('pp-pw2'), msg = $('pp-msg');
    const say = (html, tone) => { msg.innerHTML = `<div class="p-2.5 rounded-xl bg-${tone}-50 border border-${tone}-200 text-xs text-${tone}-900">${html}</div>`; };
    $('pp-eye').onclick = () => { const t = pw.type === 'password' ? 'text' : 'password'; pw.type = t; pw2.type = t; };
    pw.addEventListener('input', () => {
      const v = pw.value; let s = 0;
      if (v.length >= 8) s++; if (v.length >= 12) s++; if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++; if (/\d/.test(v)) s++; if (/[^\w]/.test(v)) s++;
      $('pp-strength').textContent = v ? ['Very weak', 'Weak', 'Fair', 'Good', 'Strong', 'Very strong'][s] + ' password' : '';
    });
    $('pp-go').onclick = async () => {
      const a = pw.value, b = pw2.value;
      if (!a) { say('Enter a password.', 'rose'); pw.focus(); return; }
      if (a !== b) { say('The two passwords are different.', 'rose'); pw2.focus(); return; }
      const owner = $('pp-owner').value;
      if (owner && owner === a) { say('The permissions password must be different from the opening password.', 'rose'); return; }
      const btn = $('pp-go'); btn.disabled = true; const old = btn.innerHTML; btn.textContent = 'Encrypting…'; msg.innerHTML = '';
      try {
        const plain = await buildRealPdfBytes(doc);
        const enc = await api.encrypt(plain instanceof Uint8Array ? plain : new Uint8Array(plain), {
          userPassword: a, ownerPassword: owner,
          noPrint: $('pp-noprint').checked, noCopy: $('pp-nocopy').checked, noEdit: $('pp-noedit').checked
        });
        const name = doc.name.replace(/\.pdf$/i, '') + '_protected.pdf';
        triggerDownload(new Blob([enc], { type: 'application/pdf' }), name);
        say(`Downloaded <strong>${esc(name)}</strong> (${formatBytes(enc.byteLength)}). Keep the password safe: it cannot be recovered.`, 'emerald');
        showToast('Password-protected PDF downloaded', 'success');
        pw.value = ''; pw2.value = ''; $('pp-owner').value = ''; $('pp-strength').textContent = '';
      } catch (e) {
        say(esc(e.message || 'Could not add the password.'), 'rose');
      } finally { btn.disabled = false; btn.innerHTML = old; try { lucide.createIcons(); } catch (x) {} }
    };
  }
  window.sdpdfPasswordPanel = panel;

  function register() {
    if (!window.sdpdfRegisterTool) return false;
    window.sdpdfRegisterTool({ id: 'password', name: 'Password Protect', desc: 'AES-256 password, block print or copy', icon: 'lock', color: 'text-violet-700 bg-violet-50' }, panel);
    return true;
  }
  if (!register()) document.addEventListener('DOMContentLoaded', register);
})();
