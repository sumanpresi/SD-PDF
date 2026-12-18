/* SD-PDF Settings — one place for account, AI providers & API keys, display, window/multitasking,
 * storage & privacy, backup, install and about.
 * Also provides window.sdpdfAI: a small router that sends Assistant requests to whichever
 * AI provider the person picked (Gemini, OpenAI, Claude, OpenRouter, Groq, Mistral, DeepSeek,
 * xAI, Perplexity, Together or any OpenAI-compatible server such as Ollama / LM Studio).
 * Loaded after sd-pdf-plus.js, which exposes window.sdpdfDrive and window.sdpdfCfg.
 */
(function () {
  'use strict';
  const APP_VERSION = 'v28';
  window.SDPDF_VERSION = APP_VERSION;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const toast = (m, t) => { try { showToast(m, t); } catch (e) {} };

  // ---------------------------------------------------------------------------
  // Storage helpers. API keys can be kept for this session only (sessionStorage).
  // ---------------------------------------------------------------------------
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('sdpdf.' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { if (v === null || v === undefined || v === '') localStorage.removeItem('sdpdf.' + k); else localStorage.setItem('sdpdf.' + k, v); } catch (e) {} }
  };
  const rememberKeys = () => LS.get('ai.rememberKeys', '1') === '1';
  // API keys are encrypted before they are stored (AES-GCM, 256-bit). The encryption key is created
  // on this device as a non-exportable browser key kept in IndexedDB, so the stored text is useless if
  // copied off the phone, a backup, or the browser's storage files. Decrypted keys live only in memory.
  // (If the browser has no Web Crypto / IndexedDB, keys are kept as before.)
  const ENC = 'enc:v1:';
  const keyName = (p) => 'sdpdf.ai.' + p + '.key';
  const KEYRING = (() => {
    let ckP = null;
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
    const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    function cryptoKey() {
      if (ckP) return ckP;
      ckP = new Promise((res, rej) => {
        if (!window.crypto || !crypto.subtle || !window.indexedDB) { rej(new Error('no crypto')); return; }
        const r = indexedDB.open('sdpdf-keyring', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('k');
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const g = db.transaction('k').objectStore('k').get('main');
          g.onerror = () => rej(g.error);
          g.onsuccess = async () => {
            if (g.result) { res(g.result); return; }
            try {
              const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
              const tx = db.transaction('k', 'readwrite'); tx.objectStore('k').put(k, 'main');
              tx.oncomplete = () => res(k); tx.onerror = () => rej(tx.error);
            } catch (e) { rej(e); }
          };
        };
      });
      ckP.catch(() => { ckP = null; });
      return ckP;
    }
    return {
      async enc(v) {
        const k = await cryptoKey(), iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(v)));
        return ENC + b64(iv) + ':' + b64(ct);
      },
      async dec(s) {
        const [iv, ct] = s.slice(ENC.length).split(':');
        const k = await cryptoKey();
        return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, k, unb64(ct)));
      }
    };
  })();
  const keyMem = {};          // provider -> key, decrypted, this session only
  let keyGen = 0;
  const KEYS = {
    get(p) { return keyMem[p] || ''; },
    set(p, v) {
      keyMem[p] = v || '';
      const gen = ++keyGen;
      try {
        localStorage.removeItem(keyName(p)); sessionStorage.removeItem(keyName(p));
        if (!v) return;
        const store = rememberKeys() ? localStorage : sessionStorage;
        KEYRING.enc(v).then(e => { if (gen === keyGen || keyMem[p] === v) store.setItem(keyName(p), e); })
          .catch(() => { if (keyMem[p] === v) try { store.setItem(keyName(p), v); } catch (e) {} });
      } catch (e) {}
    }
  };

  // ---------------------------------------------------------------------------
  // AI providers. "models" are suggestions; "Load models" fetches the provider's full live list.
  // ---------------------------------------------------------------------------
  const PROVIDERS = {
    gemini: {
      name: 'Google Gemini', style: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta',
      keyUrl: 'https://aistudio.google.com/apikey', keyHint: 'AIza…', free: true,
      models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
    },
    openai: {
      name: 'OpenAI (ChatGPT)', style: 'openai', base: 'https://api.openai.com/v1',
      keyUrl: 'https://platform.openai.com/api-keys', keyHint: 'sk-…',
      models: ['gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o3', 'o4-mini']
    },
    anthropic: {
      name: 'Anthropic Claude', style: 'anthropic', base: 'https://api.anthropic.com/v1',
      keyUrl: 'https://console.anthropic.com/settings/keys', keyHint: 'sk-ant-…',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']
    },
    openrouter: {
      name: 'OpenRouter (300+ models)', style: 'openai', base: 'https://openrouter.ai/api/v1',
      keyUrl: 'https://openrouter.ai/keys', keyHint: 'sk-or-…', free: true,
      models: ['openrouter/auto', 'google/gemini-2.5-flash', 'openai/gpt-5-mini', 'anthropic/claude-sonnet-5-5', 'meta-llama/llama-3.3-70b-instruct', 'deepseek/deepseek-chat']
    },
    groq: {
      name: 'Groq (very fast)', style: 'openai', base: 'https://api.groq.com/openai/v1',
      keyUrl: 'https://console.groq.com/keys', keyHint: 'gsk_…', free: true,
      models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b']
    },
    mistral: {
      name: 'Mistral AI', style: 'openai', base: 'https://api.mistral.ai/v1',
      keyUrl: 'https://console.mistral.ai/api-keys', keyHint: '',
      models: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'open-mistral-nemo']
    },
    deepseek: {
      name: 'DeepSeek', style: 'openai', base: 'https://api.deepseek.com/v1',
      keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: 'sk-…',
      models: ['deepseek-chat', 'deepseek-reasoner']
    },
    xai: {
      name: 'xAI Grok', style: 'openai', base: 'https://api.x.ai/v1',
      keyUrl: 'https://console.x.ai', keyHint: 'xai-…',
      models: ['grok-4', 'grok-3', 'grok-3-mini']
    },
    perplexity: {
      name: 'Perplexity', style: 'openai', base: 'https://api.perplexity.ai', noList: true,
      keyUrl: 'https://www.perplexity.ai/settings/api', keyHint: 'pplx-…',
      models: ['sonar', 'sonar-pro', 'sonar-reasoning', 'sonar-reasoning-pro']
    },
    together: {
      name: 'Together AI', style: 'openai', base: 'https://api.together.xyz/v1',
      keyUrl: 'https://api.together.xyz/settings/api-keys', keyHint: '',
      models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct-Turbo']
    },
    custom: {
      name: 'Custom (OpenAI-compatible)', style: 'openai', base: '', custom: true, keyOptional: true,
      keyUrl: '', keyHint: 'Optional',
      models: []
    }
  };
  const ORDER = Object.keys(PROVIDERS);

  // Read the stored keys into memory: decrypt encrypted ones, and encrypt any older plain-text key
  // in place. Also move the old single Gemini key into the per-provider storage (once).
  const keysReady = (async () => {
    for (const p of ORDER) {
      for (const store of [sessionStorage, localStorage]) {
        let raw = null; try { raw = store.getItem(keyName(p)); } catch (e) {}
        if (!raw) continue;
        if (raw.startsWith(ENC)) {
          try { keyMem[p] = await KEYRING.dec(raw); } catch (e) { /* the device key is gone (storage cleared): the key must be entered again */ try { store.removeItem(keyName(p)); } catch (er) {} }
        } else {
          keyMem[p] = raw;
          try { store.setItem(keyName(p), await KEYRING.enc(raw)); } catch (e) {}
        }
        break;
      }
    }
    try {
      const oldKey = localStorage.getItem('sdpdf.geminiKey');
      if (oldKey && !KEYS.get('gemini')) { KEYS.set('gemini', oldKey); if (!LS.get('ai.provider', '')) LS.set('ai.provider', 'gemini'); }
      if (oldKey) localStorage.removeItem('sdpdf.geminiKey');
      const oldModel = localStorage.getItem('sdpdf.geminiModel');
      if (oldModel && !LS.get('ai.gemini.model', '')) LS.set('ai.gemini.model', oldModel);
    } catch (e) {}
    try { if (document.documentElement.classList.contains('sd-settings-open')) render(); } catch (e) {}
  })();

  const base = (p) => p === 'custom' ? (LS.get('ai.custom.base', '') || '').replace(/\/+$/, '') : PROVIDERS[p].base;
  const model = (p) => LS.get('ai.' + p + '.model', '') || PROVIDERS[p].models[0] || '';
  const cachedModels = (p) => { try { return JSON.parse(LS.get('ai.' + p + '.models', '[]')); } catch (e) { return []; } };
  const activeProvider = () => { const p = LS.get('ai.provider', ''); return PROVIDERS[p] ? p : ''; };
  const ready = (p) => { p = p || activeProvider(); if (!p) return false; if (p === 'custom') return !!base('custom') && !!model('custom'); return !!KEYS.get(p); };

  async function readJson(r) {
    let j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) {
      const m = j && ((j.error && (j.error.message || j.error)) || j.message || j.detail);
      throw new Error((typeof m === 'string' ? m : '') || `${r.status} ${r.statusText || 'request failed'}`);
    }
    return j || {};
  }
  function headersFor(p) {
    const k = KEYS.get(p), st = PROVIDERS[p].style, h = { 'Content-Type': 'application/json' };
    if (st === 'anthropic') { h['x-api-key'] = k; h['anthropic-version'] = '2023-06-01'; h['anthropic-dangerous-direct-browser-access'] = 'true'; }
    else if (st === 'openai' && k) h.Authorization = 'Bearer ' + k;
    if (p === 'openrouter') { h['HTTP-Referer'] = location.origin; h['X-Title'] = 'SD-PDF'; }
    return h;
  }
  function netError(e, p) {
    if (e && /Failed to fetch|NetworkError|Load failed/i.test(e.message || '')) {
      return new Error(navigator.onLine ? `${PROVIDERS[p].name} could not be reached from the browser (blocked connection or wrong address).` : 'You are offline.');
    }
    return e;
  }

  async function listModels(p) {
    await keysReady;
    const P = PROVIDERS[p], b = base(p);
    if (!b) throw new Error('Enter the server address first.');
    try {
      if (P.style === 'gemini') {
        const j = await readJson(await fetch(`${b}/models?pageSize=200&key=${encodeURIComponent(KEYS.get(p))}`));
        return (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
      }
      if (P.noList) return P.models.slice();
      const j = await readJson(await fetch(`${b}/models`, { headers: headersFor(p) }));
      const arr = Array.isArray(j) ? j : (j.data || j.models || []);
      return arr.map(m => typeof m === 'string' ? m : (m.id || m.name)).filter(Boolean);
    } catch (e) { throw netError(e, p); }
  }

  async function chat(prompt, opts = {}) {
    await keysReady;
    const p = opts.provider || activeProvider();
    if (!p) throw new Error('Pick an AI provider in Settings › AI & API keys.');
    if (!ready(p)) throw new Error(`Add your ${PROVIDERS[p].name} API key in Settings › AI & API keys.`);
    const P = PROVIDERS[p], m = opts.model || model(p), b = base(p), sys = opts.system || '';
    try {
      if (P.style === 'gemini') {
        const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
        if (sys) body.systemInstruction = { parts: [{ text: sys }] };
        const j = await readJson(await fetch(`${b}/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(KEYS.get(p))}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
        const c = j.candidates && j.candidates[0];
        if (!c) throw new Error((j.promptFeedback && j.promptFeedback.blockReason) ? 'Blocked by Gemini: ' + j.promptFeedback.blockReason : 'No answer from Gemini');
        return ((c.content && c.content.parts) || []).map(x => x.text || '').join('') || '(no answer)';
      }
      if (P.style === 'anthropic') {
        const body = { model: m, max_tokens: opts.maxTokens || 4096, messages: [{ role: 'user', content: prompt }] };
        if (sys) body.system = sys;
        const j = await readJson(await fetch(`${b}/messages`, { method: 'POST', headers: headersFor(p), body: JSON.stringify(body) }));
        return (j.content || []).filter(x => x.type === 'text').map(x => x.text).join('') || '(no answer)';
      }
      const messages = sys ? [{ role: 'system', content: sys }, { role: 'user', content: prompt }] : [{ role: 'user', content: prompt }];
      const j = await readJson(await fetch(`${b}/chat/completions`, { method: 'POST', headers: headersFor(p), body: JSON.stringify({ model: m, messages }) }));
      const msg = j.choices && j.choices[0] && j.choices[0].message;
      const content = msg && msg.content;
      return (Array.isArray(content) ? content.map(x => x.text || '').join('') : content) || '(no answer)';
    } catch (e) { throw netError(e, p); }
  }

  window.sdpdfAI = {
    providers: PROVIDERS,
    active: activeProvider,
    ready: () => ready(),
    keysReady,
    label: () => { const p = activeProvider(); return p ? `${PROVIDERS[p].name.replace(/\s*\(.*\)$/, '')} · ${model(p)}` : ''; },
    // Document context is limited per provider so long PDFs don't exceed small context windows.
    contextLimit: () => ({ gemini: 400000, anthropic: 300000, openai: 200000, openrouter: 150000 }[activeProvider()] || 60000),
    chat
  };

  // ---------------------------------------------------------------------------
  // Display preferences (applied on every load)
  // ---------------------------------------------------------------------------
  function applyDisplayPrefs() {
    const scale = parseInt(LS.get('ui.scale', '100'), 10) || 100;
    document.documentElement.style.fontSize = scale === 100 ? '' : (16 * scale / 100) + 'px';
    document.documentElement.dataset.quickTools = LS.get('ui.quickTools', 'auto');
    document.documentElement.classList.toggle('sd-reduce-motion', LS.get('ui.reduceMotion', '0') === '1');
    try { window.sdpdfLayout && window.sdpdfLayout.refresh(); } catch (e) {}
  }
  applyDisplayPrefs();

  // ---------------------------------------------------------------------------
  // Settings screen
  // ---------------------------------------------------------------------------
  const SECTIONS = [
    ['account', 'Account', 'user-round'],
    ['ai', 'AI & API keys', 'sparkles'],
    ['display', 'Display & layout', 'monitor-smartphone'],
    ['window', 'Window & multitasking', 'app-window'],
    ['storage', 'Storage & privacy', 'shield-check'],
    ['backup', 'Backup settings', 'archive'],
    ['about', 'Install & about', 'info']
  ];
  let current = 'account';
  let showKey = {};

  const card = (title, inner, sub) => `<section class="sd-card bg-white border border-slate-200 rounded-2xl p-4 space-y-3"><div><h3 class="font-bold text-sm text-slate-900">${title}</h3>${sub ? `<p class="text-[11px] text-slate-500 mt-0.5 leading-relaxed">${sub}</p>` : ''}</div>${inner}</section>`;
  const row = (label, control, hint) => `<div class="flex items-center justify-between gap-3 py-1.5"><div class="min-w-0"><div class="text-xs font-semibold text-slate-800">${label}</div>${hint ? `<div class="text-[11px] text-slate-500 leading-snug">${hint}</div>` : ''}</div><div class="shrink-0">${control}</div></div>`;
  const toggle = (id, on) => `<button id="${id}" role="switch" aria-checked="${on}" class="sd-switch ${on ? 'on' : ''}"><span></span></button>`;
  const seg = (id, opts, val) => `<div id="${id}" class="sd-seg">${opts.map(([v, t]) => `<button data-v="${v}" class="${v === val ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  const btn = (id, label, tone = 'slate', icon = '') => `<button id="${id}" class="sd-btn sd-btn-${tone}">${icon ? `<i data-lucide="${icon}" class="w-4 h-4"></i>` : ''}<span>${label}</span></button>`;
  const input = (id, val, type = 'text', ph = '') => `<input id="${id}" type="${type}" value="${esc(val)}" placeholder="${esc(ph)}" autocomplete="off" autocapitalize="off" spellcheck="false" class="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-xs outline-none focus:border-blue-500" />`;

  function ensureShell() {
    let root = $('sd-settings');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'sd-settings';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Settings');
    root.className = 'hidden';
    root.innerHTML = `
      <div class="sd-set-top">
        <button id="sd-set-back" class="p-2 rounded-full hover:bg-slate-100 text-slate-700" title="Close settings"><i data-lucide="arrow-left" class="w-5 h-5"></i></button>
        <h2 class="font-extrabold text-base text-slate-900 flex-1">Settings</h2>
        <span class="text-[11px] text-slate-400 font-semibold">SD-PDF ${APP_VERSION}</span>
      </div>
      <div class="sd-set-main">
        <nav id="sd-set-nav" class="sd-set-nav no-scrollbar"></nav>
        <div id="sd-set-body" class="sd-set-body"></div>
      </div>`;
    document.body.appendChild(root);
    $('sd-set-back').onclick = closeSettings;
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeSettings(); } });
    return root;
  }

  function renderNav() {
    $('sd-set-nav').innerHTML = SECTIONS.map(([id, label, icon]) =>
      `<button data-sec="${id}" class="sd-nav-btn ${id === current ? 'on' : ''}"><i data-lucide="${icon}" class="w-4 h-4 shrink-0"></i><span>${label}</span></button>`).join('');
    $('sd-set-nav').querySelectorAll('[data-sec]').forEach(b => b.onclick = () => { current = b.dataset.sec; render(); $('sd-set-body').scrollTop = 0; });
    const on = $('sd-set-nav').querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function render() {
    renderNav();
    const body = $('sd-set-body');
    body.innerHTML = '';
    try { RENDER[current](body); } catch (e) { body.innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">Error: ${esc(e.message)}</div>`; }
    icons();
  }

  let lastFocus = null;
  function openSettings(section) {
    const root = ensureShell();
    if (section && SECTIONS.some(s => s[0] === section)) current = section;
    lastFocus = document.activeElement;
    root.classList.remove('hidden');
    document.documentElement.classList.add('sd-settings-open');
    render();
  }
  function closeSettings(fromPop) {
    const root = $('sd-settings'); if (!root || root.classList.contains('hidden')) return;
    root.classList.add('hidden');
    document.documentElement.classList.remove('sd-settings-open');
    try { renderAll(); } catch (e) {}
    if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) {}
  }
  // Android back button closes Settings first (capture phase runs before the app's own back handler),
  // then re-arms the same history guard the app uses so the next Back still behaves normally.
  window.addEventListener('popstate', (e) => {
    const root = $('sd-settings');
    if (root && !root.classList.contains('hidden')) {
      e.stopImmediatePropagation(); closeSettings(true);
      try { history.pushState({ sdpdf: 'guard' }, ''); } catch (err) {}
    }
  }, true);
  window.sdpdfOpenSettings = openSettings;
  window.sdpdfCloseSettings = closeSettings;

  const RENDER = {};

  // ---------- Account ----------
  RENDER.account = (body) => {
    const drive = window.sdpdfDrive, cfg = window.sdpdfCfg || {};
    const signed = drive && drive.signedIn();
    const u = drive && drive.user;
    body.innerHTML =
      card('Google account', `
        <div class="flex items-center gap-3">
          <div class="w-11 h-11 rounded-full ${signed ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'} flex items-center justify-center font-bold">${signed && u && u.displayName ? esc(u.displayName.trim()[0].toUpperCase()) : '<i data-lucide="user-round" class="w-5 h-5"></i>'}</div>
          <div class="min-w-0 flex-1">
            <div id="sd-acc-name" class="text-sm font-bold text-slate-900 truncate">${signed ? esc((u && u.displayName) || 'Signed in') : 'Not signed in'}</div>
            <div id="sd-acc-mail" class="text-[11px] text-slate-500 truncate">${signed ? esc((u && u.emailAddress) || 'Google Drive connected') : 'Sign in to open and save PDFs in Google Drive'}</div>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          ${signed ? btn('sd-acc-switch', 'Switch account', 'slate', 'repeat') + btn('sd-acc-out', 'Sign out', 'rose', 'log-out') : btn('sd-acc-in', 'Sign in with Google', 'green', 'log-in')}
        </div>
        ${row('Auto-save Drive files', toggle('sd-acc-auto', LS.get('driveAutoSave', '1') === '1'), 'PDFs opened from Drive save every change back to the same Drive file — no extra copies.')}
        <p class="text-[11px] text-slate-500 leading-relaxed">SD-PDF only asks Google for Drive access. The sign-in lasts about an hour and is kept for this window only; nothing is sent anywhere else.</p>`,
        'Used for Google Drive (open, save a copy, update the original).') +
      card('Google sign-in setup (advanced)', `
        <label class="block text-xs font-semibold text-slate-700 space-y-1"><span>OAuth Client ID</span>${input('sd-acc-cid', cfg.clientId || '')}</label>
        ${(cfg.clientId || '') === (window.SDPDF_GOOGLE_CLIENT_ID || '') ? '<div class="text-[11px] font-semibold text-emerald-700">Using the built-in SD-PDF sign-in ✓</div>' : '<div class="text-[11px] font-semibold text-amber-700">Using a different Client ID. If Google says “Error 400: origin_mismatch”, tap “Use default”.</div>'}
        <p class="text-[11px] text-slate-500 leading-relaxed">From Google Cloud › APIs &amp; Services › Credentials (Web client) in your <strong>SD-PDF</strong> project. This site's address must be in its Authorized JavaScript origins. Leave as is unless you know you need to change it.</p>
        <div class="grid grid-cols-2 gap-2">${btn('sd-acc-cid-save', 'Save', 'blue', 'save')}${btn('sd-acc-cid-reset', 'Use default', 'slate', 'rotate-ccw')}</div>`);

    const refresh = () => render();
    const signIn = async (prompt) => {
      if (!drive) return toast('Google Drive is not available', 'error');
      if (!navigator.onLine) return toast('You are offline', 'error');
      try { await drive.ensureToken(prompt); try { await drive.whoami(); } catch (e) {} toast('Signed in to Google', 'success'); refresh(); }
      catch (e) { toast(e.message || 'Sign-in failed', 'error'); }
    };
    if ($('sd-acc-in')) $('sd-acc-in').onclick = () => signIn('select_account');
    if ($('sd-acc-switch')) $('sd-acc-switch').onclick = () => { drive.token = null; drive.user = null; LS.set('googleHint', ''); try { sessionStorage.removeItem('sdpdf.gtoken'); } catch (e) {} signIn('select_account'); };
    if ($('sd-acc-out')) $('sd-acc-out').onclick = () => {
      try { google.accounts.oauth2.revoke(drive.token, () => {}); } catch (e) {}
      drive.token = null; drive.user = null; try { sessionStorage.removeItem('sdpdf.gtoken'); } catch (e) {}
      LS.set('googleName', ''); LS.set('googleHint', '');
      toast('Signed out of Google'); refresh();
    };
    if (signed && !u && drive) drive.whoami().then(() => { if (current === 'account' && !$('sd-settings').classList.contains('hidden')) refresh(); }).catch(() => {});
    $('sd-acc-auto').onclick = () => { LS.set('driveAutoSave', LS.get('driveAutoSave', '1') === '1' ? '0' : '1'); try { window.sdpdfDriveSync && window.sdpdfDriveSync.check(true); } catch (e) {} refresh(); };
    $('sd-acc-cid-save').onclick = () => {
      const v = $('sd-acc-cid').value.trim();
      if (v && !/\.apps\.googleusercontent\.com$/.test(v)) return toast('That does not look like a Google OAuth Client ID', 'error');
      LS.set('googleClientId', v); drive && (drive.token = null); toast('Client ID saved', 'success'); refresh();
    };
    $('sd-acc-cid-reset').onclick = () => { LS.set('googleClientId', ''); drive && (drive.token = null); toast('Using the built-in SD-PDF Client ID', 'success'); refresh(); };
  };

  // ---------- AI providers ----------
  RENDER.ai = (body) => {
    const act = activeProvider();
    const opts = [['', 'Off — on-device assistant only']].concat(ORDER.map(p => [p, PROVIDERS[p].name + (ready(p) ? ' ✓' : '')]));
    body.innerHTML =
      card('Assistant engine', `
        <select id="sd-ai-active" class="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-xs font-semibold">${opts.map(([v, t]) => `<option value="${v}" ${v === act ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <div id="sd-ai-active-note" class="text-[11px] ${act && !ready(act) ? 'text-amber-700' : 'text-slate-500'} leading-relaxed">${act ? (ready(act) ? `Assistant answers with <strong>${esc(window.sdpdfAI.label())}</strong>. The document's text is sent to this provider when you ask.` : 'Add a key for this provider below to use it.') : 'Nothing leaves your phone. Pick a provider for written AI answers.'}</div>
        ${row('Remember API keys on this device', toggle('sd-ai-remember', rememberKeys()), 'Off = keys are forgotten when you close SD-PDF.')}`,
        'Choose which AI writes summaries and answers in the Assistant.') +
      `<div class="space-y-3" id="sd-ai-list">${ORDER.map(providerCard).join('')}</div>` +
      `<p class="text-[11px] text-slate-500 leading-relaxed px-1">Keys are stored only in this browser on this device and are sent only to the provider they belong to. Use keys with spending limits. Some providers block requests from web apps; if "Test" fails with a connection error, use OpenRouter instead, which reaches most models.</p>`;

    $('sd-ai-active').onchange = (e) => { LS.set('ai.provider', e.target.value); toast(e.target.value ? 'Assistant: ' + PROVIDERS[e.target.value].name : 'Assistant: on-device only', 'success'); render(); };
    $('sd-ai-remember').onclick = () => {
      const on = !rememberKeys(); LS.set('ai.rememberKeys', on ? '1' : '0');
      ORDER.forEach(p => { const k = KEYS.get(p); if (k) KEYS.set(p, k); });   // move keys to the chosen storage
      toast(on ? 'Keys will be remembered on this device' : 'Keys will be forgotten when SD-PDF closes'); render();
    };
    ORDER.forEach(wireProvider);
  };

  function providerCard(p) {
    const P = PROVIDERS[p], key = KEYS.get(p), m = model(p);
    const list = Array.from(new Set([...(cachedModels(p).length ? cachedModels(p) : []), ...P.models, ...(m ? [m] : [])]));
    const open = LS.get('ai.open.' + p, '') === '1' || p === activeProvider();
    const state = ready(p) ? '<span class="sd-pill sd-pill-green">Ready</span>' : (key ? '' : '<span class="sd-pill">No key</span>');
    return `<details class="sd-card bg-white border border-slate-200 rounded-2xl" data-prov="${p}" ${open ? 'open' : ''}>
      <summary class="flex items-center gap-2 p-4 cursor-pointer select-none">
        <span class="font-bold text-sm text-slate-900 flex-1">${esc(P.name)}</span>
        ${P.free ? '<span class="sd-pill sd-pill-blue">Free tier</span>' : ''}${p === activeProvider() ? '<span class="sd-pill sd-pill-fuchsia">Active</span>' : ''}${state}
        <i data-lucide="chevron-down" class="w-4 h-4 text-slate-400 sd-chev"></i>
      </summary>
      <div class="px-4 pb-4 space-y-3">
        ${P.custom ? `<label class="block text-xs font-semibold text-slate-700 space-y-1"><span>Server address (base URL)</span>${input('sd-ai-base-' + p, LS.get('ai.custom.base', ''), 'url', 'e.g. http://192.168.1.5:11434/v1 or https://…/v1')}</label>` : ''}
        <label class="block text-xs font-semibold text-slate-700 space-y-1"><span>API key${P.keyOptional ? ' (optional)' : ''}</span>
          <div class="flex gap-1.5">${input('sd-ai-key-' + p, key, showKey[p] ? 'text' : 'password', P.keyHint || 'Paste your key')}
            <button data-eye="${p}" class="px-2.5 rounded-xl border border-slate-300 text-slate-600" title="Show or hide key"><i data-lucide="${showKey[p] ? 'eye-off' : 'eye'}" class="w-4 h-4"></i></button></div></label>
        <label class="block text-xs font-semibold text-slate-700 space-y-1"><span>Model</span>
          <div class="flex gap-1.5">
            <select id="sd-ai-model-${p}" class="flex-1 min-w-0 px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs">${list.map(x => `<option ${x === m ? 'selected' : ''}>${esc(x)}</option>`).join('')}<option value="__custom">Type a model name…</option></select>
            <button data-load="${p}" class="px-2.5 rounded-xl border border-slate-300 text-slate-600 flex items-center gap-1 text-[11px] font-semibold" title="Load every model this provider offers"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i><span>Load models</span></button>
          </div></label>
        <div id="sd-ai-cm-wrap-${p}" class="hidden">${input('sd-ai-cm-' + p, '', 'text', 'exact model id')}</div>
        <div class="text-[11px] text-slate-500" id="sd-ai-count-${p}">${cachedModels(p).length ? cachedModels(p).length + ' models loaded from ' + esc(P.name.replace(/\s*\(.*\)$/, '')) : 'Suggested models shown. Tap “Load models” for the full, current list.'}</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          ${btn('sd-ai-save-' + p, 'Save', 'blue', 'save')}${btn('sd-ai-test-' + p, 'Test', 'slate', 'plug-zap')}
          ${p !== activeProvider() ? btn('sd-ai-use-' + p, 'Use this', 'fuchsia', 'check') : ''}${key ? btn('sd-ai-del-' + p, 'Remove key', 'rose', 'trash-2') : ''}
        </div>
        ${P.keyUrl ? `<a href="${P.keyUrl}" target="_blank" rel="noopener" class="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700"><i data-lucide="external-link" class="w-3.5 h-3.5"></i>Get a ${esc(P.name.replace(/\s*\(.*\)$/, ''))} API key</a>` : ''}
        <div id="sd-ai-out-${p}" class="text-[11px]"></div>
      </div>
    </details>`;
  }

  function wireProvider(p) {
    const P = PROVIDERS[p];
    const det = document.querySelector(`[data-prov="${p}"]`); if (!det) return;
    det.addEventListener('toggle', () => LS.set('ai.open.' + p, det.open ? '1' : ''));
    const sel = $('sd-ai-model-' + p), out = $('sd-ai-out-' + p);
    sel.onchange = () => $('sd-ai-cm-wrap-' + p).classList.toggle('hidden', sel.value !== '__custom');
    det.querySelector('[data-eye]').onclick = (e) => { e.preventDefault(); keepTyped(p); showKey[p] = !showKey[p]; render(); };
    const save = (quiet) => {
      KEYS.set(p, $('sd-ai-key-' + p).value.trim());
      if (P.custom) LS.set('ai.custom.base', $('sd-ai-base-' + p).value.trim());
      const m = sel.value === '__custom' ? $('sd-ai-cm-' + p).value.trim() : sel.value;
      if (m) LS.set('ai.' + p + '.model', m);
      if (!quiet) toast(P.name + ' saved', 'success');
    };
    $('sd-ai-save-' + p).onclick = () => { save(); render(); };
    det.querySelector('[data-load]').onclick = async (e) => {
      e.preventDefault(); save(true);
      if (!P.keyOptional && !KEYS.get(p) && P.style !== 'openai') { out.innerHTML = '<span class="text-amber-700">Add your API key first.</span>'; return; }
      out.innerHTML = '<span class="text-slate-500">Loading models…</span>';
      try {
        const ms = (await listModels(p)).sort((a, b) => a.localeCompare(b));
        if (!ms.length) throw new Error('The provider returned no models.');
        LS.set('ai.' + p + '.models', JSON.stringify(ms)); toast(ms.length + ' models loaded', 'success'); render();
      } catch (err) { out.innerHTML = `<span class="text-rose-700">${esc(err.message)}</span>`; }
    };
    $('sd-ai-test-' + p).onclick = async () => {
      save(true);
      out.innerHTML = '<span class="text-slate-500">Testing…</span>';
      try {
        const t0 = performance.now();
        const ans = await chat('Reply with exactly: OK', { provider: p, maxTokens: 20 });
        out.innerHTML = `<span class="text-emerald-700 font-semibold">Works ✓</span> <span class="text-slate-500">${esc(model(p))} replied in ${((performance.now() - t0) / 1000).toFixed(1)}s: “${esc(String(ans).slice(0, 60))}”</span>`;
      } catch (err) { out.innerHTML = `<span class="text-rose-700">${esc(err.message)}</span>`; }
    };
    const use = $('sd-ai-use-' + p); if (use) use.onclick = () => { save(true); LS.set('ai.provider', p); toast('Assistant: ' + P.name, 'success'); render(); };
    const del = $('sd-ai-del-' + p); if (del) del.onclick = () => { if (!confirm(`Remove the saved ${P.name} key from this device?`)) return; KEYS.set(p, ''); if (activeProvider() === p) LS.set('ai.provider', ''); toast('Key removed'); render(); };
  }
  // Keep unsaved typing when the card re-renders (e.g. show/hide key)
  function keepTyped(p) { const k = $('sd-ai-key-' + p); if (k && k.value.trim() !== KEYS.get(p)) KEYS.set(p, k.value.trim()); }

  // ---------- Display ----------
  RENDER.display = (body) => {
    const theme = (typeof state !== 'undefined' && state.theme) || 'light';
    body.innerHTML =
      card('Reading theme', seg('sd-d-theme', [['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark']], theme)) +
      card('Text & button size', seg('sd-d-scale', [['90', 'Small'], ['100', 'Normal'], ['112', 'Large'], ['125', 'Largest']], LS.get('ui.scale', '100')),
        'Makes the whole app bigger or smaller. “Large” is comfortable on the Fold cover screen.') +
      card('Quick tools bar', seg('sd-d-qt', [['auto', 'Auto'], ['expanded', 'Always open'], ['collapsed', 'Folded'], ['hidden', 'Hidden']], LS.get('ui.quickTools', 'auto')),
        'The floating pen / highlight / comment bar on the page. Auto folds it on narrow screens (cover screen, split screen, pop-up) so it does not cover the page.') +
      card('Motion', row('Reduce animations', toggle('sd-d-motion', LS.get('ui.reduceMotion', '0') === '1')));
    $('sd-d-theme').querySelectorAll('button').forEach(b => b.onclick = () => { state.theme = b.dataset.v; try { schedulePersist(); renderAll(); } catch (e) {} render(); });
    $('sd-d-scale').querySelectorAll('button').forEach(b => b.onclick = () => { LS.set('ui.scale', b.dataset.v); applyDisplayPrefs(); render(); });
    $('sd-d-qt').querySelectorAll('button').forEach(b => b.onclick = () => { LS.set('ui.quickTools', b.dataset.v); try { window.sdpdfLayout && window.sdpdfLayout.resetQuickTools(); } catch (e) {} applyDisplayPrefs(); render(); });
    $('sd-d-motion').onclick = () => { LS.set('ui.reduceMotion', LS.get('ui.reduceMotion', '0') === '1' ? '0' : '1'); applyDisplayPrefs(); render(); };
  };

  // ---------- Window & multitasking ----------
  RENDER.window = (body) => {
    const L = window.sdpdfLayout ? window.sdpdfLayout.info() : { mode: '?', w: innerWidth, h: innerHeight };
    body.innerHTML =
      card('This window right now', `
        <div class="grid grid-cols-2 gap-2 text-xs">
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[10px] uppercase font-bold text-slate-400">Layout</div><div id="sd-w-mode" class="font-bold text-slate-900 mt-0.5">${esc(L.label || L.mode)}</div></div>
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[10px] uppercase font-bold text-slate-400">Size</div><div id="sd-w-size" class="font-bold text-slate-900 mt-0.5 tabular-nums">${L.w} × ${L.h}</div></div>
        </div>`, 'SD-PDF re-arranges itself whenever the window changes: cover screen, inner screen, split screen, pop-up window or Flex mode.') +
      card('Drag and drop', row('Drop files to open', toggle('sd-w-dnd', LS.get('dnd.enabled', '1') === '1'), 'Drag PDFs or photos from My Files, Gallery or another app in split screen onto SD-PDF.') +
        `<ul class="text-[11px] text-slate-600 space-y-1 list-disc pl-4 leading-relaxed">
          <li>Drop several PDFs at once — each opens in its own tab.</li>
          <li>Drop photos — each becomes a PDF page document.</li>
          <li>Press and hold a document tab, then drag it left or right to reorder your tabs.</li></ul>`) +
      card('Split screen & pop-up on Galaxy Z Fold', `
        <ul class="text-[11px] text-slate-600 space-y-1.5 list-disc pl-4 leading-relaxed">
          <li><strong>Split screen:</strong> swipe in the Edge panel or open Recents, tap the SD-PDF icon › <em>Open in split screen view</em>.</li>
          <li><strong>Pop-up window:</strong> Recents › SD-PDF icon › <em>Open in pop-up view</em>, or swipe diagonally down from a top corner while SD-PDF is open.</li>
          <li><strong>Flex mode:</strong> half-fold the phone; the page stays on top and tools move to the bottom half.</li>
          <li>Two SD-PDF windows stay in sync: changes saved in one window appear in the other when you tap it.</li></ul>`);
    $('sd-w-dnd').onclick = () => { LS.set('dnd.enabled', LS.get('dnd.enabled', '1') === '1' ? '0' : '1'); render(); };
  };

  // ---------- Storage & privacy ----------
  RENDER.storage = (body) => {
    const eph = !!(typeof state !== 'undefined' && state.ephemeralMode);
    body.innerHTML =
      card('Saving on this device', row("Don't store locally (RAM-only)", toggle('sd-s-eph', eph), 'For shared phones. Turning it on wipes saved PDFs from this device.') +
        `<div id="sd-s-usage" class="text-[11px] text-slate-500">Checking storage…</div>
         <div id="sd-s-persist" class="text-[11px] text-slate-500"></div>`) +
      card('Clear data', `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${btn('sd-s-wipe', 'Wipe saved PDFs & workspace', 'rose', 'trash-2')}${btn('sd-s-clearkeys', 'Forget all API keys', 'slate', 'key-round')}</div>`,
        'Wiping removes every PDF, note and signature stored by SD-PDF on this device. Files in Google Drive are not touched.');
    $('sd-s-eph').onclick = async () => { try { await toggleEphemeralMode(); } catch (e) { toast(e.message, 'error'); } render(); };
    $('sd-s-wipe').onclick = () => { if (!confirm('Delete every PDF, note and signature saved by SD-PDF on this device? This cannot be undone.')) return; const b = $('btn-reset-storage'); if (b) b.click(); setTimeout(render, 600); };
    $('sd-s-clearkeys').onclick = () => { if (!confirm('Forget every saved AI API key on this device?')) return; ORDER.forEach(p => KEYS.set(p, '')); LS.set('ai.provider', ''); toast('All API keys removed'); render(); };
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { const el = $('sd-s-usage'); if (el) el.textContent = `Using ${fmt(e.usage)} of about ${fmt(e.quota)} available to SD-PDF.`; }).catch(() => {});
    else $('sd-s-usage').textContent = '';
    if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(p => { const el = $('sd-s-persist'); if (el) el.textContent = p ? 'Protected storage: on — Android will not clear SD-PDF files to free space.' : 'Protected storage: off — install SD-PDF to the home screen so Android keeps its files.'; }).catch(() => {});
  };
  const fmt = (b) => { try { return formatBytes(b || 0); } catch (e) { return Math.round((b || 0) / 1048576) + ' MB'; } };

  // ---------- Backup ----------
  RENDER.backup = (body) => {
    body.innerHTML =
      card('Export settings', row('Include API keys', toggle('sd-b-keys', false), 'Only if you will keep the file private.') + btn('sd-b-export', 'Download settings file', 'blue', 'download'),
        'Saves your AI providers, models, display and layout choices to a file so you can restore them on another phone or after reinstalling. PDFs are not included.') +
      card('Import settings', btn('sd-b-import', 'Choose settings file…', 'slate', 'upload') + '<input id="sd-b-file" type="file" accept="application/json,.json" class="hidden" />');
    let withKeys = false;
    $('sd-b-keys').onclick = () => { withKeys = !withKeys; $('sd-b-keys').classList.toggle('on', withKeys); $('sd-b-keys').setAttribute('aria-checked', withKeys); };
    $('sd-b-export').onclick = () => {
      const data = { app: 'SD-PDF', version: APP_VERSION, exported: new Date().toISOString(), settings: {}, keys: {} };
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^sdpdf\./.test(k) && !/\.key$|gtoken|driveMap|driveFolderId/.test(k)) data.settings[k] = localStorage.getItem(k); } } catch (e) {}
      if (withKeys) ORDER.forEach(p => { const k = KEYS.get(p); if (k) data.keys[p] = k; });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      try { triggerDownload(blob, 'sd-pdf-settings.json'); } catch (e) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sd-pdf-settings.json'; a.click(); }
      toast('Settings file saved', 'success');
    };
    $('sd-b-import').onclick = () => $('sd-b-file').click();
    $('sd-b-file').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data || data.app !== 'SD-PDF' || typeof data.settings !== 'object') throw new Error('This is not an SD-PDF settings file.');
        let n = 0;
        Object.entries(data.settings).forEach(([k, v]) => { if (/^sdpdf\./.test(k) && typeof v === 'string') { localStorage.setItem(k, v); n++; } });
        Object.entries(data.keys || {}).forEach(([p, v]) => { if (PROVIDERS[p] && typeof v === 'string') { KEYS.set(p, v); n++; } });
        applyDisplayPrefs(); toast(`Restored ${n} settings`, 'success'); render();
      } catch (err) { toast(err.message || 'Could not read that file', 'error'); }
      e.target.value = '';
    };
  };

  // ---------- About ----------
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { installEvt = e; });
  RENDER.about = (body) => {
    const standalone = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches;
    body.innerHTML =
      card('Install', standalone ? '<div class="text-xs text-emerald-700 font-semibold">Running as an installed app ✓</div>' : btn('sd-a-install', 'Install SD-PDF on this phone', 'blue', 'download'),
        'Installed, SD-PDF opens PDFs from My Files (“Open with”), receives files from the Share menu, works offline and supports split screen and pop-up view.') +
      card('Updates', `<div class="text-xs text-slate-700">Version <strong>${APP_VERSION}</strong></div>${btn('sd-a-update', 'Check for updates', 'slate', 'refresh-cw')}<div id="sd-a-upd" class="text-[11px] text-slate-500"></div>`) +
      card('About', `<div class="text-[11px] text-slate-600 leading-relaxed space-y-1"><p>SD-PDF — read, annotate, sign, OCR, split, merge and convert PDFs on your phone.</p><p><a class="text-blue-700 font-semibold" href="/privacy" target="_blank">Privacy</a> · <a class="text-blue-700 font-semibold" href="/terms" target="_blank">Terms</a></p></div>`);
    const ib = $('sd-a-install');
    if (ib) ib.onclick = async () => {
      if (installEvt) { installEvt.prompt(); try { const r = await installEvt.userChoice; if (r.outcome === 'accepted') toast('Installing SD-PDF…', 'success'); } catch (e) {} installEvt = null; }
      else toast("Use Chrome's ⋮ menu › Add to Home screen › Install");
    };
    $('sd-a-update').onclick = async () => {
      const out = $('sd-a-upd'); out.textContent = 'Checking…';
      try {
        const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
        if (!reg) { out.textContent = 'Updates install automatically when you reload.'; return; }
        await reg.update();
        out.textContent = reg.installing || reg.waiting ? 'A new version is downloading — you will be asked to reload.' : 'You have the latest version.';
      } catch (e) { out.textContent = navigator.onLine ? 'Could not check right now.' : 'You are offline.'; }
    };
  };

  // ---------------------------------------------------------------------------
  // Styles for the settings screen (independent of Tailwind so it always lays out)
  // ---------------------------------------------------------------------------
  const css = document.createElement('style');
  css.textContent = `
  #sd-settings{position:fixed;inset:0;z-index:60;background:#f1f3f5;display:flex;flex-direction:column;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
  #sd-settings.hidden{display:none}
  #sd-settings button:focus:not(:focus-visible){outline:none}
  .sd-set-top{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#fff;border-bottom:1px solid #e2e8f0;flex-shrink:0}
  .sd-set-main{flex:1;min-height:0;display:flex;flex-direction:column}
  .sd-set-nav{display:flex;gap:6px;padding:8px 12px;overflow-x:auto;background:#fff;border-bottom:1px solid #e2e8f0;flex-shrink:0}
  .sd-nav-btn{display:flex;align-items:center;gap:6px;padding:7px 12px;border-radius:999px;font-size:12px;font-weight:600;color:#334155;background:#f1f5f9;white-space:nowrap}
  .sd-nav-btn.on{background:#0f172a;color:#fff}
  .sd-set-body{flex:1;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:12px;max-width:760px;width:100%;margin:0 auto}
  @media (min-width:700px){
    .sd-set-main{flex-direction:row}
    .sd-set-nav{flex-direction:column;width:230px;overflow-y:auto;overflow-x:hidden;border-bottom:0;border-right:1px solid #e2e8f0;padding:12px}
    .sd-nav-btn{border-radius:12px;padding:10px 12px;background:transparent;font-size:13px}
    .sd-nav-btn:hover{background:#f1f5f9}.sd-nav-btn.on{background:#fee2e2;color:#b91c1c}
    .sd-set-body{padding:20px 24px}
  }
  /* Flex mode on the Fold (half folded, horizontal hinge): keep content in the top half */
  @media (vertical-viewport-segments:2){ .sd-set-main{flex-direction:column} .sd-set-body{max-height:env(viewport-segment-height 0 0, 50vh)} }
  .sd-switch{width:42px;height:24px;border-radius:999px;background:#cbd5e1;position:relative;transition:background .15s}
  .sd-switch span{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .15s}
  .sd-switch.on{background:#2563eb}.sd-switch.on span{transform:translateX(18px)}
  .sd-seg{display:flex;flex-wrap:wrap;gap:4px;background:#f1f5f9;padding:4px;border-radius:14px}
  .sd-seg button{flex:1 1 auto;padding:8px 10px;border-radius:10px;font-size:12px;font-weight:600;color:#475569;min-width:64px}
  .sd-seg button.on{background:#fff;color:#0f172a;box-shadow:0 1px 3px rgba(0,0,0,.12)}
  .sd-btn{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;padding:10px 12px;border-radius:12px;font-size:12px;font-weight:700}
  .sd-btn:disabled{opacity:.5}
  .sd-btn-blue{background:#2563eb;color:#fff}.sd-btn-green{background:#16a34a;color:#fff}.sd-btn-fuchsia{background:#c026d3;color:#fff}
  .sd-btn-rose{background:#fff;color:#be123c;border:1px solid #fecdd3}.sd-btn-slate{background:#fff;color:#334155;border:1px solid #cbd5e1}
  .sd-pill{font-size:10px;font-weight:700;padding:2px 8px;border-radius:999px;background:#f1f5f9;color:#64748b;white-space:nowrap}
  .sd-pill-green{background:#dcfce7;color:#15803d}.sd-pill-blue{background:#dbeafe;color:#1d4ed8}.sd-pill-fuchsia{background:#fae8ff;color:#a21caf}
  details[data-prov] summary::-webkit-details-marker{display:none} details[data-prov] summary{list-style:none}
  details[open] .sd-chev{transform:rotate(180deg)}
  .theme-dark #sd-settings{background:#111317}
  .theme-dark #sd-settings .sd-set-top,.theme-dark #sd-settings .sd-set-nav,.theme-dark #sd-settings .sd-card{background:#1c1f24;border-color:#2c313a}
  .theme-dark #sd-settings .text-slate-900,.theme-dark #sd-settings .text-slate-800{color:#f1f5f9}
  .theme-dark #sd-settings .text-slate-700,.theme-dark #sd-settings .text-slate-600{color:#cbd5e1}
  .theme-dark #sd-settings input,.theme-dark #sd-settings select{background:#111317;color:#f1f5f9;border-color:#3a404a}
  .theme-dark #sd-settings .sd-nav-btn{color:#cbd5e1;background:#2c313a}
  .theme-dark #sd-settings .sd-nav-btn.on{background:#f1f5f9;color:#0f172a}
  @media (min-width:700px){.theme-dark #sd-settings .sd-nav-btn{background:transparent}.theme-dark #sd-settings .sd-nav-btn.on{background:#3b1d1d;color:#fecaca}}
  .theme-dark #sd-settings .sd-btn-slate,.theme-dark #sd-settings .sd-btn-rose{background:#1c1f24}
  .theme-dark #sd-settings .sd-seg{background:#111317}.theme-dark #sd-settings .sd-seg button.on{background:#2c313a;color:#fff}
  `;
  document.head.appendChild(css);

  // ---------------------------------------------------------------------------
  // Entry points: header gear (all sizes), home hero, "?tool=settings"
  // ---------------------------------------------------------------------------
  function injectButtons() {
    const share = $('btn-share-top');
    if (share && !$('btn-settings-top')) {
      const b = document.createElement('button');
      b.id = 'btn-settings-top'; b.title = 'Settings'; b.setAttribute('aria-label', 'Settings');
      b.className = 'p-2 rounded-full hover:bg-slate-100 text-slate-600 transition';
      b.innerHTML = '<i data-lucide="settings" class="w-4 h-4"></i>';
      b.onclick = () => openSettings();
      share.parentNode.insertBefore(b, share);
      icons();
    }
    const create = $('btn-home-create');
    if (create && !$('btn-home-settings')) {
      const b = document.createElement('button');
      b.id = 'btn-home-settings';
      b.className = 'px-4 py-2.5 rounded-xl bg-black/25 hover:bg-black/35 text-white font-semibold text-xs sm:text-sm border border-white/25 transition flex items-center gap-1.5';
      b.innerHTML = '<i data-lucide="settings" class="w-4 h-4"></i> Settings';
      b.onclick = () => openSettings();
      create.parentNode.appendChild(b);
      icons();
    }
  }
  function init() {
    injectButtons();
    const q = new URLSearchParams(location.search);
    if (q.get('tool') === 'settings') setTimeout(() => openSettings(q.get('section') || undefined), 700);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  setTimeout(injectButtons, 1600);
})();
