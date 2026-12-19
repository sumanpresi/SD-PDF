/* SD-PDF Plus — extra Acrobat-style tools layered on top of the core app.
 * Loaded after the main inline script, so it can use its globals:
 * state, getActiveDoc, buildRealPdfBytes, handleLocalPdfUpload, pdfJsRegistry,
 * rawBytesRegistry, renderPageToOffscreenCanvas, ensureAllTextExtracted,
 * jumpToPage, showToast, openModal, closeModal, escapeHtml, formatBytes,
 * triggerDownload, renderAll, renderReaderHeader, renderToolPanel, schedulePersist.
 */
(function () {
  'use strict';

  // ---------- Settings ----------
  const DEFAULT_GOOGLE_CLIENT_ID = window.SDPDF_GOOGLE_CLIENT_ID || '';
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('sdpdf.' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('sdpdf.' + k, v); } catch (e) {} }
  };
  // Moved from the shared LifePilot sign-in setup to SD-PDF's own: forget the old saved client ID
  try { if (localStorage.getItem('sdpdf.googleClientId') === '802821811865-n3l99l05scl1k2pv3bs2uctrd129p7k8.apps.googleusercontent.com') { localStorage.removeItem('sdpdf.googleClientId'); sessionStorage.removeItem('sdpdf.gtoken'); } } catch (e) {}
  // One-time: drop any older custom Client ID saved on this device; the built-in SD-PDF one is
  // the one registered for https://sd-pdf.vercel.app (an old one causes "Error 400: origin_mismatch").
  try { if (!localStorage.getItem('sdpdf.cidReset1')) { const c = localStorage.getItem('sdpdf.googleClientId'); if (c && c !== DEFAULT_GOOGLE_CLIENT_ID) { localStorage.removeItem('sdpdf.googleClientId'); sessionStorage.removeItem('sdpdf.gtoken'); } localStorage.setItem('sdpdf.cidReset1', '1'); } } catch (e) {}
  const cfg = {
    get clientId() { return LS.get('googleClientId', DEFAULT_GOOGLE_CLIENT_ID); },
    get geminiKey() { return LS.get('geminiKey', ''); },
    get geminiModel() { return LS.get('geminiModel', 'gemini-2.5-flash'); }
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s ?? '')) : String(s ?? ''));
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  // ---------- Byte helpers ----------
  async function currentBytes(doc) {
    const bytes = await buildRealPdfBytes(doc);
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }
  async function openBytes(bytes, name, fromDoc) {
    const link = fromDoc && window.sdpdfDrive && window.sdpdfDrive.driveMap[fromDoc.id];
    if (link) name = link.name;                       // edited Drive file keeps its Drive name
    const file = new File([bytes], name.endsWith('.pdf') ? name : name + '.pdf', { type: 'application/pdf' });
    const before = state.docs[0] && state.docs[0].id;
    await handleLocalPdfUpload(file);
    const d = state.docs[0];
    if (link && d && d.id !== before) {
      // The edited version replaces the old tab and keeps saving to the same Drive file
      window.sdpdfDrive.driveMap[d.id] = { ...link, fp: '' };
      delete window.sdpdfDrive.driveMap[fromDoc.id]; window.sdpdfDrive.saveMap();
      state.openTabIds = state.openTabIds.filter(id => id !== fromDoc.id);
      renderAll();
      if (window.sdpdfDriveSync) window.sdpdfDriveSync.check(true);
    }
    return d;
  }
  const baseName = (doc) => doc.name.replace(/\.pdf$/i, '');
  window.sdpdfOpenBytes = openBytes;
  function parseRanges(text, max) {
    const out = [];
    String(text).split(',').map(s => s.trim()).filter(Boolean).forEach(part => {
      const m = part.match(/^(\d+)\s*(?:-\s*(\d+|end))?$/i);
      if (!m) return;
      const a = parseInt(m[1], 10);
      const b = m[2] ? (m[2].toLowerCase() === 'end' ? max : parseInt(m[2], 10)) : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= max && !out.includes(i - 1)) out.push(i - 1);
    });
    return out;
  }
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    return PDFLib.rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
  }
  function busy(btn, label) {
    if (!btn) return () => {};
    const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = label || 'Working…';
    return () => { btn.disabled = false; btn.innerHTML = old; icons(); };
  }

  // ---------- UI building blocks ----------
  const ui = {
    note: (html, tone = 'slate') => `<div class="p-3 rounded-xl bg-${tone}-50 border border-${tone}-200 text-xs text-${tone}-900 leading-relaxed">${html}</div>`,
    btn: (id, label, tone = 'blue', icon = '') => `<button id="${id}" class="w-full py-2.5 rounded-xl bg-${tone}-600 hover:bg-${tone}-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50">${icon ? `<i data-lucide="${icon}" class="w-4 h-4"></i>` : ''}${label}</button>`,
    btn2: (id, label, icon = '') => `<button id="${id}" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50">${icon ? `<i data-lucide="${icon}" class="w-4 h-4"></i>` : ''}${label}</button>`,
    input: (id, label, value = '', type = 'text', extra = '') => `<label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">${label}</span><input id="${id}" type="${type}" value="${esc(value)}" ${extra} class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-blue-500" /></label>`,
    select: (id, label, opts, val) => `<label class="block text-xs space-y-1"><span class="font-semibold text-slate-700">${label}</span><select id="${id}" class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${opts.map(([v, t]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`,
    pagesScope: (id) => ui.select(id, 'Apply to', [['all', 'All pages'], ['current', 'Current page'], ['range', 'Page range…']], 'all') + `<div id="${id}-range-wrap" class="hidden">${ui.input(id + '-range', 'Pages (e.g. 1-3, 5)', '')}</div>`
  };
  function wireScope(id) {
    const sel = $(id); if (!sel) return;
    sel.addEventListener('change', () => $(id + '-range-wrap').classList.toggle('hidden', sel.value !== 'range'));
  }
  function readScope(id, total) {
    const v = $(id).value;
    if (v === 'current') return [Math.min(state.currentPage, total - 1)];
    if (v === 'range') { const r = parseRanges($(id + '-range').value, total); return r.length ? r : null; }
    return Array.from({ length: total }, (_, i) => i);
  }

  // ---------- Tool registry ----------
  const TOOLS = [
    { id: 'drive', name: 'Google Drive', desc: 'Open PDFs from Drive, save back', icon: 'cloud', color: 'text-green-600 bg-green-50' },
    { id: 'assistant', name: 'Assistant', desc: 'Summary, ask questions, key terms', icon: 'sparkles', color: 'text-fuchsia-600 bg-fuchsia-50' },
    { id: 'liquid', name: 'Liquid Mode', desc: 'Reflow text to fit your screen', icon: 'droplets', color: 'text-sky-600 bg-sky-50' },
    { id: 'ocr', name: 'Recognize Text (OCR)', desc: 'Make scanned pages searchable', icon: 'scan-text', color: 'text-emerald-600 bg-emerald-50' },
    { id: 'outline', name: 'Outline', desc: "The PDF's own chapter bookmarks", icon: 'list-tree', color: 'text-indigo-600 bg-indigo-50' },
    { id: 'split', name: 'Split / Extract Pages', desc: 'By range or every N pages', icon: 'scissors', color: 'text-orange-600 bg-orange-50' },
    { id: 'insert', name: 'Insert Pages', desc: 'Add pages from another PDF', icon: 'file-plus', color: 'text-teal-600 bg-teal-50' },
    { id: 'crop', name: 'Crop Pages', desc: 'Trim page margins', icon: 'crop', color: 'text-lime-700 bg-lime-50' },
    { id: 'watermark', name: 'Watermark', desc: 'Text or picture, adjustable transparency', icon: 'droplet', color: 'text-cyan-600 bg-cyan-50' },
    { id: 'headerfooter', name: 'Page Numbers & Header', desc: 'Bates-style numbers, header, footer', icon: 'list-ordered', color: 'text-blue-600 bg-blue-50' },
    { id: 'stamp', name: 'Stamps', desc: 'Approved, Draft, Confidential…', icon: 'stamp', color: 'text-red-600 bg-red-50' },
    { id: 'images', name: 'Images / Camera to PDF', desc: 'Many photos into one PDF', icon: 'images', color: 'text-pink-600 bg-pink-50' },
    { id: 'properties', name: 'Document Properties', desc: 'Title, author, keywords', icon: 'info', color: 'text-slate-700 bg-slate-100' },
    { id: 'print', name: 'Print', desc: 'Print with Android print service', icon: 'printer', color: 'text-zinc-700 bg-zinc-100' },
    { id: 'settings', name: 'Settings', desc: 'Account, AI keys, display, install', icon: 'settings', color: 'text-gray-700 bg-gray-100' }
  ];
  const PANELS = {};
  // Lets the add-on files (password, form detection…) add their own tools to the list.
  window.sdpdfRegisterTool = (tool, panel) => {
    if (!tool || !tool.id || typeof panel !== 'function') return;
    const at = TOOLS.findIndex(t => t.id === 'settings');
    if (!TOOLS.some(t => t.id === tool.id)) TOOLS.splice(at < 0 ? TOOLS.length : at, 0, tool);
    PANELS[tool.id] = panel;
  };
  window.sdpdfTools = () => TOOLS.slice();

  // ---------- Override tool panel ----------
  const origRenderToolPanel = renderToolPanel;
  renderToolPanel = function () {
    const id = state.activePanel;
    if (id && PANELS[id]) {
      const panel = $('tool-panel'), title = $('tool-panel-title'), body = $('tool-panel-body');
      panel.classList.remove('hidden'); panel.classList.add('flex');
      const t = TOOLS.find(x => x.id === id);
      title.textContent = t ? t.name : 'Tool';
      body.innerHTML = '';
      try { PANELS[id](body, getActiveDoc()); } catch (e) { body.innerHTML = ui.note('Error: ' + esc(e.message), 'rose'); }
      icons();
      return;
    }
    origRenderToolPanel();
    if (id === 'all-tools') appendMoreTools();
  };

  function appendMoreTools() {
    const body = $('tool-panel-body'); if (!body || $('plus-tools-grid')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `<div id="plus-tools-head" class="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-1 pt-2">More tools</div><div id="plus-tools-grid" class="space-y-1.5 mt-1.5"></div>`;
    body.appendChild(wrap);
    const grid = $('plus-tools-grid');
    const draw = (f = '') => {
      grid.innerHTML = '';
      const list = TOOLS.filter(t => !f || (t.name + ' ' + t.desc).toLowerCase().includes(f));
      // No heading over an empty list (typing a search that matches none of these tools left
      // a lone "More tools" title).
      const head = $('plus-tools-head'); if (head) head.classList.toggle('hidden', !list.length);
      list.forEach(t => {
        const b = document.createElement('button');
        b.className = 'w-full flex items-center gap-3 p-2.5 rounded-xl hover:bg-slate-100 transition text-left';
        b.innerHTML = `<span class="w-9 h-9 rounded-xl ${t.color} flex items-center justify-center shrink-0"><i data-lucide="${t.icon}" class="w-4 h-4"></i></span><div class="min-w-0"><div class="font-semibold text-xs text-slate-900">${t.name}</div><div class="text-[11px] text-slate-500 truncate">${t.desc}</div></div>`;
        b.addEventListener('click', () => openTool(t.id));
        grid.appendChild(b);
      });
      icons();
    };
    draw();
    const filter = $('tools-filter-input');
    if (filter) filter.addEventListener('input', e => draw(e.target.value.trim().toLowerCase()));
  }

  function openTool(id) {
    if (id === 'settings' && window.sdpdfOpenSettings) { window.sdpdfOpenSettings(); return; }
    if (id === 'liquid') { openLiquidMode(); return; }
    if (id === 'print') { printDoc(getActiveDoc()); return; }
    state.view = 'reader';
    state.activePanel = id;
    renderAll();
  }
  window.sdpdfOpenTool = openTool;

  // =====================================================================
  // GOOGLE DRIVE
  // =====================================================================
  const drive = {
    token: null, expires: 0, tokenClient: null, user: null,
    driveMap: JSON.parse(LS.get('driveMap', '{}')), // docId -> {id, name}
    saveMap() { LS.set('driveMap', JSON.stringify(this.driveMap)); },
    signedIn() { return this.token && Date.now() < this.expires - 30000; },
    async ensureToken(prompt) {
      if (this.signedIn()) return this.token;
      if (!cfg.clientId) throw new Error('Add the Google OAuth Client ID in Settings › Account first.');
      await loadScript('https://accounts.google.com/gsi/client');
      for (let i = 0; i < 40 && !(window.google && google.accounts && google.accounts.oauth2); i++) await sleep(100);
      return new Promise((resolve, reject) => {
        this.tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: cfg.clientId,
          scope: 'https://www.googleapis.com/auth/drive openid email',
          ...(LS.get('googleHint', '') ? { login_hint: LS.get('googleHint', '') } : {}),
          callback: (resp) => {
            if (resp.error) { reject(new Error(resp.error_description || resp.error)); return; }
            this.token = resp.access_token; this.expires = Date.now() + (resp.expires_in || 3600) * 1000;
            try { sessionStorage.setItem('sdpdf.gtoken', JSON.stringify({ t: this.token, e: this.expires, c: cfg.clientId })); } catch (e) {}
            resolve(this.token);
          },
          error_callback: (err) => reject(new Error(err && err.message ? err.message : 'Google sign-in was closed'))
        });
        this.tokenClient.requestAccessToken({ prompt: prompt || '' });
      });
    },
    async api(path, opts = {}) {
      const token = await this.ensureToken();
      const res = await fetch(path.startsWith('http') ? path : 'https://www.googleapis.com/drive/v3/' + path, {
        ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) }
      });
      if (res.status === 401) { this.token = null; throw new Error('Google session expired — sign in again.'); }
      if (!res.ok) { let msg = res.statusText; try { msg = (await res.json()).error.message; } catch (e) {} throw new Error(msg); }
      return res;
    },
    async whoami() {
      const r = await this.api('about?fields=user(emailAddress,displayName)');
      this.user = (await r.json()).user;
      if (this.user && this.user.emailAddress) LS.set('googleHint', this.user.emailAddress);   // pre-select this account next time
      return this.user;
    },
    async list(query, pageToken) {
      let q = "mimeType='application/pdf' and trashed=false";
      if (query) q += ` and name contains '${query.replace(/'/g, "\\'")}'`;
      const params = new URLSearchParams({ q, pageSize: '40', orderBy: query ? 'name' : 'modifiedTime desc', fields: 'nextPageToken,files(id,name,size,modifiedTime,owners(displayName))', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
      if (pageToken) params.set('pageToken', pageToken);
      return (await this.api('files?' + params)).json();
    },
    async download(id) {
      const r = await this.api(`files/${id}?alt=media&supportsAllDrives=true`);
      return new Uint8Array(await r.arrayBuffer());
    },
    async folderId() {
      const cached = LS.get('driveFolderId', '');
      if (cached) {
        try { const r = await this.api(`files/${cached}?fields=id,trashed`); const j = await r.json(); if (!j.trashed) return cached; } catch (e) {}
      }
      const q = encodeURIComponent("name='SD-PDF' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents");
      const found = await (await this.api(`files?q=${q}&fields=files(id)`)).json();
      let id = found.files && found.files[0] && found.files[0].id;
      if (!id) {
        const r = await this.api('files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'SD-PDF', mimeType: 'application/vnd.google-apps.folder' }) });
        id = (await r.json()).id;
      }
      LS.set('driveFolderId', id); return id;
    },
    async upload(bytes, name, existingId) {
      const meta = existingId ? {} : { name, parents: [await this.folderId()], mimeType: 'application/pdf' };
      const boundary = 'sdpdf' + Math.random().toString(36).slice(2);
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`,
        bytes, `\r\n--${boundary}--`
      ]);
      const url = existingId
        ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true';
      const r = await this.api(url, { method: existingId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
      return r.json();
    }
  };
  window.sdpdfDrive = drive; window.sdpdfCfg = cfg;
  try { const t = JSON.parse(sessionStorage.getItem('sdpdf.gtoken') || 'null'); if (t && t.e > Date.now() && t.c === cfg.clientId) { drive.token = t.t; drive.expires = t.e; } else sessionStorage.removeItem('sdpdf.gtoken'); } catch (e) {}

  async function openFromDrive(file) {
    // Already open and unchanged in Drive? Just switch to it.
    const existing = Object.keys(drive.driveMap).find(id => drive.driveMap[id].id === file.id && state.docs.some(d => d.id === id));
    if (existing) {
      const m = drive.driveMap[existing];
      if (!file.modifiedTime || !m.mt || m.mt === file.modifiedTime || m.mine === file.modifiedTime) {
        state.activePanel = null; openDocument(existing); return;
      }
      // Changed in Drive since it was opened here: replace the local copy with the newer one
      delete drive.driveMap[existing]; drive.saveMap();
      state.openTabIds = state.openTabIds.filter(id => id !== existing);
      state.docs = state.docs.filter(d => d.id !== existing);
    }
    showToast(`Opening ${file.name} from Drive…`);
    const bytes = await drive.download(file.id);
    state.activePanel = null;                         // go straight to the document
    const before = state.docs[0] && state.docs[0].id;
    const fileObj = new File([bytes], file.name, { type: 'application/pdf' });
    await handleLocalPdfUpload(fileObj);
    const d = state.docs[0];
    if (d && d.id !== before) {
      drive.driveMap[d.id] = { id: file.id, name: file.name, mt: file.modifiedTime || '', fp: driveSync.fingerprint(d) };
      drive.saveMap(); renderAll();
      // Re-take the baseline once the first render has settled (form fields etc.), so merely opening never re-uploads
      setTimeout(() => { const m = drive.driveMap[d.id]; if (m && !driveSync.dirtySince(d)) { m.fp = driveSync.fingerprint(d); drive.saveMap(); } }, 1500);
    }
  }

  // =====================================================================
  // DRIVE AUTO-SAVE — edits to a PDF opened from Drive are written back to the same file
  // =====================================================================
  const driveSync = (() => {
    let timer = null, busyNow = false, again = false, status = {};   // docId -> 'saving' | 'saved' | 'error' | 'signin'
    const on = () => LS.get('driveAutoSave', '1') === '1';
    function hash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + ':' + str.length; }
    function fingerprint(d) {
      try {
        return hash(JSON.stringify({
          p: d.pages.map(p => [p.id, p.rotation, p.annotations, p.sourcePdfDocId, p.sourcePageNumber]),
          c: d.comments, f: state.formValues[d.id] || null, m: d.metadata, b: d.bookmarks, s: d.sizeLabel, t: d.textEdits || null
        }));
      } catch (e) { return ''; }
    }
    function badge() {
      let b = $('pl-drive-sync');
      const anchor = $('pl-save-state') || $('btn-toggle-search');
      if (!b && anchor) {
        b = document.createElement('button'); b.id = 'pl-drive-sync';
        b.className = 'text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap flex items-center gap-1';
        b.onclick = () => { const d = getActiveDoc(); if (status[d.id] === 'signin' || status[d.id] === 'error') saveNow(d, true); };
        anchor.parentNode.insertBefore(b, anchor);
      }
      if (!b) return;
      let d; try { d = state.view === 'reader' ? getActiveDoc() : null; } catch (e) { d = null; }
      const link = d && drive.driveMap[d.id];
      if (!link) { b.style.display = 'none'; return; }
      b.style.display = '';
      const st = status[d.id] || 'saved';
      const look = {
        saving: ['☁ Saving…', 'bg-blue-50 text-blue-700'],
        saved: ['☁ In Drive', 'text-green-700'],
        error: ['☁ Not saved — tap to retry', 'bg-rose-100 text-rose-800'],
        signin: ['☁ Tap to save to Drive', 'bg-amber-100 text-amber-900'],
        off: ['☁ Auto-save off', 'text-slate-500']
      }[on() ? st : (st === 'saving' ? st : 'off')];
      b.textContent = look[0];
      b.className = 'text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap ' + look[1];
      b.title = 'Linked to Google Drive: ' + link.name;
    }
    async function saveNow(d, userTap) {
      const link = drive.driveMap[d.id]; if (!link) return;
      if (!navigator.onLine) { status[d.id] = 'error'; badge(); return; }
      if (!drive.signedIn() && !userTap) { status[d.id] = 'signin'; badge(); return; }   // sign-in pop-ups need a tap
      status[d.id] = 'saving'; badge();
      try {
        const fp = fingerprint(d);
        const bytes = await currentBytes(d);
        const r = await drive.upload(bytes, link.name, link.id);
        let mt = '';
        try { mt = (await (await drive.api(`files/${link.id}?fields=modifiedTime&supportsAllDrives=true`)).json()).modifiedTime || ''; } catch (e) {}
        drive.driveMap[d.id] = { ...link, name: (r && r.name) || link.name, fp, mt, mine: mt };
        drive.saveMap();
        status[d.id] = 'saved';
      } catch (e) {
        status[d.id] = drive.signedIn() ? 'error' : 'signin';
        if (userTap) showToast('Drive save failed: ' + e.message, 'error');
      }
      badge();
    }
    async function run() {
      if (busyNow) { again = true; return; }
      busyNow = true;
      try {
        for (const d of state.docs) {
          const link = drive.driveMap[d.id]; if (!link) continue;
          if (link.fp === undefined || (link.fp && fingerprint(d) === link.fp)) continue;
          await saveNow(d, false);
        }
      } finally { busyNow = false; }
      if (again) { again = false; check(); }
    }
    function check(soon) {
      badge();
      if (!on() || !Object.keys(drive.driveMap).length) return;
      clearTimeout(timer); timer = setTimeout(run, soon ? 300 : 2500);
    }
    // Every change in SD-PDF goes through schedulePersist: use it as the "something changed" signal
    try { const prev = schedulePersist; schedulePersist = function () { const r = prev.apply(this, arguments); check(); return r; }; } catch (e) {}
    try { const prevRA = renderAll; renderAll = function () { const r = prevRA.apply(this, arguments); badge(); return r; }; } catch (e) {}
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && on()) { clearTimeout(timer); run(); } });
    window.addEventListener('online', () => check(true));
    let userEdits = {};   // docId -> true once the person has tapped/typed in the reader
    document.addEventListener('pointerdown', (e) => { try { if (e.target.closest && e.target.closest('#pdf-viewport, #tool-panel, #floating-quick-tools')) userEdits[getActiveDoc().id] = true; } catch (er) {} }, true);
    const dirtySince = (d) => !!userEdits[d.id];
    // Links made before auto-save existed: take today's state as the starting point
    setTimeout(() => { let ch = false; Object.keys(drive.driveMap).forEach(id => { const d = state.docs.find(x => x.id === id); if (d && drive.driveMap[id].fp === undefined) { drive.driveMap[id].fp = fingerprint(d); ch = true; } }); if (ch) drive.saveMap(); badge(); }, 2500);
    return { fingerprint, check, badge, saveNow, on, dirtySince };
  })();
  window.sdpdfDriveSync = driveSync;

  PANELS.drive = (body, doc) => {
    if (!navigator.onLine) { body.innerHTML = ui.note('You are offline. Google Drive needs the internet — connect and open this again. Everything else in SD-PDF works offline.', 'amber'); return; }
    const linked = drive.driveMap[doc.id];
    if (!cfg.clientId) {
      body.innerHTML = ui.note('Google Drive needs the SD-PDF Google sign-in Client ID. Add it in <strong>Settings › Account</strong>.', 'amber') + ui.btn('pl-go-settings', 'Open Settings', 'slate', 'settings');
      $('pl-go-settings').onclick = () => openTool('settings');
      return;
    }
    body.innerHTML = `
      <div id="pl-drive-account" class="p-3 rounded-xl bg-green-50 border border-green-200 text-xs text-green-900 flex items-center justify-between gap-2">
        <span>${drive.signedIn() ? 'Connected to Google Drive' : 'Not signed in'}</span>
        <button id="pl-drive-signin" class="px-3 py-1.5 rounded-full bg-green-600 text-white font-bold">${drive.signedIn() ? 'Switch' : 'Sign in'}</button>
      </div>
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
        <div class="text-[10px] font-bold uppercase text-slate-400">Current document</div>
        <div class="font-semibold text-xs truncate">${esc(doc.name)}</div>
        ${linked ? `<div class="text-[11px] text-green-700 leading-relaxed">This is <strong>${esc(linked.name)}</strong> from your Drive. ${driveSync.on() ? 'Every change is saved to this same Drive file automatically — no copies.' : 'Auto-save is off: tap “Save to Drive now”.'}</div>
        <div class="grid grid-cols-2 gap-2">
          <button id="pl-drive-save-over" class="py-2 rounded-lg bg-slate-900 text-white text-xs font-bold">Save to Drive now</button>
          <button id="pl-drive-auto" class="py-2 rounded-lg border border-slate-300 text-xs font-bold">Auto-save: ${driveSync.on() ? 'On' : 'Off'}</button>
        </div>` : `<div class="text-[11px] text-slate-500">This PDF is on your phone, not in Drive.</div>
        <button id="pl-drive-save-copy" class="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-bold">Upload to Drive</button>`}
      </div>
      <div class="relative"><i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"></i><input id="pl-drive-q" placeholder="Search PDFs in your Drive…" class="w-full pl-9 pr-3 py-2 text-xs bg-slate-100 rounded-xl outline-none focus:bg-white" /></div>
      <div id="pl-drive-list" class="space-y-1.5"><div class="text-xs text-slate-500">${drive.signedIn() ? 'Loading…' : 'Sign in to see your PDFs.'}</div></div>
      <button id="pl-drive-more" class="hidden w-full py-2 text-xs font-semibold text-slate-600">Load more</button>`;

    let nextToken = null, q = '';
    const listEl = $('pl-drive-list');
    async function load(append) {
      try {
        if (!append) listEl.innerHTML = '<div class="text-xs text-slate-500">Loading…</div>';
        const res = await drive.list(q, append ? nextToken : null);
        nextToken = res.nextPageToken || null;
        if (!append) listEl.innerHTML = '';
        if (!res.files.length && !append) listEl.innerHTML = '<div class="text-xs text-slate-500">No PDFs found.</div>';
        res.files.forEach(f => {
          const b = document.createElement('button');
          b.className = 'w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-left';
          b.innerHTML = `<span class="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0"><i data-lucide="file-text" class="w-4 h-4"></i></span><div class="min-w-0 flex-1"><div class="font-semibold text-xs truncate">${esc(f.name)}</div><div class="text-[10px] text-slate-500">${f.size ? formatBytes(+f.size) : ''} · ${new Date(f.modifiedTime).toLocaleDateString()}</div></div>`;
          b.onclick = async () => { try { await openFromDrive(f); } catch (e) { showToast(e.message, 'error'); } };
          listEl.appendChild(b);
        });
        $('pl-drive-more').classList.toggle('hidden', !nextToken);
        icons();
      } catch (e) { listEl.innerHTML = ui.note(esc(e.message), 'rose'); }
    }
    $('pl-drive-signin').onclick = async () => {
      try { await drive.ensureToken('select_account'); if (drive.signedIn()) { drive.token = drive.token; } const u = await drive.whoami(); $('pl-drive-account').querySelector('span').textContent = 'Connected: ' + (u.emailAddress || ''); load(); }
      catch (e) { showToast(e.message, 'error'); }
    };
    if (drive.signedIn()) { load(); drive.whoami().then(u => { const s = $('pl-drive-account'); if (s) s.querySelector('span').textContent = 'Connected: ' + u.emailAddress; }).catch(() => {}); }
    let t; $('pl-drive-q').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); load(); }, 350); });
    $('pl-drive-more').onclick = () => load(true);
    if ($('pl-drive-save-copy')) $('pl-drive-save-copy').onclick = async (e) => {
      const done = busy(e.currentTarget, 'Uploading…');
      try { const bytes = await currentBytes(doc); const r = await drive.upload(bytes, doc.name); drive.driveMap[doc.id] = { id: r.id, name: r.name, fp: driveSync.fingerprint(doc) }; drive.saveMap(); showToast(`Uploaded to Drive › SD-PDF › ${r.name}. Changes now save there automatically.`, 'success'); renderToolPanel(); driveSync.badge(); }
      catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
    if ($('pl-drive-save-over')) $('pl-drive-save-over').onclick = async (e) => {
      const done = busy(e.currentTarget, 'Saving…');
      try { await driveSync.saveNow(doc, true); if (drive.driveMap[doc.id] && drive.driveMap[doc.id].mine) showToast('Saved to Drive', 'success'); }
      finally { done(); }
    };
    if ($('pl-drive-auto')) $('pl-drive-auto').onclick = () => { LS.set('driveAutoSave', driveSync.on() ? '0' : '1'); showToast(driveSync.on() ? 'Drive auto-save on' : 'Drive auto-save off'); renderToolPanel(); driveSync.check(true); };
  };

  // =====================================================================
  // OCR (tesseract.js, runs in the browser)
  // =====================================================================
  // OCR engine shipped with the app (was loaded from a CDN); only language data is downloaded.
  const TESS_DIR = '/vendor/tesseract-5.1.1/';
  let ocrWorker = null, ocrLang = null;
  async function getOcrWorker(lang, onProgress) {
    await loadScript(TESS_DIR + 'tesseract.min.js');
    if (ocrWorker && ocrLang === lang) return ocrWorker;
    if (ocrWorker) { try { await ocrWorker.terminate(); } catch (e) {} }
    ocrWorker = await Tesseract.createWorker(lang, 1, { workerPath: TESS_DIR + 'worker.min.js', corePath: TESS_DIR + 'core', workerBlobURL: false, logger: m => onProgress && onProgress(m) });
    ocrLang = lang; return ocrWorker;
  }
  PANELS.ocr = (body, doc) => window.sdpdfOcrPanel(body, doc);

  // =====================================================================
  // LIQUID MODE — reflowed reading view
  // =====================================================================
  async function extractStructured(doc) {
    const blocks = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const p = doc.pages[i];
      const proxy = p.sourcePdfDocId && pdfJsRegistry[p.sourcePdfDocId];
      if (proxy && !p.ocr) {
        try {
          const pg = await proxy.getPage(p.sourcePageNumber);
          const tc = await pg.getTextContent();
          const lines = []; let cur = null;
          tc.items.forEach(it => {
            if (!it.str) { if (it.hasEOL && cur) cur.eol = true; return; }
            const y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10;
            if (!cur || Math.abs(cur.y - y) > h * 0.5) { cur = { y, h, text: it.str, eol: it.hasEOL }; lines.push(cur); }
            else { cur.text += (cur.text.endsWith(' ') || it.str.startsWith(' ') ? '' : ' ') + it.str; cur.h = Math.max(cur.h, h); }
          });
          if (!lines.length) { if (p.plainText) blocks.push({ page: i, type: 'p', text: p.plainText }); continue; }
          const hs = lines.map(l => l.h).sort((a, b) => a - b), med = hs[Math.floor(hs.length / 2)] || 10;
          let para = null, prevY = null;
          lines.forEach(l => {
            const t = l.text.replace(/\s+/g, ' ').trim(); if (!t) return;
            const isHead = l.h > med * 1.25 && t.length < 140;
            const gap = prevY == null ? 0 : Math.abs(prevY - l.y);
            if (isHead) { blocks.push({ page: i, type: 'h', text: t }); para = null; }
            else if (!para || gap > med * 1.9 || /^([•\-–▪●]|\d+[.)])\s/.test(t)) { para = { page: i, type: 'p', text: t }; blocks.push(para); }
            else { para.text = para.text.endsWith('-') ? para.text.slice(0, -1) + t : para.text + ' ' + t; }
            prevY = l.y;
          });
          continue;
        } catch (e) {}
      }
      const txt = (p.plainText || '').trim();
      if (txt) txt.split(/\n\s*\n/).forEach(par => blocks.push({ page: i, type: 'p', text: par.replace(/\s*\n\s*/g, ' ') }));
    }
    return blocks;
  }

  async function openLiquidMode() {
    const doc = getActiveDoc();
    if (doc.locked && !state.unlockedDocIds.has(doc.id)) { showToast('Unlock the document first', 'error'); return; }
    let ov = $('pl-liquid');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'pl-liquid';
      ov.className = 'fixed inset-0 z-[60] flex flex-col';
      document.body.appendChild(ov);
    }
    const prefs = { size: +LS.get('lqSize', 18), lh: +LS.get('lqLh', 1.7), theme: LS.get('lqTheme', state.theme || 'light'), font: LS.get('lqFont', 'serif') };
    const themes = { light: ['#ffffff', '#1f2937'], sepia: ['#FAF3E0', '#3B2F2F'], dark: ['#111827', '#e5e7eb'] };
    ov.innerHTML = `
      <div class="flex items-center gap-1 px-2 h-12 border-b border-black/10 shrink-0" id="pl-lq-bar">
        <button id="pl-lq-close" class="p-2 rounded-full hover:bg-black/10" title="Close"><i data-lucide="x" class="w-5 h-5"></i></button>
        <div class="font-bold text-sm truncate flex-1">${esc(doc.name)}</div>
        <button id="pl-lq-toc" class="p-2 rounded-full hover:bg-black/10" title="Contents"><i data-lucide="list" class="w-5 h-5"></i></button>
        <button id="pl-lq-speak" class="p-2 rounded-full hover:bg-black/10" title="Read aloud"><i data-lucide="headphones" class="w-5 h-5"></i></button>
        <button id="pl-lq-opts" class="p-2 rounded-full hover:bg-black/10" title="Text settings"><i data-lucide="type" class="w-5 h-5"></i></button>
      </div>
      <div id="pl-lq-optpanel" class="hidden px-4 py-3 border-b border-black/10 space-y-2 text-xs">
        <div class="flex items-center gap-2"><span class="w-20">Text size</span><button data-lq="size-" class="px-3 py-1 rounded-lg border">A−</button><span id="pl-lq-sz" class="w-8 text-center">${prefs.size}</span><button data-lq="size+" class="px-3 py-1 rounded-lg border">A+</button></div>
        <div class="flex items-center gap-2"><span class="w-20">Spacing</span><input id="pl-lq-lh" type="range" min="1.3" max="2.2" step="0.1" value="${prefs.lh}" class="flex-1" /></div>
        <div class="flex items-center gap-2"><span class="w-20">Font</span><button data-lq="font-serif" class="px-3 py-1 rounded-lg border" style="font-family:Georgia,serif">Serif</button><button data-lq="font-sans" class="px-3 py-1 rounded-lg border">Sans</button></div>
        <div class="flex items-center gap-2"><span class="w-20">Theme</span><button data-lq="theme-light" class="px-3 py-1 rounded-lg border bg-white text-black">Light</button><button data-lq="theme-sepia" class="px-3 py-1 rounded-lg border" style="background:#FAF3E0;color:#3B2F2F">Sepia</button><button data-lq="theme-dark" class="px-3 py-1 rounded-lg border bg-gray-900 text-white">Dark</button></div>
      </div>
      <div id="pl-lq-tocpanel" class="hidden px-4 py-3 border-b border-black/10 max-h-[40vh] overflow-y-auto text-sm space-y-1"></div>
      <div id="pl-lq-scroll" class="flex-1 overflow-y-auto"><article id="pl-lq-body" class="max-w-2xl mx-auto px-5 py-6 select-text"><div class="text-sm opacity-60">Reflowing ${doc.pages.length} page(s)…</div></article></div>`;
    const apply = () => {
      const [bg, fg] = themes[prefs.theme] || themes.light;
      ov.style.background = bg; ov.style.color = fg;
      const art = $('pl-lq-body');
      art.style.fontSize = prefs.size + 'px'; art.style.lineHeight = prefs.lh;
      art.style.fontFamily = prefs.font === 'serif' ? 'Georgia, "Noto Serif", serif' : 'system-ui, Roboto, sans-serif';
      $('pl-lq-sz').textContent = prefs.size;
      LS.set('lqSize', prefs.size); LS.set('lqLh', prefs.lh); LS.set('lqTheme', prefs.theme); LS.set('lqFont', prefs.font);
    };
    apply(); icons();
    const close = () => { speechSynthesis.cancel(); ov.remove(); };
    $('pl-lq-close').onclick = close;
    $('pl-lq-opts').onclick = () => { $('pl-lq-optpanel').classList.toggle('hidden'); $('pl-lq-tocpanel').classList.add('hidden'); };
    $('pl-lq-toc').onclick = () => { $('pl-lq-tocpanel').classList.toggle('hidden'); $('pl-lq-optpanel').classList.add('hidden'); };
    ov.querySelectorAll('[data-lq]').forEach(b => b.onclick = () => {
      const a = b.dataset.lq;
      if (a === 'size-') prefs.size = Math.max(12, prefs.size - 1);
      else if (a === 'size+') prefs.size = Math.min(34, prefs.size + 1);
      else if (a.startsWith('font-')) prefs.font = a.slice(5);
      else if (a.startsWith('theme-')) prefs.theme = a.slice(6);
      apply();
    });
    $('pl-lq-lh').oninput = (e) => { prefs.lh = +e.target.value; apply(); };

    const blocks = await extractStructured(doc);
    const art = $('pl-lq-body');
    if (!blocks.length) {
      art.innerHTML = `<p class="opacity-70">No text found in this PDF. If it is a scan or photo, run <strong>Recognize Text (OCR)</strong> first.</p><button id="pl-lq-ocr" class="mt-4 px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold">Open OCR</button>`;
      $('pl-lq-ocr').onclick = () => { close(); openTool('ocr'); };
      return;
    }
    let lastPage = -1, html = '';
    const toc = [];
    blocks.forEach((b, k) => {
      if (b.page !== lastPage) { html += `<div class="text-[11px] uppercase tracking-wider opacity-40 mt-6 mb-2" data-pg="${b.page}">Page ${b.page + 1}</div>`; lastPage = b.page; }
      if (b.type === 'h') { toc.push({ k, text: b.text, page: b.page }); html += `<h2 id="lq-b${k}" data-k="${k}" class="font-bold mt-5 mb-2" style="font-size:1.25em;line-height:1.3">${esc(b.text)}</h2>`; }
      else html += `<p id="lq-b${k}" data-k="${k}" class="mb-4">${esc(b.text)}</p>`;
    });
    art.innerHTML = html;
    const tocEl = $('pl-lq-tocpanel');
    tocEl.innerHTML = toc.length ? toc.map(t => `<button data-goto="${t.k}" class="block w-full text-left py-1 hover:underline">${esc(t.text)} <span class="opacity-40 text-xs">p.${t.page + 1}</span></button>`).join('') : '<div class="opacity-60 text-xs">No headings detected.</div>';
    tocEl.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => { $('lq-b' + b.dataset.goto).scrollIntoView({ behavior: 'smooth' }); tocEl.classList.add('hidden'); });

    // Read aloud with paragraph highlight
    let speaking = false;
    $('pl-lq-speak').onclick = () => {
      if (speaking) { speaking = false; speechSynthesis.cancel(); art.querySelectorAll('.pl-lq-hl').forEach(e => e.classList.remove('pl-lq-hl')); return; }
      speaking = true;
      const els = Array.from(art.querySelectorAll('[data-k]'));
      const scrollTop = $('pl-lq-scroll').getBoundingClientRect().top;
      let start = els.findIndex(e => e.getBoundingClientRect().top >= scrollTop); if (start < 0) start = 0;
      const speakNext = (i) => {
        if (!speaking || i >= els.length) { speaking = false; return; }
        art.querySelectorAll('.pl-lq-hl').forEach(e => e.classList.remove('pl-lq-hl'));
        els[i].classList.add('pl-lq-hl'); els[i].scrollIntoView({ behavior: 'smooth', block: 'center' });
        const u = new SpeechSynthesisUtterance(els[i].textContent); u.rate = state.speechRate || 1;
        u.onend = () => speakNext(i + 1); u.onerror = () => { speaking = false; };
        speechSynthesis.speak(u);
      };
      speakNext(start);
    };
  }
  window.sdpdfOpenLiquid = openLiquidMode;

  // =====================================================================
  // OUTLINE (PDF bookmarks)
  // =====================================================================
  PANELS.outline = (body, doc) => {
    const proxy = pdfJsRegistry[doc.id];
    if (!proxy) { body.innerHTML = ui.note('This document has no original PDF outline.', 'slate'); return; }
    body.innerHTML = '<div class="text-xs text-slate-500">Reading outline…</div>';
    proxy.getOutline().then(async outline => {
      if (!outline || !outline.length) { body.innerHTML = ui.note("This PDF has no built-in chapter bookmarks. Use <strong>Bookmarks</strong> in the left rail to add your own, or open Liquid Mode's contents list.", 'slate'); return; }
      body.innerHTML = '<div id="pl-outline" class="space-y-0.5"></div>';
      const root = $('pl-outline');
      const goTo = async (item) => {
        try {
          let dest = item.dest;
          if (typeof dest === 'string') dest = await proxy.getDestination(dest);
          if (!dest) { if (item.url) window.open(item.url, '_blank'); return; }
          const idx = typeof dest[0] === 'object' ? await proxy.getPageIndex(dest[0]) : dest[0];
          const target = doc.pages.findIndex(p => p.sourcePdfDocId === doc.id && p.sourcePageNumber === idx + 1);
          if (target >= 0) { jumpToPage(target); if (window.innerWidth < 768) { state.activePanel = null; renderToolPanel(); } }
          else showToast('That page was removed from this document', 'error');
        } catch (e) { showToast('Could not open bookmark', 'error'); }
      };
      const draw = (items, depth, parent) => items.forEach(it => {
        const row = document.createElement('div');
        const hasKids = it.items && it.items.length;
        row.innerHTML = `<div class="flex items-center" style="padding-left:${depth * 14}px">${hasKids ? '<button class="pl-ol-tg p-1 text-slate-400"><i data-lucide="chevron-down" class="w-3.5 h-3.5"></i></button>' : '<span class="w-6"></span>'}<button class="pl-ol-go flex-1 text-left py-1.5 px-1 rounded-lg hover:bg-slate-100 text-xs ${depth === 0 ? 'font-semibold' : ''}">${esc(it.title)}</button></div><div class="pl-ol-kids"></div>`;
        parent.appendChild(row);
        row.querySelector('.pl-ol-go').onclick = () => goTo(it);
        if (hasKids) {
          const kids = row.querySelector('.pl-ol-kids'); draw(it.items, depth + 1, kids);
          row.querySelector('.pl-ol-tg').onclick = () => kids.classList.toggle('hidden');
        }
      });
      draw(outline, 0, root); icons();
    }).catch(e => { body.innerHTML = ui.note('Could not read outline: ' + esc(e.message), 'rose'); });
  };

  // =====================================================================
  // SPLIT / EXTRACT
  // =====================================================================
  PANELS.split = (body, doc) => {
    const n = doc.pages.length;
    body.innerHTML = ui.note(`<strong>${esc(doc.name)}</strong> has ${n} page(s). New files open as new tabs; you can also download them.`, 'orange') +
      ui.select('pl-sp-mode', 'How to split', [['range', 'Extract a page range'], ['every', 'Split every N pages'], ['each', 'Every page as its own file'], ['odd', 'Odd pages only'], ['even', 'Even pages only']], 'range') +
      `<div id="pl-sp-range-w">${ui.input('pl-sp-range', 'Pages (e.g. 1-3, 7, 10-end)', `1-${Math.min(n, 2)}`)}</div>` +
      `<div id="pl-sp-every-w" class="hidden">${ui.input('pl-sp-every', 'Pages per file', '2', 'number', 'min="1"')}</div>` +
      `<label class="flex items-center gap-2 text-xs"><input id="pl-sp-dl" type="checkbox" class="accent-orange-600" /> Download the files too</label>` +
      ui.btn('pl-sp-run', 'Split', 'orange', 'scissors');
    const mode = $('pl-sp-mode');
    mode.onchange = () => { $('pl-sp-range-w').classList.toggle('hidden', mode.value !== 'range'); $('pl-sp-every-w').classList.toggle('hidden', mode.value !== 'every'); };
    $('pl-sp-run').onclick = async (e) => {
      const done = busy(e.currentTarget, 'Splitting…');
      try {
        const groups = [];
        const all = Array.from({ length: n }, (_, i) => i);
        if (mode.value === 'range') { const r = parseRanges($('pl-sp-range').value, n); if (!r.length) throw new Error('Enter valid page numbers'); groups.push(r); }
        else if (mode.value === 'every') { const k = Math.max(1, parseInt($('pl-sp-every').value, 10) || 1); for (let i = 0; i < n; i += k) groups.push(all.slice(i, i + k)); }
        else if (mode.value === 'each') all.forEach(i => groups.push([i]));
        else if (mode.value === 'odd') groups.push(all.filter(i => i % 2 === 0));
        else groups.push(all.filter(i => i % 2 === 1));
        if (groups.length > 30 && !confirm(`This makes ${groups.length} files. Continue?`)) return;
        const src = await PDFLib.PDFDocument.load(await currentBytes(doc), { ignoreEncryption: true });
        for (let g = 0; g < groups.length; g++) {
          const out = await PDFLib.PDFDocument.create();
          (await out.copyPages(src, groups[g])).forEach(p => out.addPage(p));
          const label = groups[g].length === 1 ? `p${groups[g][0] + 1}` : `p${groups[g][0] + 1}-${groups[g][groups[g].length - 1] + 1}`;
          const bytes = await out.save(); const name = `${baseName(doc)}_${label}.pdf`;
          if ($('pl-sp-dl').checked) triggerDownload(new Blob([bytes], { type: 'application/pdf' }), name);
          if (groups.length <= 5 || g === 0) await openBytes(bytes, name);
        }
        showToast(`Created ${groups.length} file(s)`, 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // =====================================================================
  // INSERT PAGES FROM ANOTHER PDF
  // =====================================================================
  PANELS.insert = (body, doc) => {
    const n = doc.pages.length;
    body.innerHTML = ui.note('Pick a PDF (from this phone, or one already open) and choose where its pages go.', 'teal') +
      ui.select('pl-in-src', 'Pages from', [['file', 'A PDF on this phone…'], ...state.docs.filter(d => d.id !== doc.id).map(d => [d.id, d.name])], 'file') +
      ui.input('pl-in-pages', 'Which pages of that PDF (blank = all)', '') +
      ui.select('pl-in-pos', 'Insert', [['end', 'At the end'], ['start', 'At the beginning'], ['after', 'After the current page (' + (state.currentPage + 1) + ')']], 'end') +
      ui.btn('pl-in-run', 'Insert pages', 'teal', 'file-plus');
    $('pl-in-run').onclick = async (e) => {
      const done = busy(e.currentTarget, 'Inserting…');
      try {
        let otherBytes;
        const srcSel = $('pl-in-src').value;
        if (srcSel === 'file') {
          const f = await pickFile('application/pdf'); if (!f) return;
          otherBytes = new Uint8Array(await f.arrayBuffer());
        } else otherBytes = await currentBytes(state.docs.find(d => d.id === srcSel));
        const main = await PDFLib.PDFDocument.load(await currentBytes(doc), { ignoreEncryption: true });
        const other = await PDFLib.PDFDocument.load(otherBytes, { ignoreEncryption: true });
        let idxs = parseRanges($('pl-in-pages').value, other.getPageCount()); if (!idxs.length) idxs = other.getPageIndices();
        const copied = await main.copyPages(other, idxs);
        const pos = $('pl-in-pos').value;
        let at = pos === 'start' ? 0 : pos === 'after' ? state.currentPage + 1 : main.getPageCount();
        copied.forEach(p => main.insertPage(at++, p));
        await openBytes(await main.save(), baseName(doc) + '_inserted.pdf', doc);
        showToast(`Inserted ${copied.length} page(s)`, 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  function pickFile(accept, multiple, capture) {
    return new Promise(resolve => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept; inp.multiple = !!multiple;
      if (capture) inp.setAttribute('capture', 'environment');
      inp.onchange = () => resolve(multiple ? Array.from(inp.files) : inp.files[0]);
      inp.click();
    });
  }

  // =====================================================================
  // Generic "transform pages with pdf-lib" helper
  // =====================================================================
  async function transformPages(doc, scopeId, suffix, fn) {
    const lib = await PDFLib.PDFDocument.load(await currentBytes(doc), { ignoreEncryption: true });
    const pages = lib.getPages();
    const sel = readScope(scopeId, pages.length);
    if (!sel) throw new Error('Enter valid page numbers');
    const ctx = { lib, total: pages.length, fonts: {} };
    ctx.font = async (name) => ctx.fonts[name] || (ctx.fonts[name] = await lib.embedFont(PDFLib.StandardFonts[name]));
    for (const i of sel) await fn(pages[i], i, ctx);
    await openBytes(await lib.save(), `${baseName(doc)}_${suffix}.pdf`, doc);
  }

  // ---------- Crop ----------
  PANELS.crop = (body, doc) => {
    body.innerHTML = ui.note('Trim each edge by a percentage of the page. The cut part is hidden, not deleted, like Acrobat.', 'lime') +
      `<div class="grid grid-cols-2 gap-2">${['Top', 'Bottom', 'Left', 'Right'].map(s => ui.input('pl-cr-' + s.toLowerCase(), s + ' %', '5', 'number', 'min="0" max="45" step="0.5"')).join('')}</div>` +
      ui.pagesScope('pl-cr-scope') + ui.btn('pl-cr-run', 'Crop pages', 'lime', 'crop');
    wireScope('pl-cr-scope');
    $('pl-cr-run').onclick = async (e) => {
      const v = (s) => Math.min(45, Math.max(0, parseFloat($('pl-cr-' + s).value) || 0)) / 100;
      const done = busy(e.currentTarget, 'Cropping…');
      try {
        await transformPages(doc, 'pl-cr-scope', 'cropped', (page) => {
          const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
          const l = box.width * v('left'), r = box.width * v('right'), t = box.height * v('top'), b = box.height * v('bottom');
          page.setCropBox(box.x + l, box.y + b, box.width - l - r, box.height - t - b);
        });
        showToast('Pages cropped', 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // ---------- Watermark ----------
  PANELS.watermark = (body, doc) => window.sdpdfWatermarkPanel(body, doc);

  // ---------- Header / footer / page numbers ----------
  PANELS.headerfooter = (body, doc) => {
    body.innerHTML = ui.select('pl-hf-fmt', 'Page number style', [['none', 'No page numbers'], ['{n}', '1'], ['Page {n}', 'Page 1'], ['Page {n} of {t}', 'Page 1 of 10'], ['{n} / {t}', '1 / 10'], ['- {n} -', '- 1 -']], 'Page {n} of {t}') +
      `<div class="grid grid-cols-2 gap-2">${ui.select('pl-hf-pos', 'Number position', [['bc', 'Bottom centre'], ['br', 'Bottom right'], ['bl', 'Bottom left'], ['tc', 'Top centre'], ['tr', 'Top right']], 'bc')}${ui.input('pl-hf-start', 'Start at', '1', 'number')}</div>` +
      ui.input('pl-hf-head', 'Header text (optional)', '') + ui.input('pl-hf-foot', 'Footer text (optional, left)', '') +
      `<div class="grid grid-cols-2 gap-2">${ui.input('pl-hf-size', 'Font size', '10', 'number')}${ui.input('pl-hf-color', 'Colour', '#333333', 'color')}</div>` +
      ui.pagesScope('pl-hf-scope') + `<div class="text-[11px] text-slate-500">Tip: use {date} in header or footer for today's date.</div>` + ui.btn('pl-hf-run', 'Apply', 'blue', 'list-ordered');
    wireScope('pl-hf-scope');
    $('pl-hf-run').onclick = async (e) => {
      const fmt = $('pl-hf-fmt').value, pos = $('pl-hf-pos').value, start = parseInt($('pl-hf-start').value, 10) || 1;
      const size = +$('pl-hf-size').value || 10, color = hexToRgb($('pl-hf-color').value);
      const today = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      const head = $('pl-hf-head').value.replace('{date}', today), foot = $('pl-hf-foot').value.replace('{date}', today);
      if (fmt === 'none' && !head && !foot) { showToast('Choose page numbers or enter header/footer text', 'error'); return; }
      const done = busy(e.currentTarget, 'Applying…');
      try {
        let counter = 0;
        await transformPages(doc, 'pl-hf-scope', 'numbered', async (page, i, ctx) => {
          const font = await ctx.font('Helvetica');
          const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
          const m = 28;
          const put = (txt, where) => {
            const w = font.widthOfTextAtSize(txt, size);
            const x = where[1] === 'l' ? box.x + m : where[1] === 'r' ? box.x + box.width - m - w : box.x + (box.width - w) / 2;
            const y = where[0] === 't' ? box.y + box.height - m : box.y + m - size / 2;
            page.drawText(txt, { x, y, size, font, color });
          };
          if (fmt !== 'none') put(fmt.replace('{n}', String(start + counter)).replace('{t}', String(start + ctx.total - 1)), pos);
          if (head) put(head, pos === 'tc' ? 'tl' : 'tc');
          if (foot) put(foot, pos === 'bl' ? 'br' : 'bl');
          counter++;
        });
        showToast('Header / footer applied', 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // ---------- Stamps ----------
  const STAMPS = [['APPROVED', '#15803d'], ['REVIEWED', '#1d4ed8'], ['DRAFT', '#6b7280'], ['CONFIDENTIAL', '#b91c1c'], ['FINAL', '#7c3aed'], ['REJECTED', '#dc2626'], ['RECEIVED', '#0e7490'], ['NOT APPROVED', '#b91c1c'], ['FOR COMMENT', '#c2410c'], ['VOID', '#111827']];
  PANELS.stamp = (body, doc) => {
    body.innerHTML = `<div class="grid grid-cols-2 gap-2" id="pl-st-grid">${STAMPS.map(([t, c], k) => `<button data-st="${k}" class="pl-st py-2 rounded-lg border-2 font-extrabold text-[11px] tracking-wider" style="color:${c};border-color:${c}">${t}</button>`).join('')}</div>` +
      ui.input('pl-st-custom', 'Or your own text', '') +
      `<label class="flex items-center gap-2 text-xs"><input id="pl-st-date" type="checkbox" checked class="accent-red-600" /> Add date and name line</label>` +
      ui.input('pl-st-name', 'Name on stamp', LS.get('stampName', '')) +
      ui.select('pl-st-pos', 'Position', [['tr', 'Top right'], ['tl', 'Top left'], ['c', 'Centre'], ['br', 'Bottom right'], ['bl', 'Bottom left']], 'tr') +
      ui.pagesScope('pl-st-scope') + ui.btn('pl-st-run', 'Stamp', 'red', 'stamp');
    wireScope('pl-st-scope'); $('pl-st-scope').value = 'current';
    let pick = 0;
    const mark = () => body.querySelectorAll('.pl-st').forEach(b => b.style.background = (+b.dataset.st === pick && !$('pl-st-custom').value) ? '#fef2f2' : '');
    body.querySelectorAll('.pl-st').forEach(b => b.onclick = () => { pick = +b.dataset.st; $('pl-st-custom').value = ''; mark(); });
    mark();
    $('pl-st-run').onclick = async (e) => {
      const custom = $('pl-st-custom').value.trim().toUpperCase();
      const [label, hex] = custom ? [custom, '#b91c1c'] : STAMPS[pick];
      const name = $('pl-st-name').value.trim(); LS.set('stampName', name);
      const sub = $('pl-st-date').checked ? [name, new Date().toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ') : '';
      const pos = $('pl-st-pos').value, color = hexToRgb(hex);
      const done = busy(e.currentTarget, 'Stamping…');
      try {
        await transformPages(doc, 'pl-st-scope', 'stamped', async (page, i, ctx) => {
          const fb = await ctx.font('HelveticaBold'), fr = await ctx.font('Helvetica');
          const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
          const size = Math.max(14, Math.min(26, box.width / 22)), ss = size * 0.42;
          const w = Math.max(fb.widthOfTextAtSize(label, size), sub ? fr.widthOfTextAtSize(sub, ss) : 0) + 24;
          const h = size + (sub ? ss + 14 : 12);
          const m = 30;
          const x = pos.includes('l') ? box.x + m : pos === 'c' ? box.x + (box.width - w) / 2 : box.x + box.width - m - w;
          const y = pos.startsWith('t') ? box.y + box.height - m - h : pos === 'c' ? box.y + (box.height - h) / 2 : box.y + m;
          page.drawRectangle({ x, y, width: w, height: h, borderColor: color, borderWidth: 2.2, color: PDFLib.rgb(1, 1, 1), opacity: 0.55, borderOpacity: 0.95 });
          page.drawText(label, { x: x + (w - fb.widthOfTextAtSize(label, size)) / 2, y: y + h - size - 4, size, font: fb, color });
          if (sub) page.drawText(sub, { x: x + (w - fr.widthOfTextAtSize(sub, ss)) / 2, y: y + 6, size: ss, font: fr, color });
        });
        showToast('Stamp added', 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // =====================================================================
  // IMAGES / CAMERA → PDF
  // =====================================================================
  async function imageToJpegBytes(file, maxSide = 2400, quality = 0.88) {
    const bmp = await createImageBitmap(file).catch(async () => {
      const img = new Image(); img.src = URL.createObjectURL(file); await img.decode(); return img;
    });
    let w = bmp.width, h = bmp.height; const s = Math.min(1, maxSide / Math.max(w, h)); w = Math.round(w * s); h = Math.round(h * s);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h, canvas: c };
  }
  function enhanceDocument(canvas) {
    const ctx = canvas.getContext('2d'); const d = ctx.getImageData(0, 0, canvas.width, canvas.height); const a = d.data;
    for (let i = 0; i < a.length; i += 4) {
      const l = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
      const v = l > 170 ? 255 : l < 90 ? Math.max(0, l - 40) : (l - 90) * 1.9;
      a[i] = a[i + 1] = a[i + 2] = Math.max(0, Math.min(255, v));
    }
    ctx.putImageData(d, 0, 0);
  }
  PANELS.images = (body) => {
    const files = [];
    body.innerHTML = ui.note('Take photos of a document or pick images. Each image becomes a page.', 'pink') +
      `<div class="grid grid-cols-2 gap-2">${ui.btn('pl-im-cam', 'Camera', 'pink', 'camera')}${ui.btn2('pl-im-pick', 'Pick images', 'images')}</div>` +
      `<div id="pl-im-list" class="grid grid-cols-3 gap-2"></div>` +
      ui.select('pl-im-size', 'Page size', [['a4', 'A4'], ['letter', 'Letter'], ['fit', 'Same as image']], 'a4') +
      ui.select('pl-im-filter', 'Look', [['none', 'Original colour'], ['doc', 'Document (clean black & white)']], 'none') +
      ui.input('pl-im-name', 'File name', 'Scan_' + new Date().toISOString().slice(0, 10)) +
      ui.btn('pl-im-run', 'Create PDF', 'slate', 'file-plus-2');
    const list = $('pl-im-list');
    const draw = () => {
      list.innerHTML = '';
      files.forEach((f, k) => {
        const cell = document.createElement('div'); cell.className = 'relative';
        cell.innerHTML = `<img src="${URL.createObjectURL(f)}" class="w-full h-24 object-cover rounded-lg border" /><div class="absolute top-1 right-1 flex gap-1"><button data-l="${k}" class="w-6 h-6 rounded-full bg-white/90 text-xs">‹</button><button data-x="${k}" class="w-6 h-6 rounded-full bg-white/90 text-xs text-rose-600">✕</button></div><span class="absolute bottom-1 left-1 text-[10px] bg-black/60 text-white px-1.5 rounded">${k + 1}</span>`;
        list.appendChild(cell);
      });
      list.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { files.splice(+b.dataset.x, 1); draw(); });
      list.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { const k = +b.dataset.l; if (k > 0) { [files[k - 1], files[k]] = [files[k], files[k - 1]]; draw(); } });
    };
    $('pl-im-cam').onclick = async () => { const f = await pickFile('image/*', false, true); if (f) { files.push(f); draw(); } };
    $('pl-im-pick').onclick = async () => { const fs = await pickFile('image/*', true); if (fs && fs.length) { files.push(...fs); draw(); } };
    $('pl-im-run').onclick = async (e) => {
      if (!files.length) { showToast('Add at least one image', 'error'); return; }
      const done = busy(e.currentTarget, 'Building PDF…');
      try {
        const out = await PDFLib.PDFDocument.create();
        const size = $('pl-im-size').value, filter = $('pl-im-filter').value;
        for (const f of files) {
          let { bytes, w, h, canvas } = await imageToJpegBytes(f);
          if (filter === 'doc') { enhanceDocument(canvas); const b = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85)); bytes = new Uint8Array(await b.arrayBuffer()); }
          const img = await out.embedJpg(bytes);
          let pw, ph;
          if (size === 'fit') { pw = w * 0.75; ph = h * 0.75; }
          else { [pw, ph] = size === 'a4' ? [595.28, 841.89] : [612, 792]; if (w > h) [pw, ph] = [ph, pw]; }
          const page = out.addPage([pw, ph]);
          const s = size === 'fit' ? pw / w : Math.min((pw - 36) / w, (ph - 36) / h);
          page.drawImage(img, { x: (pw - w * s) / 2, y: (ph - h * s) / 2, width: w * s, height: h * s });
        }
        await openBytes(await out.save(), ($('pl-im-name').value.trim() || 'Scan') + '.pdf');
        showToast(`PDF created with ${files.length} page(s)`, 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // =====================================================================
  // DOCUMENT PROPERTIES
  // =====================================================================
  PANELS.properties = (body, doc) => {
    const m = doc.metadata || {};
    body.innerHTML = `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-2 gap-y-1"><span class="text-slate-500">Pages</span><span class="font-semibold">${doc.pages.length}</span><span class="text-slate-500">Size</span><span class="font-semibold">${esc(doc.sizeLabel || '')}</span><span class="text-slate-500">Form fields</span><span class="font-semibold">${(doc.acroFormFields || []).length}</span><span class="text-slate-500">Producer</span><span class="font-semibold truncate">${esc(m.producer || '—')}</span></div>` +
      ui.input('pl-pr-title', 'Title', m.title || '') + ui.input('pl-pr-author', 'Author', m.author || '') + ui.input('pl-pr-subject', 'Subject', m.subject || '') + ui.input('pl-pr-keys', 'Keywords (comma separated)', m.keywords || '') +
      ui.btn('pl-pr-run', 'Save properties', 'slate', 'save');
    $('pl-pr-run').onclick = async (e) => {
      const done = busy(e.currentTarget, 'Saving…');
      try {
        const lib = await PDFLib.PDFDocument.load(await currentBytes(doc), { ignoreEncryption: true });
        lib.setTitle($('pl-pr-title').value); lib.setAuthor($('pl-pr-author').value); lib.setSubject($('pl-pr-subject').value);
        lib.setKeywords($('pl-pr-keys').value.split(',').map(s => s.trim()).filter(Boolean)); lib.setModificationDate(new Date()); lib.setProducer('SD-PDF');
        await openBytes(await lib.save(), doc.name, doc);
        showToast(window.sdpdfDrive && window.sdpdfDrive.driveMap[getActiveDoc().id] ? 'Properties saved' : 'Properties saved (opened as updated copy)', 'success');
      } catch (err) { showToast(err.message, 'error'); } finally { done(); }
    };
  };

  // =====================================================================
  // PRINT
  // =====================================================================
  async function printDoc(doc) {
    try {
      showToast('Preparing print…');
      const bytes = await currentBytes(doc);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const isAndroid = /Android/i.test(navigator.userAgent);
      if (isAndroid) { window.open(url, '_blank'); showToast('Use the ⋮ menu › Print in the PDF that opened'); return; }
      const fr = document.createElement('iframe'); fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
      fr.src = url; document.body.appendChild(fr);
      fr.onload = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { window.open(url, '_blank'); } setTimeout(() => fr.remove(), 60000); };
    } catch (e) { showToast('Print failed: ' + e.message, 'error'); }
  }

  // =====================================================================
  // ASSISTANT — on-device summary & Q&A, optional Gemini
  // =====================================================================
  const STOP = new Set('a an the and or but if then else of to in on at by for with from as is are was were be been being this that these those it its into over under than too very can will shall may might must should would could not no nor so such only own same other any each few more most some all both do does did done have has had having i me my we our you your he him his she her they them their what which who whom whose why how when where there here also about above after again against before below between during out up down off once further just per via using used use etc'.split(' '));
  const tokenize = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 2 && !STOP.has(w));
  async function docSentences(doc) {
    await ensureAllTextExtracted(doc);
    const out = [];
    doc.pages.forEach((p, i) => {
      const txt = (p.plainText || '').replace(/\s+/g, ' ').trim(); if (!txt) return;
      txt.split(/(?<=[.!?।]["')\]]*)\s+/).forEach(s => { s = s.trim(); if (s.length > 25 && s.length < 600) out.push({ s, page: i }); });
    });
    return out;
  }
  function summarize(sents, n) {
    const freq = {}; sents.forEach(x => tokenize(x.s).forEach(w => freq[w] = (freq[w] || 0) + 1));
    const max = Math.max(1, ...Object.values(freq));
    const scored = sents.map((x, k) => { const t = tokenize(x.s); const sc = t.reduce((a, w) => a + freq[w] / max, 0) / Math.max(4, t.length) * (k < 3 ? 1.25 : 1); return { ...x, k, sc }; });
    return scored.sort((a, b) => b.sc - a.sc).slice(0, n).sort((a, b) => a.k - b.k);
  }
  function keyTerms(sents, n) {
    const freq = {}; sents.forEach(x => tokenize(x.s).forEach(w => { if (!/^\d+$/.test(w)) freq[w] = (freq[w] || 0) + 1; }));
    return Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, n);
  }
  function answer(sents, q, n) {
    const qt = tokenize(q); if (!qt.length) return [];
    const df = {}; sents.forEach(x => new Set(tokenize(x.s)).forEach(w => df[w] = (df[w] || 0) + 1));
    const N = sents.length, avg = sents.reduce((a, x) => a + tokenize(x.s).length, 0) / Math.max(1, N);
    return sents.map(x => {
      const t = tokenize(x.s), tf = {}; t.forEach(w => tf[w] = (tf[w] || 0) + 1);
      let sc = 0; qt.forEach(w => { if (!tf[w]) return; const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5)); sc += idf * (tf[w] * 2.2) / (tf[w] + 1.2 * (0.25 + 0.75 * t.length / avg)); });
      return { ...x, sc };
    }).filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, n);
  }
  // A long document does not fit the model: for a question, send only the passages that match it
  // best (by meaning when Smart search is on, by keywords otherwise), each with its page number.
  async function relevantText(doc, question, lim) {
    if (!window.sdpdfSemantic || !question) return null;
    try {
      const hits = await window.sdpdfSemantic.search(doc, question, 40);
      if (!hits.length) return null;
      const picked = []; let used = 0;
      for (const h of hits) { const piece = `[Page ${h.page + 1}]\n${h.s}`; if (used + piece.length + 2 > lim) break; picked.push({ h, piece }); used += piece.length + 2; }
      if (!picked.length) return null;
      picked.sort((a, b) => a.h.page - b.h.page);
      return picked.map(x => x.piece).join('\n\n') + '\n\n[Only the parts of this long document that best match the question are included]';
    } catch (e) { console.warn('relevant passages', e); return null; }
  }
  async function askGemini(doc, prompt, question) {
    await ensureAllTextExtracted(doc);
    let text = doc.pages.map((p, i) => `[Page ${i + 1}]\n${p.plainText || ''}`).join('\n\n');
    if (window.sdpdfAI && window.sdpdfAI.ready()) {
      const lim = window.sdpdfAI.contextLimit();
      if (text.length > lim) { const rel = await relevantText(doc, question, lim); text = rel || (text.slice(0, lim) + '\n\n[Document truncated to fit the model]'); }
      return window.sdpdfAI.chat(`DOCUMENT "${doc.name}":\n${text}\n\nREQUEST: ${prompt}`, { system: 'You are a document assistant. Answer using only the document provided. Cite pages like (p. 3). Be concise. Use plain text with simple bullets.' });
    }
    if (text.length > 400000) { const rel = await relevantText(doc, question, 400000); text = rel || text.slice(0, 400000); }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiKey)}`;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `You are a document assistant. Answer using only the document below. Cite pages like (p. 3). Be concise.\n\nDOCUMENT "${doc.name}":\n${text}\n\nREQUEST: ${prompt}` }] }] }) });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || 'Gemini request failed');
    return (j.candidates && j.candidates[0] && j.candidates[0].content.parts.map(p => p.text).join('')) || '(no answer)';
  }
  PANELS.assistant = (body, doc) => {
    const useAI = window.sdpdfAI ? window.sdpdfAI.ready() : !!cfg.geminiKey;
    const aiLabel = window.sdpdfAI ? window.sdpdfAI.label() : `Gemini · ${cfg.geminiModel}`;
    body.innerHTML = ui.note(useAI ? `Using <strong>${esc(aiLabel)}</strong> with your own API key. Document text is sent to that provider to answer. <button id="pl-as-set" class="underline font-semibold">Change</button>` : '<strong>On-device assistant:</strong> picks the most important sentences and finds answers in the text. Nothing leaves your phone. For written AI answers, add an API key (Gemini, ChatGPT, Claude and more) in <button id="pl-as-set" class="underline font-semibold">Settings › AI</button>.', useAI ? 'fuchsia' : 'slate') +
      `<div class="grid grid-cols-2 gap-2">${ui.btn('pl-as-sum', 'Summarize', 'fuchsia', 'sparkles')}${ui.btn2('pl-as-terms', 'Key terms', 'tags')}</div>` +
      `<div class="flex gap-2"><input id="pl-as-q" placeholder="Ask about this document…" class="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl outline-none focus:border-fuchsia-500" /><button id="pl-as-ask" class="px-3 rounded-xl bg-fuchsia-600 text-white"><i data-lucide="send" class="w-4 h-4"></i></button></div>` +
      `<div id="pl-as-smart"></div>` +
      `<div id="pl-as-out" class="space-y-2"></div>`;
    const out = $('pl-as-out');
    const smartBox = $('pl-as-smart');
    const drawSmart = () => {
      const S = window.sdpdfSemantic; if (!S || !smartBox) return;
      const on = S.enabled(), st = S.status();
      const label = !on ? 'Off' : st === 'ready' ? 'On' : st === 'loading' ? 'Downloading…' : st === 'failed' ? 'Not available' : 'On (starts with your first question)';
      smartBox.innerHTML = `<div class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 text-xs"><i data-lucide="brain" class="w-4 h-4 text-fuchsia-600 shrink-0"></i><div class="flex-1 min-w-0"><div class="font-semibold text-slate-800">Smart search: ${label}</div><div class="text-[11px] text-slate-500">${on ? 'Finds answers by meaning, on this phone. ' + (useAI ? 'Long documents send only the matching parts to AI.' : '') : 'Find answers by meaning, not just exact words. One-time download of about 45 MB (best on Wi-Fi), then works offline.'}</div></div><button id="pl-as-smart-btn" class="px-2.5 py-1.5 rounded-lg ${on ? 'border border-slate-300 text-slate-700' : 'bg-fuchsia-600 text-white'} font-semibold">${on ? 'Turn off' : 'Turn on'}</button></div>`;
      try { lucide.createIcons(); } catch (e) {}
      $('pl-as-smart-btn').onclick = async () => {
        if (S.enabled()) { S.setEnabled(false); drawSmart(); showToast('Smart search turned off'); return; }
        S.setEnabled(true); drawSmart();
        try {
          await S.load((l, t) => { const b = $('pl-as-smart-btn'); if (b) b.textContent = Math.round(l * 100 / Math.max(1, t)) + '%'; });
          showToast('Smart search is ready', 'success');
        } catch (e) { showToast('Smart search could not download: ' + e.message, 'error'); }
        drawSmart();
      };
    };
    drawSmart();
    if ($('pl-as-set')) $('pl-as-set').onclick = () => { if (window.sdpdfOpenSettings) window.sdpdfOpenSettings('ai'); };
    const cite = (x) => `<button data-jump="${x.page}" class="w-full text-left p-2.5 rounded-xl border border-slate-200 hover:bg-fuchsia-50 text-xs leading-relaxed">${esc(x.s)} <span class="text-fuchsia-700 font-semibold whitespace-nowrap">p.${x.page + 1}</span></button>`;
    const wireJumps = () => out.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => jumpToPage(+b.dataset.jump));
    const loading = (m) => out.innerHTML = `<div class="text-xs text-slate-500">${m}</div>`;
    const empty = () => out.innerHTML = ui.note('No readable text in this document. Run <strong>Recognize Text (OCR)</strong> first if it is a scan.', 'amber');
    const aiOut = (txt) => {
      const html = esc(txt).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\(p\.?\s*(\d+)\)/g, (m, p) => `<button data-jump="${p - 1}" class="text-fuchsia-700 font-semibold">(p.${p})</button>`).replace(/\n/g, '<br>');
      out.innerHTML = `<div class="p-3 rounded-xl bg-fuchsia-50/60 border border-fuchsia-200 text-xs leading-relaxed select-text">${html}</div><button id="pl-as-copy" class="text-xs font-semibold text-slate-600">Copy</button>`;
      $('pl-as-copy').onclick = () => navigator.clipboard.writeText(txt).then(() => showToast('Copied', 'success')).catch(() => showToast('Copy is blocked here — select the text instead', 'error'));
      wireJumps();
    };
    $('pl-as-sum').onclick = async () => {
      loading('Reading the document…');
      try {
        if (useAI) { aiOut(await askGemini(doc, 'Give a short overview (2 sentences) then 5-8 key points as bullets.')); return; }
        const sents = await docSentences(doc); if (!sents.length) return empty();
        const n = Math.min(8, Math.max(3, Math.round(sents.length / 12)));
        out.innerHTML = `<div class="text-[10px] font-bold uppercase text-slate-400">Key sentences</div>` + summarize(sents, n).map(cite).join('') + `<button id="pl-as-copy" class="text-xs font-semibold text-slate-600">Copy summary</button>`;
        $('pl-as-copy').onclick = () => navigator.clipboard.writeText(summarize(sents, n).map(x => '• ' + x.s).join('\n')).then(() => showToast('Copied', 'success'));
        wireJumps();
      } catch (e) { out.innerHTML = ui.note(esc(e.message), 'rose'); }
    };
    $('pl-as-terms').onclick = async () => {
      loading('Finding key terms…');
      let sents; try { sents = await docSentences(doc); } catch (e) { out.innerHTML = ui.note(esc(e.message), 'rose'); return; }
      if (!sents.length) return empty();
      out.innerHTML = `<div class="flex flex-wrap gap-1.5">${keyTerms(sents, 24).map(([w, c]) => `<button data-term="${esc(w)}" class="px-2.5 py-1 rounded-full bg-slate-100 hover:bg-fuchsia-100 text-xs">${esc(w)} <span class="text-slate-400">${c}</span></button>`).join('')}</div><div class="text-[11px] text-slate-500">Tap a term to search for it.</div>`;
      out.querySelectorAll('[data-term]').forEach(b => b.onclick = () => { const inp = $('search-input'); $('search-bar-row').classList.remove('hidden'); $('search-bar-row').classList.add('flex'); inp.value = b.dataset.term; inp.dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const ask = async () => {
      const q = $('pl-as-q').value.trim(); if (!q) return;
      loading('Searching…');
      try {
        if (useAI) { aiOut(await askGemini(doc, q, q)); return; }
        const smart = window.sdpdfSemantic && window.sdpdfSemantic.enabled();
        if (smart) {
          const res = await window.sdpdfSemantic.search(doc, q, 5, (d, n) => loading(`Reading the document for smart search… ${Math.round(d * 100 / Math.max(1, n))}%`));
          if (!res.length) { const s0 = await docSentences(doc); if (!s0.length) return empty(); }
          const byMeaning = window.sdpdfSemantic.status() === 'ready';
          out.innerHTML = res.length ? `<div class="text-[10px] font-bold uppercase text-slate-400">${byMeaning ? 'Best matching passages (by meaning)' : 'Best matching passages'}</div>` + res.map(cite).join('') + (byMeaning ? '' : ui.note('Smart search is not available right now, so these match your words only. ' + esc(window.sdpdfSemantic.error() || ''), 'amber')) : ui.note('Nothing in the document matches that question. Try other words.', 'slate');
          wireJumps(); return;
        }
        const sents = await docSentences(doc); if (!sents.length) return empty();
        const res = answer(sents, q, 5);
        out.innerHTML = res.length ? `<div class="text-[10px] font-bold uppercase text-slate-400">Best matching passages</div>` + res.map(cite).join('') : ui.note('No passage matches those words. Try different words.', 'slate');
        wireJumps();
      } catch (e) { out.innerHTML = ui.note(esc(e.message), 'rose'); }
    };
    $('pl-as-ask').onclick = ask;
    $('pl-as-q').addEventListener('keydown', e => { if (e.key === 'Enter') ask(); });
  };

  // =====================================================================
  // SETTINGS & INSTALL
  // =====================================================================
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  PANELS.settings = (body) => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches;
    body.innerHTML = `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2"><div class="font-bold text-xs">Install SD-PDF</div><div class="text-[11px] text-slate-600">${standalone ? 'Running as an installed app.' : 'Install it to your home screen. Once installed, PDFs can be opened with SD-PDF from Files and shared to it from other apps.'}</div>${standalone ? '' : ui.btn('pl-set-install', 'Install app', 'slate', 'download')}</div>` +
      `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2"><div class="font-bold text-xs">Google Drive</div>${ui.input('pl-set-cid', 'OAuth Client ID', cfg.clientId)}<div class="text-[11px] text-slate-500">From Google Cloud › APIs & Services › Credentials (Web client). This site's address must be listed in its Authorized JavaScript origins.</div>${drive.signedIn() ? ui.btn2('pl-set-gout', 'Sign out of Google', 'log-out') : ''}</div>` +
      `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2"><div class="font-bold text-xs">AI answers (optional)</div>${ui.input('pl-set-gkey', 'Gemini API key', cfg.geminiKey, 'password', 'placeholder="Leave empty for on-device only"')}${ui.input('pl-set-gmodel', 'Model', cfg.geminiModel)}<div class="text-[11px] text-slate-500">Free key from aistudio.google.com. Stored only in this browser.</div></div>` +
      ui.btn('pl-set-save', 'Save settings', 'blue', 'save');
    const ib = $('pl-set-install');
    if (ib) ib.onclick = async () => {
      if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice; if (r.outcome === 'accepted') showToast('Installing SD-PDF…', 'success'); installEvt = null; }
      else showToast("Use Chrome's ⋮ menu › Add to Home screen › Install");
    };
    const go = $('pl-set-gout');
    if (go) go.onclick = () => { try { google.accounts.oauth2.revoke(drive.token, () => {}); } catch (e) {} drive.token = null; sessionStorage.removeItem('sdpdf.gtoken'); showToast('Signed out'); renderToolPanel(); };
    $('pl-set-save').onclick = () => {
      LS.set('googleClientId', $('pl-set-cid').value.trim()); LS.set('geminiKey', $('pl-set-gkey').value.trim()); LS.set('geminiModel', $('pl-set-gmodel').value.trim() || 'gemini-2.5-flash');
      showToast('Settings saved', 'success');
    };
  };

  // =====================================================================
  // Extra UI entry points: home buttons, top bar, mode pills
  // =====================================================================
  function injectEntryPoints() {
    const homeOpen = $('btn-home-open');
    if (homeOpen && !$('btn-home-drive')) {
      const b = document.createElement('button'); b.id = 'btn-home-drive';
      b.className = 'px-4 py-2.5 rounded-xl bg-black/25 hover:bg-black/35 text-white font-semibold text-xs sm:text-sm border border-white/25 transition flex items-center gap-1.5';
      b.innerHTML = '<i data-lucide="cloud" class="w-4 h-4"></i> Google Drive';
      b.onclick = () => openTool('drive');
      homeOpen.parentNode.insertBefore(b, homeOpen.nextSibling);
    }
    const grid = document.querySelector('[data-home-tool="scan"]') && document.querySelector('[data-home-tool="scan"]').parentNode;
    if (grid && !grid.querySelector('[data-plus-home]')) {
      [['liquid', 'Liquid Mode', 'Reflow for phone', 'droplets', 'sky'], ['ocr', 'Recognize Text', 'OCR scans', 'scan-text', 'emerald'], ['assistant', 'Assistant', 'Summary & Q&A', 'sparkles', 'fuchsia'], ['split', 'Split & Extract', 'By page range', 'scissors', 'orange']].forEach(([id, n, d, ic, c]) => {
        const b = document.createElement('button'); b.dataset.plusHome = id;
        b.className = `bg-white p-3.5 rounded-xl border border-slate-200 hover:border-${c}-400 hover:shadow-sm transition flex items-center gap-3 text-left`;
        b.innerHTML = `<span class="w-10 h-10 rounded-xl bg-${c}-50 text-${c}-600 flex items-center justify-center shrink-0"><i data-lucide="${ic}" class="w-5 h-5"></i></span><div><div class="font-bold text-xs sm:text-sm text-slate-800">${n}</div><div class="text-[11px] text-slate-500">${d}</div></div>`;
        b.onclick = () => openTool(id);
        grid.appendChild(b);
      });
    }
    const search = $('btn-toggle-search');
    if (search && !$('btn-liquid-top')) {
      const b = document.createElement('button'); b.id = 'btn-liquid-top'; b.title = 'Liquid Mode (reflow)';
      b.className = 'p-2 rounded-full hover:bg-slate-100 text-slate-600 transition';
      b.innerHTML = '<i data-lucide="droplets" class="w-4 h-4"></i>';
      b.onclick = openLiquidMode;
      search.parentNode.insertBefore(b, search);
    }
    const pills = document.querySelector('#reader-subbar .mode-pill') && document.querySelector('#reader-subbar .mode-pill').parentNode;
    if (pills && !pills.querySelector('[data-plus-pill]')) {
      [['assistant', 'Assistant'], ['ocr', 'OCR'], ['drive', 'Drive']].forEach(([id, label]) => {
        const b = document.createElement('button'); b.dataset.plusPill = id;
        b.className = 'px-2.5 py-1 rounded-full text-xs font-semibold text-slate-700 hover:bg-slate-200/80 transition';
        b.textContent = label; b.onclick = () => openTool(id);
        pills.appendChild(b);
      });
    }
    icons();
  }
  // Same look as the built-in pills: the hover colour is removed while a pill is selected, or a
  // tapped pill kept its light-grey hover background under white text and could not be read.
  function syncPlusPills() {
    document.querySelectorAll('[data-plus-pill]').forEach(b => {
      const on = state.activePanel === b.dataset.plusPill;
      b.classList.toggle('bg-slate-900', on); b.classList.toggle('text-white', on);
      b.classList.toggle('text-slate-700', !on); b.classList.toggle('hover:bg-slate-200/80', !on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  const origRenderAll = renderAll;
  renderAll = function () { origRenderAll(); syncPlusPills(); };
  if (typeof renderReaderHeader === 'function') {
    const origHeader = renderReaderHeader;
    renderReaderHeader = function () { origHeader.apply(this, arguments); syncPlusPills(); };
  }

  const style = document.createElement('style');
  style.textContent = `.pl-lq-hl{background:rgba(250,204,21,.28);border-radius:6px;box-shadow:0 0 0 4px rgba(250,204,21,.28)} #pl-liquid article p{text-align:left;hyphens:auto}`;
  document.head.appendChild(style);

  // =====================================================================
  // PWA: service worker, "Open with", "Share to"
  // =====================================================================
  // Wait until the saved workspace is loaded and the PDF engine is ready; otherwise a file arriving at
  // start-up (Open with, Share, Open PDF from another app) was opened and then wiped by the restore.
  async function whenAppReady() {
    try { await window.sdpdfBoot; } catch (e) {}
    for (let i = 0; i < 75 && !window.pdfjsLib; i++) await sleep(200);
  }
  async function handleIncomingFiles(files) {
    await whenAppReady();
    for (const f of files) {
      if (/pdf/i.test(f.type) || /\.pdf$/i.test(f.name)) await handleLocalPdfUpload(f);
      else if (/^image\//.test(f.type)) await handleScanImageUpload(f);
    }
  }
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files || !params.files.length) return;
      const files = await Promise.all(params.files.map(h => h.getFile()));
      handleIncomingFiles(files);
    });
  }
  /* Files opened from WhatsApp, Gmail, My Files… in the Android app. The app reads the file itself
     (Chrome on Android cannot be relied on to pass another app's file to a web page) and sends it
     here over Chrome's message channel for Trusted Web Activities, in base64 pieces:
       app → {t:'hello'} (carries the channel port)   page → {t:'ready'} once saved work is loaded
       app → {t:'file', i, name, mime, size, n}, then {t:'chunk', i, k, d} × n, …, then {t:'done', count}
       page → {t:'ok', count} or {t:'error', why}   See OpenFileTwaActivity.java. */
  const nativeFiles = (() => {
    let port = null, incoming = {};
    const say = (o) => { try { if (port) port.postMessage(JSON.stringify(o)); } catch (e) {} };
    const bytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
    function receive(data) {
      let m; try { m = typeof data === 'string' ? JSON.parse(data) : data; } catch (e) { return; }
      if (!m || typeof m.t !== 'string') return;
      if (m.t === 'hello') {
        console.info('[SD-PDF open] app connected');
        whenAppReady().then(() => { if (typeof showToast === 'function') showToast('Opening the file…'); say({ t: 'ready' }); });
      } else if (m.t === 'file') {
        incoming[m.i] = { name: String(m.name || 'document.pdf'), mime: String(m.mime || ''), size: +m.size || 0, n: +m.n || 0, parts: [] };
      } else if (m.t === 'chunk') {
        const f = incoming[m.i]; if (f) f.parts[m.k] = bytes(m.d);
      } else if (m.t === 'done') {
        const files = [], bad = [];
        Object.keys(incoming).sort((a, b) => a - b).forEach(i => {
          const f = incoming[i];
          const got = f.parts.filter(Boolean).length;
          const file = new File(f.parts.filter(Boolean), f.name, { type: f.mime });
          if (got !== f.n || (f.size && file.size !== f.size)) bad.push(f.name + ' (' + file.size + ' of ' + f.size + ' bytes)');
          else files.push(file);
        });
        incoming = {};
        console.info('[SD-PDF open] received', files.map(f => f.name + ' ' + f.size + ' B'), bad);
        say(bad.length ? { t: 'error', why: bad.join(', ') } : { t: 'ok', count: files.length });
        if (bad.length && typeof showToast === 'function') showToast('Part of the file did not arrive: ' + bad.join(', ') + '. Please open it again.');
        if (files.length) handleIncomingFiles(files);
      }
    }
    window.addEventListener('message', (ev) => {
      const p = ev.ports && ev.ports[0];
      if (!p) return;   // only the app's first message carries the channel
      if (ev.origin && ev.origin !== location.origin && !/^android-app:/.test(ev.origin)) return;
      port = p; port.onmessage = (e) => receive(e.data); receive(ev.data);
    });
    if (/[?&]nativefile=1\b/.test(location.search)) {
      try { const u = new URL(location.href); u.searchParams.delete('nativefile'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } catch (e) {}
    }
    return { receive };   // exposed for tests
  })();
  window.sdpdfNativeFiles = nativeFiles;
  async function checkShareInbox() {
    if (/[?&]shared=retry\b/.test(location.search)) {
      history.replaceState(null, '', location.pathname);
      await whenAppReady();
      if (typeof showToast === 'function') showToast('SD-PDF was just getting ready. Please share or open the file again.');
      return;
    }
    if (!location.search.includes('shared=1') || !('caches' in window)) return;
    try {
      const cache = await caches.open('sdpdf-share-inbox');
      const keys = await cache.keys(); const files = [];
      for (const req of keys) {
        const res = await cache.match(req); const blob = await res.blob();
        const name = decodeURIComponent(res.headers.get('X-File-Name') || 'shared.pdf');
        files.push(new File([blob], name, { type: blob.type })); await cache.delete(req);
      }
      history.replaceState(null, '', location.pathname);
      if (files.length) handleIncomingFiles(files);
      else {
        const diag = new URLSearchParams(location.search).get('why') || '';
        console.warn('[SD-PDF share] empty share', diag);
        await whenAppReady();
        if (typeof showToast === 'function') showToast('The shared file did not arrive' + (diag ? ' (' + diag + ')' : '') + '. Please open it from WhatsApp with "Open with", or share it again.');
      }
    } catch (e) { console.warn('share inbox', e); }
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(e => console.warn('SW', e)));
  }

  function init() {
    injectEntryPoints(); checkShareInbox();
    const tool = new URLSearchParams(location.search).get('tool');
    if (tool && (PANELS[tool] || tool === 'liquid')) setTimeout(() => openTool(tool), 900);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  setTimeout(injectEntryPoints, 1500);
})();
