/* SD-PDF service worker: offline app shell, cached CDN libraries, Android "Share to SD-PDF". */
const VERSION = 'sdpdf-v60';
// Libraries live at fixed, versioned addresses, so they are kept in their own cache that
// survives app updates (otherwise every update would wipe them and break offline use).
const LIB = 'sdpdf-lib-1';
// The core libraries, fonts and the OCR engine all ship with the app itself (in /vendor and /styles).
// The OCR engine (about 8 MB) is fetched the first time Recognize Text is used, not at install.
const LIBS = [];
// Versioned vendor folders that are big and only needed by one tool: cached on first use in LIB,
// so an app update does not throw them away.
const LIB_PATHS = ['/vendor/tesseract-5.1.1/'];
const SHELL = ['/', '/index.html', '/sd-pdf-config.js', '/sd-pdf-qtboot.js', '/sd-pdf-core.js', '/sd-pdf-plus.js', '/sd-pdf-zoom.js', '/sd-pdf-edittext.js', '/sd-pdf-annot.js', '/sd-pdf-safety.js', '/sd-pdf-organize.js', '/sd-pdf-watermark.js', '/sd-pdf-ocr.js', '/sd-pdf-textlayer.js', '/sd-pdf-selmenu.js', '/sd-pdf-htmlexport.js', '/sd-pdf-readaloud.js', '/sd-pdf-settings.js', '/sd-pdf-account.js', '/sd-pdf-layout.js', '/sd-pdf-protect.js', '/sd-pdf-qpdf-worker.js', '/vendor/qpdf/qpdf.js', '/vendor/qpdf/qpdf.wasm', '/sd-pdf-toolsearch.js', '/sd-pdf-semantic.js', '/sd-pdf-embed-worker.js', '/sd-pdf-formdetect.js', '/sd-pdf-compare.js', '/sd-pdf-findredact.js', '/sd-pdf-a11y.js', '/styles/app.css', '/vendor/fonts/fonts.css', '/vendor/fonts/inter-latin-400-normal.woff2', '/vendor/fonts/inter-latin-500-normal.woff2', '/vendor/fonts/inter-latin-600-normal.woff2', '/vendor/fonts/inter-latin-700-normal.woff2', '/vendor/fonts/inter-latin-800-normal.woff2', '/vendor/fonts/caveat-latin-600-normal.woff2', '/vendor/fonts/playfair-display-latin-700-normal.woff2', '/vendor/lucide.min.js', '/vendor/pdf-lib.min.js', '/vendor/pdfjs/pdf.min.js', '/vendor/pdfjs/pdf.worker.min.js', '/fonts/NotoSansDevanagari-Regular.ttf', '/fonts/NotoSansDevanagari-Bold.ttf', '/vendor/fontkit.umd.min.js', '/vendor/regenerator-runtime.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/tools.png'];
const CDN_HOSTS = ['cdn.tailwindcss.com', 'unpkg.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com', 'tessdata.projectnaptha.com'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION); await c.addAll(SHELL);
    const lib = await caches.open(LIB);
    await Promise.all(LIBS.map(async u => {
      if (await lib.match(u)) return;
      try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await lib.put(u, r); }
      catch (err) { try { const r = await fetch(u, { mode: 'no-cors' }); await lib.put(u, r); } catch (e2) {} }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sdpdf-v') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Android share sheet → SD-PDF
  if (e.request.method === 'POST' && url.pathname === '/share-target') {
    e.respondWith((async () => {
      // Diagnostics for the page's message when nothing arrives: how many form fields, how many
      // were files, and how many of those were empty (a browser that could not read the file).
      let fields = 0, fileCount = 0, empty = 0, saved = 0;
      try {
        const form = await e.request.formData();
        const values = [...form.values()]; fields = values.length;
        // Every attached file, whatever field name the browser used (not every browser uses 'file').
        const files = values.filter(v => typeof v === 'object' && v && 'size' in v); fileCount = files.length;
        const inbox = await caches.open('sdpdf-share-inbox');
        let n = 0;
        for (const f of files) {
          if (!f || !f.size) { empty++; continue; }
          await inbox.put(new Request(`/__shared/${Date.now()}_${n++}`), new Response(f, { headers: { 'Content-Type': f.type || 'application/pdf', 'X-File-Name': encodeURIComponent(f.name || 'shared.pdf') } }));
          saved++;
        }
      } catch (err) { empty = -1; }
      if (!saved) return Response.redirect(`/?shared=1&why=${encodeURIComponent(`fields ${fields}, files ${fileCount}, empty ${empty}`)}`, 303);
      return Response.redirect('/?shared=1', 303);
    })());
    return;
  }

  if (e.request.method !== 'GET') return;

  // Never cache Google sign-in or Drive/Gemini API calls
  if (/googleapis\.com$|accounts\.google\.com$|generativelanguage/.test(url.hostname) && !url.hostname.startsWith('fonts.')) return;
  if (url.origin !== location.origin && !CDN_HOSTS.includes(url.hostname)) return;   // AI providers and other APIs: straight to the network

  // The app itself (the page and its files): straight from this version's cache, so SD-PDF — and
  // a PDF opened from WhatsApp — starts without waiting on the network for ~35 files. Each release
  // bumps VERSION; the browser then installs the new files in the background and the app offers
  // to reload ("A new version of SD-PDF is ready").
  const appPage = e.request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html');
  if (url.origin === location.origin && (appPage || (e.request.mode !== 'navigate' && SHELL.includes(url.pathname)))) {
    const key = appPage ? '/' : url.pathname;
    e.respondWith((async () => {
      const c = await caches.open(VERSION);
      const hit = await c.match(key);
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok && !res.redirected) c.put(key, res.clone());
        return res;
      } catch (err) {
        return (await caches.match(key)) || (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }
  // Other pages (privacy, terms…): network first, cached copy when offline. (These used to be
  // stored as '/', which could replace the app page in the offline cache.)
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request).then(r => r || caches.match('/'))));
    return;
  }

  // Libraries, fonts, OCR engine and language data: cache first, kept across updates
  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.match(e.request, { ignoreVary: true }).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(LIB).then(c => c.put(e.request, copy)); }
      return res;
    })));
    return;
  }
  if (url.origin === location.origin && LIB_PATHS.some(p => url.pathname.startsWith(p))) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(LIB).then(c => c.put(e.request, copy)); }
      return res;
    })));
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return res;
    })));
  }
});
