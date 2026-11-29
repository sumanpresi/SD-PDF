/* SD-PDF service worker: offline app shell, cached CDN libraries, Android "Share to SD-PDF". */
const VERSION = 'sdpdf-v19';
const SHELL = ['/', '/index.html', '/sd-pdf-plus.js', '/sd-pdf-zoom.js', '/sd-pdf-edittext.js', '/sd-pdf-annot.js', '/sd-pdf-safety.js', '/sd-pdf-organize.js', '/sd-pdf-watermark.js', '/sd-pdf-ocr.js', '/sd-pdf-readaloud.js', '/fonts/NotoSansDevanagari-Regular.ttf', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];
const CDN_HOSTS = ['cdn.tailwindcss.com', 'unpkg.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com', 'tessdata.projectnaptha.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sdpdf-v') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Android share sheet → SD-PDF
  if (e.request.method === 'POST' && url.pathname === '/share-target') {
    e.respondWith((async () => {
      try {
        const form = await e.request.formData();
        const files = form.getAll('file');
        const inbox = await caches.open('sdpdf-share-inbox');
        let n = 0;
        for (const f of files) {
          if (!f || !f.size) continue;
          await inbox.put(new Request(`/__shared/${Date.now()}_${n++}`), new Response(f, { headers: { 'Content-Type': f.type || 'application/pdf', 'X-File-Name': encodeURIComponent(f.name || 'shared.pdf') } }));
        }
      } catch (err) {}
      return Response.redirect('/?shared=1', 303);
    })());
    return;
  }

  if (e.request.method !== 'GET') return;

  // Never cache Google sign-in or Drive/Gemini API calls
  if (/googleapis\.com$|accounts\.google\.com$|generativelanguage/.test(url.hostname) && !url.hostname.startsWith('fonts.')) return;

  // App pages: network first, fall back to cache when offline
  if (e.request.mode === 'navigate' || (url.origin === location.origin && SHELL.includes(url.pathname))) {
    e.respondWith(fetch(e.request).then(res => {
      const copy = res.clone(); caches.open(VERSION).then(c => c.put(url.pathname === '/' || e.request.mode === 'navigate' ? '/' : e.request, copy)); return res;
    }).catch(() => caches.match(e.request.mode === 'navigate' ? '/' : e.request).then(r => r || caches.match('/'))));
    return;
  }

  // Libraries and OCR language data: cache first
  if (CDN_HOSTS.includes(url.hostname) || url.origin === location.origin) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return res;
    })));
  }
});
