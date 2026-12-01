/* SD-PDF: Google account button in the top-right corner of the app bar.
 *  Signed out:  "Sign in" button (icon only on phones).
 *  Signed in:   round avatar with the account's initial; tap for name, email, Switch account,
 *               Account settings and Sign out.
 *  Session ran out (Google tokens last about an hour): the avatar stays, with an amber dot;
 *               tap it to reconnect the same account.
 * Uses the same Google sign-in as Google Drive (window.sdpdfDrive from sd-pdf-plus.js).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => { try { showToast(m, t); } catch (e) {} };
  const icons = () => { try { lucide.createIcons(); } catch (e) {} };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('sdpdf.' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('sdpdf.' + k, v); } catch (e) {} }
  };
  const drive = () => window.sdpdfDrive;

  // Remembered between visits so the avatar shows straight away, even before Google answers.
  function remembered() { return { name: LS.get('googleName', ''), email: LS.get('googleHint', '') }; }
  function remember(u) {
    if (!u) return;
    if (u.displayName) LS.set('googleName', u.displayName);
    if (u.emailAddress) LS.set('googleHint', u.emailAddress);
  }
  function initial(name, email) {
    const s = (name || email || '').trim();
    return s ? s[0].toUpperCase() : '';
  }
  // Warm brown avatar inside a blue-violet ring, as in the design Suman shared.
  const colourFor = () => '#5b3424';

  function state() {
    const d = drive();
    const live = !!(d && d.signedIn());
    const u = (d && d.user) || null;
    const mem = remembered();
    const name = (u && u.displayName) || mem.name;
    const email = (u && u.emailAddress) || mem.email;
    return { live, known: live || !!email, name, email };
  }

  function render() {
    const btn = $('btn-account-top');
    if (!btn) return;
    const s = state();
    if (!s.known) {
      btn.className = 'shrink-0 flex items-center gap-1.5 pl-2 pr-2 sm:pr-3 py-1.5 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold shadow-sm transition';
      btn.title = 'Sign in with Google';
      btn.setAttribute('aria-label', 'Sign in with Google');
      btn.innerHTML = '<i data-lucide="circle-user-round" class="w-4 h-4"></i><span class="hidden sm:inline">Sign in</span>';
    } else {
      const letter = initial(s.name, s.email);
      btn.className = 'shrink-0 relative w-8 h-8 rounded-full p-[2px] transition hover:scale-105 ' + (s.live ? 'bg-gradient-to-br from-blue-500 via-violet-500 to-fuchsia-500' : 'bg-slate-300');
      btn.title = s.live ? `Google account: ${s.name || s.email}` : `${s.name || s.email} — tap to reconnect`;
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = `<span class="w-full h-full rounded-full border-2 border-white flex items-center justify-center text-white text-sm font-bold" style="background:${colourFor(s.email || s.name)}">${letter ? esc(letter) : '<i data-lucide="user-round" class="w-4 h-4"></i>'}</span>` +
        (s.live ? '' : '<span class="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-amber-400 border-2 border-white"></span>');
    }
    icons();
  }

  async function signIn(prompt) {
    const d = drive();
    if (!d) return toast('Google sign-in is not available', 'error');
    if (!navigator.onLine) return toast('You are offline', 'error');
    try {
      await d.ensureToken(prompt);
      try { remember(await d.whoami()); } catch (e) {}
      render();
      const s = state();
      toast(`Signed in${s.name ? ' as ' + s.name : ''}`, 'success');
    } catch (e) {
      toast(e.message || 'Sign-in failed', 'error');
    }
    render();
  }

  function signOut() {
    const d = drive();
    try { if (d && d.token) google.accounts.oauth2.revoke(d.token, () => {}); } catch (e) {}
    if (d) { d.token = null; d.user = null; }
    try { sessionStorage.removeItem('sdpdf.gtoken'); } catch (e) {}
    LS.set('googleName', ''); LS.set('googleHint', '');
    closeMenu(); render();
    toast('Signed out of Google');
  }

  function closeMenu() { const m = $('sd-account-menu'); if (m) m.remove(); }

  function openMenu() {
    closeMenu();
    const s = state();
    const btn = $('btn-account-top');
    const r = btn.getBoundingClientRect();
    const m = document.createElement('div');
    m.id = 'sd-account-menu';
    m.setAttribute('role', 'menu');
    m.className = 'fixed z-[80] w-72 max-w-[calc(100vw-16px)] bg-white rounded-2xl shadow-2xl border border-slate-200 p-3 text-slate-800';
    m.style.top = Math.round(r.bottom + 8) + 'px';
    m.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + 'px';
    const item = (id, icon, label, cls = 'text-slate-700 hover:bg-slate-100') =>
      `<button id="${id}" role="menuitem" class="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-semibold ${cls} transition"><i data-lucide="${icon}" class="w-4 h-4"></i>${label}</button>`;
    m.innerHTML = `
      <div class="flex items-center gap-3 px-1 pb-3 mb-2 border-b border-slate-100">
        <span class="w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-white text-lg font-bold" style="background:${colourFor(s.email || s.name)}">${esc(initial(s.name, s.email) || '?')}</span>
        <div class="min-w-0">
          <div class="text-sm font-bold truncate">${esc(s.name || 'Google account')}</div>
          <div class="text-xs text-slate-500 truncate">${esc(s.email)}</div>
          <div class="mt-0.5 text-[11px] font-semibold ${s.live ? 'text-emerald-600' : 'text-amber-600'}">${s.live ? '● Connected to Google Drive' : '● Session ended — reconnect to use Drive'}</div>
        </div>
      </div>
      ${s.live ? '' : item('sd-acc-menu-reconnect', 'refresh-cw', 'Reconnect', 'text-white bg-blue-600 hover:bg-blue-700')}
      ${item('sd-acc-menu-switch', 'repeat', 'Switch account')}
      ${item('sd-acc-menu-settings', 'settings', 'Account settings')}
      ${item('sd-acc-menu-out', 'log-out', 'Sign out', 'text-rose-600 hover:bg-rose-50')}`;
    document.body.appendChild(m);
    icons();
    if ($('sd-acc-menu-reconnect')) $('sd-acc-menu-reconnect').onclick = () => { closeMenu(); signIn(''); };
    $('sd-acc-menu-switch').onclick = () => {
      closeMenu();
      const d = drive();
      if (d) { d.token = null; d.user = null; }
      try { sessionStorage.removeItem('sdpdf.gtoken'); } catch (e) {}
      LS.set('googleHint', '');
      signIn('select_account');
    };
    $('sd-acc-menu-settings').onclick = () => { closeMenu(); try { window.sdpdfOpenSettings && window.sdpdfOpenSettings('account'); } catch (e) {} };
    $('sd-acc-menu-out').onclick = signOut;
    setTimeout(() => {
      const away = (e) => { if (!m.contains(e.target) && e.target !== btn && !btn.contains(e.target)) { closeMenu(); document.removeEventListener('pointerdown', away, true); } };
      document.addEventListener('pointerdown', away, true);
    }, 0);
  }

  function mount() {
    if ($('btn-account-top')) return;
    const share = $('btn-share-top');
    if (!share || !share.parentNode) return;
    const btn = document.createElement('button');
    btn.id = 'btn-account-top';
    btn.type = 'button';
    share.parentNode.insertBefore(btn, share.nextSibling);   // far right of the app bar
    btn.addEventListener('click', () => {
      if ($('sd-account-menu')) return closeMenu();
      if (!state().known) return signIn('select_account');
      openMenu();
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    window.addEventListener('resize', closeMenu);
    render();
    // Name and email for a sign-in kept from earlier in this window.
    const d = drive();
    if (d && d.signedIn() && !d.user) d.whoami().then(u => { remember(u); render(); }).catch(() => {});
  }

  // Sign-ins and sign-outs made elsewhere (Drive panel, Settings) update the avatar too.
  let last = '';
  setInterval(() => {
    const s = state(); const d = drive();
    if (d && d.user) remember(d.user);
    const key = [s.live, s.name, s.email].join('|');
    if (key !== last) { last = key; render(); }
  }, 1500);

  window.sdpdfAccount = { render, signIn };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
