/* SD-PDF core: viewer, annotations, forms, signing, redaction, organize, export.
   Moved out of index.html byte-for-byte; loaded as a normal (blocking) script at the same spot, so
   every later sd-pdf-*.js file still sees its globals. */
    if (window.pdfjsLib) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
      // Security (CVE-2024-4367): a crafted PDF font could run its own code when PDF.js is
      // allowed to compile fonts with eval. Force it off for every document the app opens.
      (function () {
        const original = pdfjsLib.getDocument.bind(pdfjsLib);
        pdfjsLib.getDocument = function (src) {
          let opts = src;
          if (src instanceof Uint8Array || src instanceof ArrayBuffer) opts = { data: src };
          else if (typeof src === 'string' || src instanceof URL) opts = { url: String(src) };
          return original(Object.assign({}, opts, { isEvalSupported: false }));
        };
      })();
    }

    // =========================================================================
    // COLLISION-FREE UUID GENERATOR (Replaces Date.now() IDs everywhere)
    // =========================================================================
    function uid(prefix = 'id') {
      if (window.crypto && typeof crypto.randomUUID === 'function') {
        return `${prefix}-${crypto.randomUUID()}`;
      }
      const arr = new Uint8Array(8);
      if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
      else for (let i = 0; i < 8; i++) arr[i] = Math.floor(Math.random() * 256);
      return `${prefix}-${Date.now().toString(36)}-${Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('')}`;
    }

    // =========================================================================
    // UNIFIED INDEXEDDB STORAGE (Both Workspace State & Binary PDFs — No localStorage Quota!)
    // =========================================================================
    const IDB_NAME = 'sd_pdf_workspace_db_v4';
    const IDB_PDF_STORE = 'pdfs';
    const IDB_META_STORE = 'meta';

    function openAppDb() {
      return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_PDF_STORE)) db.createObjectStore(IDB_PDF_STORE);
          if (!db.objectStoreNames.contains(IDB_META_STORE)) db.createObjectStore(IDB_META_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      });
    }

    async function idbPut(storeName, key, value) {
      const db = await openAppDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`IndexedDB write failed (${storeName})`));
      });
    }

    async function idbGet(storeName, key) {
      const db = await openAppDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result !== undefined ? req.result : null);
        req.onerror = () => reject(req.error || new Error(`IndexedDB read failed (${storeName})`));
      });
    }

    async function idbWipeAll() {
      const db = await openAppDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([IDB_PDF_STORE, IDB_META_STORE], 'readwrite');
        tx.objectStore(IDB_PDF_STORE).clear();
        tx.objectStore(IDB_META_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB clear transaction failed'));
      });
      // Verify both stores are genuinely empty
      const remaining = await new Promise((resolve, reject) => {
        const tx = db.transaction([IDB_PDF_STORE, IDB_META_STORE], 'readonly');
        const c1 = tx.objectStore(IDB_PDF_STORE).count();
        const c2 = tx.objectStore(IDB_META_STORE).count();
        tx.oncomplete = () => resolve((c1.result || 0) + (c2.result || 0));
        tx.onerror = () => reject(tx.error || new Error('IndexedDB verification failed'));
      });
      if (remaining > 0) throw new Error(`Storage wipe incomplete (${remaining} record(s) still present)`);
      try { localStorage.removeItem('sd_pdf_workspace_v3'); localStorage.removeItem('sd_pdf_workspace_v2'); } catch (e) {}
      return true;
    }

    // =========================================================================
    // PBKDF2-SHA256 + ATTEMPT LOCKOUT (UI-Only Privacy Cover)
    // =========================================================================
    const pinAttempts = {};

    function generateSaltHex() {
      const arr = new Uint8Array(16);
      if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
      else for (let i = 0; i < 16; i++) arr[i] = Math.floor(Math.random() * 256);
      return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    async function derivePinHash(pin, saltHex) {
      if (window.crypto && crypto.subtle) {
        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: enc.encode(saltHex), iterations: 100000, hash: 'SHA-256' },
          keyMaterial, 256
        );
        return 'pbkdf2_' + Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
      }
      let h = 2166136261;
      const input = `${saltHex}:${pin}`;
      for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 16777619); }
      return 'fnv_' + (h >>> 0).toString(16);
    }

    function checkPinRateLimit(docId) {
      const rec = pinAttempts[docId];
      if (!rec) return 0;
      const remainingMs = (rec.lockedUntil || 0) - Date.now();
      return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
    }

    function persistPinAttempts() {
      if (typeof state !== 'undefined' && state.ephemeralMode) return;
      idbPut(IDB_META_STORE, 'pin_attempts', { ...pinAttempts }).catch((err) => {
        showStorageWarning(`PIN lockout state failed to persist (${err?.message || 'IndexedDB error'}) — lockout may reset on reload.`);
      });
    }

    function recordPinFailure(docId) {
      if (!pinAttempts[docId]) pinAttempts[docId] = { count: 0, lockedUntil: 0 };
      pinAttempts[docId].count += 1;
      if (pinAttempts[docId].count >= 5) { pinAttempts[docId].lockedUntil = Date.now() + 30000; pinAttempts[docId].count = 0; }
      persistPinAttempts();
    }

    function resetPinFailures(docId) {
      delete pinAttempts[docId];
      persistPinAttempts();
    }

    // =========================================================================
    // STANDARDS-COMPLIANT PURE-JS OOXML .DOCX BUILDER
    // =========================================================================
    const CRC_TABLE = (() => {
      const t = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[i] = c >>> 0;
      }
      return t;
    })();

    function crc32Bytes(bytes) {
      let c = 0xFFFFFFFF;
      for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function createStoredZip(files) {
      const encoder = new TextEncoder();
      const localParts = [], centralParts = [];
      let offset = 0;
      for (const file of files) {
        const nameBytes = encoder.encode(file.name);
        const dataBytes = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
        const crc = crc32Bytes(dataBytes), size = dataBytes.length;

        const localHeader = new ArrayBuffer(30 + nameBytes.length);
        const lv = new DataView(localHeader);
        lv.setUint32(0, 0x04034B50, true); lv.setUint16(4, 20, true);
        lv.setUint32(14, crc, true); lv.setUint32(18, size, true); lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        new Uint8Array(localHeader, 30).set(nameBytes);
        localParts.push(new Uint8Array(localHeader), dataBytes);

        const centralHeader = new ArrayBuffer(46 + nameBytes.length);
        const cv = new DataView(centralHeader);
        cv.setUint32(0, 0x02014B50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
        cv.setUint32(16, crc, true); cv.setUint32(20, size, true); cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true);
        new Uint8Array(centralHeader, 46).set(nameBytes);
        centralParts.push(new Uint8Array(centralHeader));
        offset += 30 + nameBytes.length + size;
      }
      const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
      const eocd = new ArrayBuffer(22);
      const ev = new DataView(eocd);
      ev.setUint32(0, 0x06054B50, true);
      ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
      ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
      return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      });
    }

    function escapeXml(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    }

    function buildValidDocxBlob(doc, formEntries) {
      const paragraphsXml = [];
      const addPara = (text, bold = false, sizeHalfPt = 22) => {
        paragraphsXml.push(`<w:p><w:r><w:rPr>${bold ? '<w:b/>' : ''}<w:sz w:val="${sizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`);
      };
      addPara(doc.name, true, 32);
      doc.pages.forEach((p, idx) => {
        addPara(`Page ${idx + 1}`, true, 26);
        const text = (p.plainText || '').trim() || '(No extractable text on this page)';
        text.split(/\n+/).forEach(line => addPara(line, false, 22));
        const pageComments = doc.comments.filter(c => c.pageIndex === idx);
        if (pageComments.length > 0) {
          addPara('Comments:', true, 20);
          pageComments.forEach(c => addPara(`- [${c.author}, ${c.time}${c.resolved ? ', Resolved' : ''}] ${c.text}`, false, 20));
        }
      });
      if (formEntries.length > 0) {
        addPara('Filled Form Fields', true, 26);
        formEntries.forEach(([k, v]) => addPara(`${k}: ${v}`, false, 22));
      }
      const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
      const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphsXml.join('')}<w:sectPr/></w:body></w:document>`;
      return createStoredZip([
        { name: '[Content_Types].xml', content: contentTypes },
        { name: '_rels/.rels', content: rels },
        { name: 'word/document.xml', content: documentXml }
      ]);
    }

    // =========================================================================
    // INITIAL SAMPLE DOCUMENTS
    // =========================================================================
    // The welcome pages are HTML, so their search / summary text is read from that HTML when the
    // samples are created. A hand-typed copy went out of date when the wording changed.
    // (Invoice and form keep their typed text: it reads better than their table cells.)
    function sampleHtmlToText(html) {
      if (!html || typeof DOMParser === 'undefined') return '';
      const root = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body;
      const BLOCK = /^(DIV|P|H[1-6]|LI|TR|TD|TH|SECTION|HEADER|FOOTER|TABLE|UL|OL|LABEL)$/;
      const parts = [];
      const walk = (el) => {
        const hasBlockChild = [...el.children].some(c => BLOCK.test(c.tagName));
        if (!hasBlockChild) {
          const t = el.textContent.replace(/\s+/g, ' ').trim();
          if (t) parts.push(/[.!?:]$/.test(t) ? t : t + '.');
          return;
        }
        el.childNodes.forEach(n => {
          if (n.nodeType === 1) walk(n);
          else if (n.nodeType === 3) { const t = n.textContent.replace(/\s+/g, ' ').trim(); if (t) parts.push(/[.!?:]$/.test(t) ? t : t + '.'); }
        });
      };
      walk(root.firstElementChild);
      return parts.join(' ');
    }
    function createInitialDocs() {
      const docs = buildInitialDocs();
      docs.forEach(d => d.id === 'doc-welcome' && d.pages.forEach(p => { if (p.html) { const t = sampleHtmlToText(p.html); if (t) p.plainText = t; } }));
      return docs;
    }
    function buildInitialDocs() {
      return [
        {
          id: 'doc-welcome',
          name: 'SD-PDF-Welcome.pdf',
          sizeLabel: 'Sample',
          modified: 'Today, 12:45 PM',
          starred: true,
          locked: false,
          passcodeHash: '',
          passcodeSalt: '',
          type: 'rich',
          indexingComplete: true,
          metadata: { title: 'Welcome to SD-PDF', author: 'SD-PDF Studio', creator: 'SD-PDF Web Engine', subject: 'Getting Started' },
          sanitizationReport: { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 },
          acroFormFields: [],
          bookmarks: [{ pageIndex: 0, label: 'Welcome Cover' }, { pageIndex: 1, label: '02 Prepare Polished PDFs' }],
          comments: [{ id: 'c-init-1', pageIndex: 1, x: 78, y: 24, author: 'You', text: 'Comments export as native PDF /Text sticky-note annotations with full text, author, and timestamp!', time: '12:30 PM', resolved: false }],
          pages: [
            {
              id: 'p-w1', rotation: 0, annotations: [], textExtracted: true,
              plainText: 'Welcome to SD-PDF. Your files stay on this phone, Private mode for shared devices, fill any form, remove hidden actions from PDFs, and add real PDF comments.',
              html: `
                <div class="bg-gradient-to-br from-[#FA0F00] via-[#FF3B2F] to-[#FF6B4A] text-white p-6 sm:p-9 rounded-t-sm">
                  <div class="flex items-center gap-2.5 mb-5">
                    <img src="/icons/icon-192.png" alt="SD-PDF Logo" class="w-10 h-10 object-contain rounded-lg bg-white/95 p-1 shadow-sm" />
                    <span class="font-bold text-lg tracking-tight">SD-PDF</span>
                  </div>
                  <h1 class="text-2xl sm:text-4xl font-light tracking-tight leading-tight">Welcome to SD-PDF</h1>
                  <div class="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div class="bg-white/95 text-slate-800 rounded-xl p-4 shadow-lg">
                      <div class="text-[11px] font-bold text-slate-400 uppercase mb-2">What you can do</div>
                      <div class="space-y-1.5 text-xs font-medium">
                        <div class="flex items-center gap-2 text-slate-700"><span class="w-2 h-2 rounded-full bg-amber-400"></span> Saved on your phone, or Private mode</div>
                        <div class="flex items-center gap-2 text-slate-700"><span class="w-2 h-2 rounded-full bg-blue-500"></span> Fill forms: text, lists, options, ticks</div>
                        <div class="flex items-center gap-2 text-slate-700"><span class="w-2 h-2 rounded-full bg-rose-500"></span> Remove hidden scripts and metadata</div>
                        <div class="flex items-center gap-2 text-slate-900 font-bold"><span class="w-2 h-2 rounded-full bg-emerald-500"></span> Add comments that open in any PDF app</div>
                      </div>
                    </div>
                    <div class="bg-white/15 backdrop-blur border border-white/25 rounded-xl p-4">
                      <div class="text-xs font-semibold uppercase tracking-wider text-rose-100">Real Exports</div>
                      <div class="text-lg font-extrabold mt-1">PDF, DOCX, PNG, JPG &amp; CSV</div>
                      <div class="mt-2 inline-block px-2.5 py-1 rounded bg-white text-acrobat-600 text-xs font-bold shadow-sm">Tap "Convert" above</div>
                    </div>
                  </div>
                </div>
                <div class="p-6 sm:p-9 space-y-4">
                  <h2 class="text-lg sm:text-xl font-medium text-slate-800">Everything happens on your phone.</h2>
                  <div class="flex items-start gap-3 pt-1">
                    <span class="text-2xl font-light text-slate-400 pr-3 border-r border-slate-300">01</span>
                    <div class="space-y-2.5">
                      <h3 class="text-base sm:text-lg font-bold text-acrobat-600">Edit, fill forms, clean up and export</h3>
                      <p class="text-xs sm:text-sm text-slate-600 leading-relaxed">Your PDFs are saved on this phone so they're here next time, or turn on <strong>Private mode</strong> on shared devices so nothing is saved.</p>
                    </div>
                  </div>
                </div>`
            },
            {
              id: 'p-w2', rotation: 0, annotations: [], textExtracted: true,
              plainText: '02 Prepare polished PDFs. Background indexing resumes automatically after reload. Structural edits preserve AcroForm values. Any PNG, JPG, WebP, or GIF image converts cleanly to PDF.',
              html: `
                <div class="p-6 sm:p-10 space-y-5">
                  <div class="flex items-baseline gap-3">
                    <span class="text-3xl sm:text-4xl font-bold text-sky-700">02</span>
                    <h2 class="text-2xl sm:text-3xl font-light text-slate-700">Prepare polished PDFs</h2>
                  </div>
                  <p class="text-base sm:text-lg italic font-medium text-sky-700">Create, combine, clean up and organize</p>
                  <div class="space-y-3 text-xs sm:text-sm text-slate-600 leading-relaxed">
                    <p><strong class="text-slate-800">Search keeps going.</strong> If you close the app while a PDF is being prepared for search, it picks up where it left off next time.</p>
                    <p><strong class="text-slate-800">Safe sharing.</strong> Removes hidden scripts, auto-run actions, attachments and author details from a PDF before you send it.</p>
                  </div>
                </div>`
            }
          ]
        },
        {
          id: 'doc-invoice',
          name: 'Invoice_FashionApparel.pdf',
          sizeLabel: 'Sample',
          modified: 'Today, 11:20 AM',
          starred: false, locked: false, passcodeHash: '', passcodeSalt: '', type: 'rich', indexingComplete: true,
          metadata: { title: 'Invoice #INV-2026-041', author: 'Fashion Apparel Co.', creator: 'SD-PDF Billing', subject: 'Invoice' },
          sanitizationReport: { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 },
          acroFormFields: [],
          bookmarks: [{ pageIndex: 0, label: 'Invoice #INV-2026-041' }],
          comments: [],
          pages: [{
            id: 'p-inv1', rotation: 0, annotations: [], textExtracted: true,
            plainText: 'INVOICE. Customer Name: Fashion Apparel Co. Date: 11/29/2026. Address: 28 Rosemont Avenue, Los Angeles, CA 90031. Item 001000 Original Tee Qty 100 Price $35 Total $3,500. Item 032500 Signature Pant Qty 200 Price $40 Total $8,000. Total Due $11,500.',
            html: `
              <div class="p-7 sm:p-11 space-y-6">
                <div class="flex items-start justify-between border-b-2 border-slate-900 pb-4">
                  <h1 class="text-3xl sm:text-5xl font-black tracking-[0.18em] text-slate-900">INVOICE</h1>
                  <div class="text-right text-xs text-slate-500"><div class="font-bold text-slate-800">#INV-2026-041</div><div>11 / 29 / 2026</div></div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm border-b border-slate-300 pb-4">
                  <div><span class="font-bold text-slate-500 uppercase text-[11px] block">Customer Name</span><span class="font-semibold text-slate-900">Fashion Apparel Co.</span></div>
                  <div><span class="font-bold text-slate-500 uppercase text-[11px] block">Billing Address</span><span class="text-slate-700">28 Rosemont Avenue, Los Angeles, CA 90031</span></div>
                </div>
                <table class="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead><tr class="border-b-2 border-slate-800 text-[11px] uppercase tracking-wider text-slate-600"><th class="py-2">Item #</th><th class="py-2">Product</th><th class="py-2 text-right">Qty</th><th class="py-2 text-right">Price</th><th class="py-2 text-right">Total</th></tr></thead>
                  <tbody class="divide-y divide-slate-200">
                    <tr><td class="py-3 font-mono text-slate-600">001000</td><td class="py-3 font-medium text-slate-900">Original Tee</td><td class="py-3 text-right">100</td><td class="py-3 text-right">$35</td><td class="py-3 text-right font-semibold">$3,500</td></tr>
                    <tr><td class="py-3 font-mono text-slate-600">032500</td><td class="py-3 font-medium text-slate-900">Signature Pant</td><td class="py-3 text-right">200</td><td class="py-3 text-right">$40</td><td class="py-3 text-right font-semibold">$8,000</td></tr>
                    <tr class="bg-slate-50"><td colspan="3"></td><td class="py-3 text-right font-bold uppercase text-slate-700">Due</td><td class="py-3 text-right font-black text-base text-slate-900">$11,500</td></tr>
                  </tbody>
                </table>
              </div>`
          }]
        },
        {
          id: 'doc-form',
          name: 'Return_to_Work_Form.pdf',
          sizeLabel: 'Sample',
          modified: 'Yesterday',
          starred: true, locked: false, passcodeHash: '', passcodeSalt: '', type: 'rich', indexingComplete: true,
          metadata: { title: 'Graduated Return to Work Agreement', author: 'HR Operations', creator: 'SD-PDF Forms', subject: 'Workplace Agreement' },
          sanitizationReport: { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 },
          acroFormFields: [],
          bookmarks: [{ pageIndex: 0, label: '1. Employee & Program Details' }],
          comments: [],
          pages: [{
            id: 'p-f1', rotation: 0, annotations: [], textExtracted: true,
            plainText: 'Graduated Return to Work Agreement. Interactive Fillable Form. Employee details and Program details.',
            html: `
              <div class="p-6 sm:p-9 space-y-5">
                <div class="flex items-center justify-between border-b-2 border-slate-900 pb-3">
                  <div class="flex items-center gap-2"><span class="w-8 h-8 rounded-full bg-slate-900 text-white flex items-center justify-center font-bold text-xs">Q</span><span class="text-lg font-light text-slate-800">Workplace Form</span></div>
                  <span class="text-[11px] text-slate-500">Interactive Form • Page 1</span>
                </div>
                <h1 class="text-2xl sm:text-3xl font-light text-slate-900 leading-tight">Graduated Return to Work Agreement</h1>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-5 bg-slate-100/80 p-4 rounded-xl border border-slate-200">
                  <div class="space-y-3">
                    <div class="font-semibold text-sm text-slate-800 border-b border-slate-800 pb-1">1. Employee details</div>
                    <div class="grid grid-cols-3 gap-2">
                      <div><label class="text-[10px] font-semibold text-slate-600">Title</label><input class="form-field-input" data-field="Title" placeholder="Ms/Mr" /></div>
                      <div class="col-span-2"><label class="text-[10px] font-semibold text-slate-600">Given names</label><input class="form-field-input" data-field="Given names" placeholder="Enter given names" /></div>
                    </div>
                    <div><label class="text-[10px] font-semibold text-slate-600">Surname</label><input class="form-field-input" data-field="Surname" placeholder="Enter surname" /></div>
                  </div>
                  <div class="space-y-3">
                    <div class="font-semibold text-sm text-slate-800 border-b border-slate-800 pb-1">2. Program details</div>
                    <div><label class="text-[10px] font-semibold text-slate-600">Program goal</label><input class="form-field-input" data-field="Program goal" placeholder="Full-time transition" /></div>
                    <div><label class="text-[10px] font-semibold text-slate-600">Location</label><input class="form-field-input" data-field="Location" placeholder="City / Office" /></div>
                  </div>
                </div>
              </div>`
          }]
        }
      ];
    }

    // =========================================================================
    // APP STATE & UNIFIED INDEXEDDB PERSISTENCE (With Ephemeral Mode Support)
    // =========================================================================
    const pdfJsRegistry = {};
    const rawBytesRegistry = {};
    let lazyObserver = null;
    let activeIndexingController = null;

    const state = {
      view: 'reader',
      ephemeralMode: false, // When true: ZERO writes to IndexedDB/localStorage!
      docs: createInitialDocs(),
      openTabIds: ['doc-welcome', 'doc-invoice', 'doc-form'],
      activeDocId: 'doc-welcome',
      currentPage: 0,
      zoom: 1.0,
      theme: 'light',
      activePanel: null,
      leftDrawer: null,
      cursorTool: 'select',
      drawColor: '#E1251B',
      highlightColor: 'rgba(253, 224, 71, 0.45)',
      savedSignatures: [{ id: 'sig-init-1', type: 'text', label: 'A. Sharma', font: 'Caveat' }],
      selectedSignatureId: 'sig-init-1',
      searchQuery: '',
      searchMatchedPages: [],
      searchMatchCursor: 0,
      homeFilter: 'all',
      homeSearch: '',
      isReadingAloud: false,
      speechRate: 1.0,
      unlockedDocIds: new Set(),
      formValues: {}
    };

    function showStorageWarning(msg) {
      const banner = document.getElementById('storage-warning-banner');
      document.getElementById('storage-warning-text').textContent = msg;
      banner.classList.remove('hidden'); banner.classList.add('flex');
    }

    let persistTimer = null;
    function schedulePersist() {
      if (state.ephemeralMode) return;
      if (persistTimer) clearTimeout(persistTimer);
      persistTimer = setTimeout(persistStateNow, 250);
    }

    async function persistStateNow() {
      if (state.ephemeralMode) return true;
      try {
        const payload = {
          theme: state.theme,
          docs: state.docs,
          openTabIds: state.openTabIds,
          activeDocId: state.activeDocId,
          savedSignatures: state.savedSignatures,
          selectedSignatureId: state.selectedSignatureId,
          formValues: state.formValues
        };
        await idbPut(IDB_META_STORE, 'workspace_state', payload);
        return true;
      } catch (err) {
        showStorageWarning(`Couldn't save on this device (${err.name || err.message || 'quota'}). Export your PDF to avoid data loss.`);
        return false;
      }
    }

    async function toggleEphemeralMode() {
      const targetEphemeral = !state.ephemeralMode;
      if (targetEphemeral) {
        try {
          // every saved PDF must be in memory before storage is wiped, or it would be lost
          try { await loadAllSavedPdfs(); } catch (e) {}
          await idbWipeAll();
          state.ephemeralMode = true;
          showToast('RAM-only mode enabled — verified local storage wiped', 'success');
        } catch (err) {
          showStorageWarning(`Couldn't delete saved data (${err.message || 'storage error'}). Clear this site's data in browser settings.`);
          showToast('Local storage wipe failed — data may still be on disk', 'error');
        }
      } else {
        state.ephemeralMode = false;
        let failedPdfs = 0;
        for (const doc of state.docs) {
          if (doc.type === 'pdf-binary' && rawBytesRegistry[doc.id]) {
            try { await idbPut(IDB_PDF_STORE, doc.id, rawBytesRegistry[doc.id]); }
            catch (e) { failedPdfs++; }
          }
        }
        const metaOk = await persistStateNow();
        if (failedPdfs > 0 || !metaOk) {
          const msg = `Local save re-enabled, but ${failedPdfs} PDF(s)${!metaOk ? ' and workspace state' : ''} couldn't be saved on this device.`;
          showStorageWarning(msg);
          showToast(msg, 'error');
        } else {
          showToast('Saving on this device is back on', 'success');
        }
      }
      renderAll();
    }

    async function hydrateStateAsync() {
      try {
        const savedAttempts = await idbGet(IDB_META_STORE, 'pin_attempts');
        if (savedAttempts && typeof savedAttempts === 'object') {
          Object.assign(pinAttempts, savedAttempts);
        }
        const saved = await idbGet(IDB_META_STORE, 'workspace_state');
        if (!saved) return;
        if (saved.theme && ['light', 'sepia', 'dark'].includes(saved.theme)) state.theme = saved.theme;
        if (Array.isArray(saved.docs) && saved.docs.length > 0) state.docs = saved.docs;
        // A welcome sample saved by an older version still has the out-of-date search text: refresh it
        // (only while its pages are still the untouched sample pages).
        const savedWelcome = state.docs.find(d => d.id === 'doc-welcome' && d.type === 'rich');
        if (savedWelcome) savedWelcome.pages.forEach(p => { if (p.html && (p.id === 'p-w1' || p.id === 'p-w2')) { const t = sampleHtmlToText(p.html); if (t) p.plainText = t; } });
        if (Array.isArray(saved.openTabIds)) state.openTabIds = saved.openTabIds.filter(id => state.docs.some(d => d.id === id));
        if (saved.activeDocId) state.activeDocId = saved.activeDocId;
        if (Array.isArray(saved.savedSignatures) && saved.savedSignatures.length > 0) state.savedSignatures = saved.savedSignatures;
        if (saved.selectedSignatureId) state.selectedSignatureId = saved.selectedSignatureId;
        if (saved.formValues && typeof saved.formValues === 'object') state.formValues = saved.formValues;

        // Only the PDF on screen is read back now (unless a file is arriving from another app, which
        // will take the screen anyway); every other saved PDF loads in the background afterwards.
        // Reading and parsing every saved PDF before showing anything made start-up — and opening a
        // PDF from WhatsApp — slower with every document kept.
        if (!LAUNCHED_WITH_FILE) {
          const active = state.docs.find(d => d.id === state.activeDocId) || state.docs[0];
          if (active) await loadSavedPdf(active);
        }
      } catch (err) {
        showStorageWarning('Could not reopen your last session.');
      }
    }

    // ---- saved PDFs, loaded on demand / in the background ----
    const LAUNCHED_WITH_FILE = /[?&](nativefile|shared)=1\b/.test(location.search);
    const savedPdfLoads = {};          // doc id -> promise (each saved PDF is read at most once)
    const savedPdfFailed = new Set();  // saved PDFs whose bytes are gone from this device
    const rerenderAfterLoad = new Set();
    let missingBinariesCount = 0, missingWarnTimer = null;
    function loadSavedPdf(doc) {
      if (!doc || doc.type !== 'pdf-binary') return Promise.resolve();
      if (savedPdfLoads[doc.id]) return savedPdfLoads[doc.id];
      if (rawBytesRegistry[doc.id] && pdfJsRegistry[doc.id]) return (savedPdfLoads[doc.id] = Promise.resolve());
      savedPdfLoads[doc.id] = (async () => {
        try {
          if (!rawBytesRegistry[doc.id]) {
            const bytes = await idbGet(IDB_PDF_STORE, doc.id);
            if (!(bytes && bytes.byteLength > 0)) throw new Error('missing');
            rawBytesRegistry[doc.id] = new Uint8Array(bytes);
          }
          if (window.pdfjsLib && !pdfJsRegistry[doc.id]) {
            pdfJsRegistry[doc.id] = await pdfjsLib.getDocument({ data: rawBytesRegistry[doc.id].slice(0) }).promise;
          }
          // pages copied in from another saved PDF need that one too
          const others = [...new Set(doc.pages.map(p => p.sourcePdfDocId).filter(id => id && id !== doc.id && !pdfJsRegistry[id]))];
          for (const id of others) { const o = state.docs.find(d => d.id === id); if (o) await loadSavedPdf(o); }
          // resume interrupted background text indexing
          if (!doc.indexingComplete || doc.pages.some(p => !p.textExtracted)) enqueueBackgroundTextIndexing([doc]);
        } catch (e) {
          savedPdfFailed.add(doc.id);
          missingBinariesCount++;
          clearTimeout(missingWarnTimer);
          missingWarnTimer = setTimeout(() => showStorageWarning(`${missingBinariesCount} PDF(s) could not be reopened from this device.`), 400);
        }
      })();
      return savedPdfLoads[doc.id];
    }
    window.sdpdfLoadSavedPdf = loadSavedPdf;
    // Resolves once every saved PDF has been read back (tools that look across documents, and
    // switching off on-device saving, wait for this).
    let allSavedPdfsLoaded = null;
    function loadAllSavedPdfs() {
      if (allSavedPdfsLoaded) return allSavedPdfsLoaded;
      allSavedPdfsLoaded = (async () => {
        const order = [...state.docs].sort((a, b) => (b.id === state.activeDocId) - (a.id === state.activeDocId) || state.openTabIds.includes(b.id) - state.openTabIds.includes(a.id));
        for (const d of order) {
          if (!state.docs.includes(d)) continue;
          await loadSavedPdf(d);
          await new Promise(r => setTimeout(r, 0));   // stay responsive between documents
        }
      })();
      return allSavedPdfsLoaded;
    }
    window.sdpdfAllSavedPdfsLoaded = () => loadAllSavedPdfs();

    // =========================================================================
    // HELPERS
    // =========================================================================
    function getActiveDoc() { return state.docs.find(d => d.id === state.activeDocId) || state.docs[0]; }
    function formatBytes(bytes) {
      if (!bytes || bytes < 1024) return `${bytes || 0} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }
    function escapeHtml(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function showToast(msg, tone = 'dark') {
      const container = document.getElementById('toast-container');
      const el = document.createElement('div');
      const bg = tone === 'error' ? 'bg-rose-600' : tone === 'success' ? 'bg-emerald-600' : 'bg-slate-900';
      el.className = `${bg} text-white text-xs font-semibold px-4 py-2.5 rounded-xl shadow-lg animate-fade-in flex items-center gap-2`;
      el.textContent = msg;
      // "Opening…"-style progress messages give way as soon as the result (done or failed) arrives,
      // instead of lingering on top of it
      if (/(\.\.\.|…)\s*$/.test(String(msg)) && tone === 'dark') el.dataset.progress = '1';
      else if (tone === 'success' || tone === 'error') container.querySelectorAll('[data-progress="1"]').forEach(p => p.remove());
      container.appendChild(el);
      setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.25s'; setTimeout(() => el.remove(), 260); }, 3200);
    }
    function openModal(title, htmlContent, onMount) {
      document.getElementById('modal-title').textContent = title;
      const body = document.getElementById('modal-body');
      body.innerHTML = htmlContent;
      document.getElementById('app-modal-backdrop').classList.remove('hidden');
      lucide.createIcons();
      if (typeof onMount === 'function') onMount(body);
    }
    function closeModal() { document.getElementById('app-modal-backdrop').classList.add('hidden'); }
    function stopSpeech() { if (window.speechSynthesis) window.speechSynthesis.cancel(); state.isReadingAloud = false; updateReadAloudButton(); }
    function updateReadAloudButton() {
      const btn = document.getElementById('btn-read-aloud-top');
      if (!btn) return;
      btn.classList.toggle('bg-acrobat-50', state.isReadingAloud);
      btn.classList.toggle('text-acrobat-600', state.isReadingAloud);
    }
    function toggleReadAloud() {
      if (!window.speechSynthesis) { showToast('Read Aloud is not supported in this browser.', 'error'); return; }
      if (state.isReadingAloud) { stopSpeech(); showToast('Read Aloud stopped'); if (state.activePanel === 'read') renderToolPanel(); return; }
      const doc = getActiveDoc(), page = doc.pages[state.currentPage];
      const text = (page && page.plainText) ? page.plainText : `Document ${doc.name}, page ${state.currentPage + 1}.`;
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = state.speechRate;
      utter.onend = () => { state.isReadingAloud = false; updateReadAloudButton(); if (state.activePanel === 'read') renderToolPanel(); };
      utter.onerror = () => { state.isReadingAloud = false; updateReadAloudButton(); };
      state.isReadingAloud = true; updateReadAloudButton();
      window.speechSynthesis.speak(utter);
      showToast(`Reading page ${state.currentPage + 1} aloud...`);
      if (state.activePanel === 'read') renderToolPanel();
    }

    // =========================================================================
    // PDF.JS RENDERING WITH FULL ACROFORM CONTROLS (Text, Checkbox, Radio, Select)
    // =========================================================================
    async function renderPdfJsPageIntoSlot(doc, pageObj, slotEl, scale = 1.5) {
      const docId = pageObj.sourcePdfDocId;
      const sourcePageNumber = pageObj.sourcePageNumber;
      const pdfProxy = pdfJsRegistry[docId];
      if (!pdfProxy || !slotEl || slotEl.dataset.renderedScale === String(scale)) return;

      try {
        slotEl.innerHTML = `<div class="py-24 text-center text-xs text-slate-400">Rendering page ${sourcePageNumber}...</div>`;
        const page = await pdfProxy.getPage(sourcePageNumber);
        // Never draw a page bigger than the phone can hold: large maps and plans (A0, A1) at the
        // requested scale made single pictures of 60+ MB, and a few of them crashed Chrome.
        const viewport = page.getViewport({ scale: safeRenderScale(page, scale) });
        const canvas = document.createElement('canvas');
        canvas.className = 'w-full h-auto block select-none bg-white';
        canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        slotEl.innerHTML = '';
        slotEl.appendChild(canvas);
        slotEl.dataset.renderedScale = String(scale);
        if (slotEl.isConnected) scheduleCanvasBudget();

        // Overlay real interactive AcroForm widgets: Checkbox, Radio, Dropdown <select>, and Text <input>
        try {
          const annots = await page.getAnnotations();
          const widgets = annots.filter(a => a.subtype === 'Widget' && a.fieldName);
          if (widgets.length > 0) {
            const formVals = state.formValues[doc.id] || {};
            const metaFieldMap = new Map((doc.acroFormFields || []).map(f => [f.name, f]));

            widgets.forEach(w => {
              const rect = viewport.convertToViewportRectangle(w.rect);
              const leftPct = (Math.min(rect[0], rect[2]) / viewport.width) * 100;
              const topPct = (Math.min(rect[1], rect[3]) / viewport.height) * 100;
              const widthPct = (Math.abs(rect[2] - rect[0]) / viewport.width) * 100;
              const heightPct = (Math.abs(rect[3] - rect[1]) / viewport.height) * 100;
              const metaField = metaFieldMap.get(w.fieldName);

              let ctrl;
              if (w.checkBox) {
                ctrl = document.createElement('input');
                ctrl.type = 'checkbox';
                ctrl.className = 'acroform-overlay-field cursor-pointer';
                ctrl.checked = formVals[w.fieldName] !== undefined ? !!formVals[w.fieldName] : !!w.fieldValue;
                ctrl.addEventListener('change', () => {
                  if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
                  state.formValues[doc.id][w.fieldName] = ctrl.checked;
                  schedulePersist();
                });
              } else if (w.radioButton) {
                ctrl = document.createElement('input');
                ctrl.type = 'radio';
                ctrl.name = `acro_radio_${doc.id}_${w.fieldName}`;
                const btnVal = w.buttonValue || w.exportValue || 'On';
                ctrl.value = btnVal;
                ctrl.className = 'acroform-overlay-field cursor-pointer';
                const currentVal = formVals[w.fieldName] !== undefined ? String(formVals[w.fieldName]) : String(w.fieldValue || '');
                ctrl.checked = currentVal === btnVal;
                ctrl.addEventListener('change', () => {
                  if (ctrl.checked) {
                    if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
                    state.formValues[doc.id][w.fieldName] = btnVal;
                    schedulePersist();
                  }
                });
              } else if (w.fieldType === 'Ch' || (metaField && (metaField.kind === 'dropdown' || metaField.kind === 'optionlist'))) {
                ctrl = document.createElement('select');
                ctrl.className = 'acroform-overlay-field cursor-pointer';
                const isMulti = !!(w.multiSelect || (metaField && metaField.multiSelect));
                if (isMulti) ctrl.multiple = true;
                const opts = (Array.isArray(w.options) && w.options.length > 0)
                  ? w.options.map(o => typeof o === 'object'
                      ? {
                          value: (o.exportValue !== undefined && o.exportValue !== '') ? String(o.exportValue) : String(o.displayValue || ''),
                          label: String(o.displayValue || o.exportValue || '')
                        }
                      : { value: String(o), label: String(o) })
                  : (metaField && Array.isArray(metaField.options) ? metaField.options.map(o => ({ value: String(o), label: String(o) })) : []);
                const rawCurrent = formVals[w.fieldName] !== undefined ? formVals[w.fieldName] : (w.fieldValue || '');
                const selectedList = Array.isArray(rawCurrent) ? rawCurrent.map(String) : [String(rawCurrent)];
                opts.forEach(o => {
                  const opt = document.createElement('option');
                  opt.value = o.value; opt.textContent = o.label;
                  if (selectedList.includes(o.value) || selectedList.includes(o.label)) opt.selected = true;
                  ctrl.appendChild(opt);
                });
                ctrl.addEventListener('change', () => {
                  if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
                  state.formValues[doc.id][w.fieldName] = isMulti
                    ? Array.from(ctrl.selectedOptions).map(o => o.value)
                    : ctrl.value;
                  schedulePersist();
                });
              } else {
                ctrl = document.createElement('input');
                ctrl.type = 'text';
                ctrl.className = 'acroform-overlay-field';
                ctrl.placeholder = w.fieldName;
                ctrl.value = formVals[w.fieldName] !== undefined ? String(formVals[w.fieldName]) : (w.fieldValue ? String(w.fieldValue) : '');
                ctrl.addEventListener('input', () => {
                  if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
                  state.formValues[doc.id][w.fieldName] = ctrl.value;
                  schedulePersist();
                });
              }
              ctrl.style.left = `${leftPct}%`; ctrl.style.top = `${topPct}%`;
              ctrl.style.width = `${Math.max(widthPct, 2)}%`; ctrl.style.height = `${Math.max(heightPct, 2)}%`;
              slotEl.appendChild(ctrl);
            });
          }
        } catch (e) {}
        // Let pdf.js drop this page's decoded pictures and fonts now that it is drawn. A scanned
        // page keeps a full-size copy of its picture otherwise, for every page ever shown.
        try { page.cleanup(); } catch (e) {}
      } catch (err) {
        slotEl.dataset.renderedScale = '';
        slotEl.innerHTML = `
          <div class="p-8 text-center space-y-3 bg-rose-50/70 border border-rose-200 m-4 rounded-xl">
            <div class="text-sm font-bold text-rose-700">Failed to render page ${sourcePageNumber}</div>
            <div class="text-xs text-rose-600">${escapeHtml(err.message || 'PDF canvas rendering error')}</div>
            <button class="btn-retry-render px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold">Retry Render</button>
          </div>
        `;
        const retryBtn = slotEl.querySelector('.btn-retry-render');
        if (retryBtn) retryBtn.addEventListener('click', () => renderPdfJsPageIntoSlot(doc, pageObj, slotEl, scale));
      }
    }

    // =========================================================================
    // MEMORY LIMITS FOR DRAWN PAGES
    // Every drawn page is a picture held in memory (an A4 page sharp enough for a large phone
    // screen is about 20 MB). Pages used to stay drawn after scrolling past them, so reading
    // through a long or scanned PDF kept adding pictures until Chrome ran out of memory and closed
    // SD-PDF (seen on a Galaxy Z Fold, whose big sharp screen makes each picture larger).
    // Now each page is capped in size, and pages far from the screen are let go once the total
    // passes a budget; they are drawn again when scrolled back to.
    // =========================================================================
    const IS_TOUCH_DEVICE = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
    const DEVICE_MEMORY_GB = navigator.deviceMemory || (IS_TOUCH_DEVICE ? 4 : 8);
    const MAX_PAGE_PIXELS = IS_TOUCH_DEVICE ? 5e6 : 12e6;     // one page: ~20 MB on phones, ~48 MB on computers
    const MAX_PAGE_SIDE = 4096;                               // largest canvas side every phone browser draws
    const DRAWN_PAGES_BUDGET = (IS_TOUCH_DEVICE ? 30e6 : 90e6) * (DEVICE_MEMORY_GB < 4 ? 0.6 : 1);   // all drawn pages together

    function safeRenderScale(page, scale) {
      const vp1 = page.getViewport({ scale: 1 });
      let s = scale;
      const area = vp1.width * vp1.height * s * s;
      if (area > MAX_PAGE_PIXELS) s *= Math.sqrt(MAX_PAGE_PIXELS / area);
      const side = Math.max(vp1.width, vp1.height) * s;
      if (side > MAX_PAGE_SIDE) s *= MAX_PAGE_SIDE / side;
      return Math.max(0.25, s);
    }

    let canvasBudgetTimer = null;
    function scheduleCanvasBudget() {
      clearTimeout(canvasBudgetTimer);
      canvasBudgetTimer = setTimeout(enforceCanvasBudget, 120);
    }
    // Lets go of the drawn pages farthest from what is on screen until the rest fit the budget.
    function enforceCanvasBudget() {
      const v = document.getElementById('pdf-viewport'), c = document.getElementById('pdf-pages-container');
      if (!v || !c) return;
      const vr = v.getBoundingClientRect();
      const mid = vr.top + vr.height / 2;
      const drawn = [];
      let total = 0;
      c.querySelectorAll('[data-page-index]').forEach(slot => {
        const cv = slot.querySelector('canvas');
        if (!cv || !slot.dataset.renderedScale) return;
        const px = cv.width * cv.height;
        total += px;
        const r = slot.getBoundingClientRect();
        const near = r.bottom > vr.top - vr.height && r.top < vr.bottom + vr.height;   // on screen or one screen away
        drawn.push({ slot, cv, px, near, dist: Math.abs((r.top + r.bottom) / 2 - mid) });
      });
      if (total <= DRAWN_PAGES_BUDGET) return;
      drawn.sort((a, b) => b.dist - a.dist);
      for (const d of drawn) {
        if (total <= DRAWN_PAGES_BUDGET) break;
        if (d.near) continue;
        releaseDrawnPage(d.slot, d.cv);
        total -= d.px;
      }
    }
    function releaseDrawnPage(slot, cv) {
      const h = slot.offsetHeight;
      if (h > 0) slot.style.minHeight = h + 'px';          // keep the page's height, so nothing jumps
      cv.width = 0; cv.height = 0;                        // frees the picture's memory at once
      slot.replaceChildren();
      slot.dataset.renderedScale = '';
      if (lazyObserver) lazyObserver.observe(slot);       // drawn again when scrolled back to
    }
    window.sdpdfCanvasBudget = { enforce: enforceCanvasBudget, schedule: scheduleCanvasBudget, safeRenderScale, MAX_PAGE_PIXELS, DRAWN_PAGES_BUDGET };

    function setupLazyObserver(doc) {
      if (lazyObserver) lazyObserver.disconnect();
      if (!('IntersectionObserver' in window)) return;
      lazyObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            const slot = entry.target;
            const pIdx = parseInt(slot.dataset.pageIndex, 10);
            const pageObj = doc.pages[pIdx];
            if (pageObj) { lazyObserver.unobserve(slot); renderPdfJsPageIntoSlot(doc, pageObj, slot, 1.5).then(() => { slot.style.minHeight = ''; }); }
          }
        });
      }, { root: document.getElementById('pdf-viewport'), rootMargin: '400px 0px' });
    }

    // =========================================================================
    // RESUMABLE CHUNKED BACKGROUND TEXT INDEXER + ON-DEMAND COMPLETION FOR EXPORTS
    // =========================================================================
    const reindexQueue = [];
    let isReindexRunning = false;

    function enqueueBackgroundTextIndexing(docsList) {
      for (const d of docsList) {
        if (d && !reindexQueue.some(q => q.id === d.id)) reindexQueue.push(d);
      }
      if (!isReindexRunning) drainReindexQueue();
    }

    function startBackgroundTextIndexing(doc) {
      enqueueBackgroundTextIndexing([doc]);
    }

    function drainReindexQueue() {
      if (reindexQueue.length === 0) {
        isReindexRunning = false;
        const bar = document.getElementById('indexing-bar');
        bar.classList.add('hidden'); bar.classList.remove('flex');
        return;
      }
      isReindexRunning = true;
      const doc = reindexQueue.shift();
      const pdfProxy = pdfJsRegistry[doc.id];
      if (!pdfProxy) { drainReindexQueue(); return; }

      const controller = { cancelled: false };
      activeIndexingController = controller;
      const bar = document.getElementById('indexing-bar');
      const barText = document.getElementById('indexing-bar-text');
      const barFill = document.getElementById('indexing-bar-fill');
      bar.classList.remove('hidden'); bar.classList.add('flex');

      const total = doc.pages.length;
      let idx = 0;
      let failedCount = 0;

      async function processChunk() {
        if (controller.cancelled) {
          reindexQueue.length = 0;
          isReindexRunning = false;
          bar.classList.add('hidden'); bar.classList.remove('flex');
          return;
        }
        const chunkEnd = Math.min(total, idx + 3);
        for (; idx < chunkEnd; idx++) {
          if (controller.cancelled) break;
          const p = doc.pages[idx];
          if (!p.textExtracted && p.sourcePageNumber) {
            try {
              const pdfPage = await pdfProxy.getPage(p.sourcePageNumber);
              const tc = await pdfPage.getTextContent();
              p.plainText = tc.items.map(it => it.str).join(' ');
              p.textExtracted = true;
              try { pdfPage.cleanup(); } catch (e) {}
            } catch (e) {
              failedCount++;
            }
          }
        }
        const pct = Math.round((idx / total) * 100);
        const qSuffix = reindexQueue.length > 0 ? ` (+${reindexQueue.length} queued)` : '';
        barText.textContent = `Indexing ${doc.name} (${idx}/${total}p)${qSuffix}...`;
        barFill.style.width = `${pct}%`;

        if (idx < total && !controller.cancelled) {
          setTimeout(processChunk, 16);
        } else if (!controller.cancelled) {
          doc.indexingComplete = doc.pages.every(p => p.textExtracted);
          if (failedCount > 0) {
            showToast(`Text extraction failed on ${failedCount} page(s) of ${doc.name} — will retry on export`, 'error');
          }
          schedulePersist();
          if (state.searchQuery.trim() && state.activeDocId === doc.id) renderPages();
          drainReindexQueue();
        }
      }
      setTimeout(processChunk, 30);
    }

    async function ensureAllTextExtracted(doc) {
      const pdfProxy = pdfJsRegistry[doc.id];
      if (!pdfProxy || doc.indexingComplete) return;
      let failedCount = 0;
      for (const p of doc.pages) {
        if (!p.textExtracted && p.sourcePageNumber) {
          try {
            const pdfPage = await pdfProxy.getPage(p.sourcePageNumber);
            const tc = await pdfPage.getTextContent();
            p.plainText = tc.items.map(it => it.str).join(' ');
            p.textExtracted = true;
          } catch (e) {
            failedCount++;
          }
        }
      }
      doc.indexingComplete = doc.pages.every(p => p.textExtracted);
      if (failedCount > 0) {
        showToast(`Warning: ${failedCount} page(s) failed text extraction and may be missing from text export`, 'error');
      }
      schedulePersist();
    }

    // =========================================================================
    // RENDERING
    // =========================================================================
    function renderAll() {
      document.body.classList.remove('theme-sepia', 'theme-dark');
      if (state.theme === 'sepia') document.body.classList.add('theme-sepia');
      if (state.theme === 'dark') document.body.classList.add('theme-dark');

      // Update Ephemeral Mode indicators
      const ephBadge = document.getElementById('btn-ephemeral-badge');
      const ephLabel = document.getElementById('ephemeral-badge-label');
      const homeEphBtn = document.getElementById('btn-home-ephemeral');
      if (ephBadge && ephLabel) {
        ephLabel.textContent = state.ephemeralMode ? 'RAM-Only' : 'Local Save';
        ephBadge.className = state.ephemeralMode
          ? 'hidden sm:flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold bg-indigo-600 text-white transition'
          : 'hidden sm:flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold border border-slate-200 text-slate-600 hover:bg-slate-100 transition';
      }
      if (homeEphBtn) {
        homeEphBtn.textContent = state.ephemeralMode ? "Private mode: ON" : "Private mode: OFF";
        homeEphBtn.className = state.ephemeralMode
          ? 'px-3 py-1.5 rounded-full text-xs font-bold bg-indigo-600 text-white'
          : 'px-3 py-1.5 rounded-full text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50';
      }

      renderTabs();
      renderViewVisibility();
      if (state.view === 'home') renderHome();
      else { renderReaderHeader(); renderPages(); renderLeftDrawer(); renderToolPanel(); renderQuickTools(); }
      renderBottomNav();
      lucide.createIcons();
    }

    function renderViewVisibility() {
      const homeEl = document.getElementById('view-home'), readerEl = document.getElementById('view-reader'), subbar = document.getElementById('reader-subbar');
      if (state.view === 'home') { homeEl.classList.remove('hidden'); readerEl.classList.add('hidden'); subbar.classList.add('hidden'); }
      else { homeEl.classList.add('hidden'); readerEl.classList.remove('hidden'); subbar.classList.remove('hidden'); }
    }

    function renderTabs() {
      const bar = document.getElementById('doc-tabs-bar');
      bar.innerHTML = '';
      state.openTabIds.forEach(id => {
        const doc = state.docs.find(d => d.id === id);
        if (!doc) return;
        const isActive = state.view === 'reader' && state.activeDocId === id;
        const tab = document.createElement('div');
        tab.className = `flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer shrink-0 max-w-[165px] transition ${
          isActive ? 'bg-acrobat-50 text-acrobat-700 border border-acrobat-100 font-semibold' : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/70'
        }`;
        tab.innerHTML = `
          ${doc.locked ? '<i data-lucide="eye-off" class="w-3 h-3 shrink-0 text-indigo-600"></i>' : '<i data-lucide="file-text" class="w-3 h-3 shrink-0"></i>'}
          <span class="truncate">${escapeHtml(doc.name)}</span>
          <button data-close-tab="${id}" title="Close" class="ml-0.5 p-0.5 rounded hover:bg-black/10"><i data-lucide="x" class="w-3 h-3"></i></button>
        `;
        tab.addEventListener('click', (e) => { if (e.target.closest('[data-close-tab]')) { e.stopPropagation(); closeTab(id); return; } openDocument(id); });
        if (isActive) tab.dataset.active = '1';
        bar.appendChild(tab);
      });
      // keep the open document's tab in view when there are more tabs than fit
      requestAnimationFrame(() => {
        const t = bar.querySelector('[data-active]'); if (!t) return;
        const br = bar.getBoundingClientRect(), tr = t.getBoundingClientRect();
        if (tr.left < br.left || tr.right > br.right) bar.scrollLeft += (tr.left - br.left) - Math.max(0, (br.width - tr.width) / 2);
      });
    }

    function closeTab(id) {
      state.openTabIds = state.openTabIds.filter(t => t !== id);
      if (state.activeDocId === id && state.openTabIds.length > 0) { state.activeDocId = state.openTabIds[0]; state.currentPage = 0; }
      if (state.openTabIds.length === 0) { state.view = 'home'; state.activePanel = null; }   // last PDF closed: back to Home
      schedulePersist(); renderAll();
    }

    function openDocument(id) {
      stopSpeech();
      if (!state.openTabIds.includes(id)) state.openTabIds.push(id);
      state.activeDocId = id; state.currentPage = 0; state.view = 'reader';
      schedulePersist(); renderAll();
    }

    function renderHome() {
      document.querySelectorAll('.home-filter-btn').forEach(btn => {
        const active = btn.dataset.homeFilter === state.homeFilter;
        btn.className = `home-filter-btn px-3 py-1.5 rounded-full text-xs transition ${active ? 'font-bold bg-slate-900 text-white' : 'font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'}`;
      });
      const list = document.getElementById('home-doc-list');
      const q = state.homeSearch.trim().toLowerCase();
      const filtered = state.docs.filter(d => {
        if (state.homeFilter === 'starred' && !d.starred) return false;
        if (state.homeFilter === 'secured' && !d.locked) return false;
        if (q && !d.name.toLowerCase().includes(q)) return false;
        return true;
      });
      if (filtered.length === 0) { list.innerHTML = `<div class="col-span-full bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No documents match your filter.</div>`; return; }
      list.innerHTML = '';
      filtered.forEach(doc => {
        const card = document.createElement('div');
        card.className = 'bg-white rounded-2xl border border-slate-200 hover:border-acrobat-500/60 hover:shadow-md transition p-4 flex flex-col justify-between gap-3 cursor-pointer';
        card.innerHTML = `
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-11 h-12 rounded-xl bg-acrobat-50 border border-acrobat-100 text-acrobat-600 flex flex-col items-center justify-center shrink-0 font-extrabold text-[11px]">PDF<span class="text-[9px] font-medium text-acrobat-500">${doc.pages.length}p</span></div>
              <div class="min-w-0"><div class="font-bold text-sm text-slate-900 truncate flex items-center gap-1">${doc.locked ? '<i data-lucide="eye-off" class="w-3.5 h-3.5 text-indigo-600 shrink-0"></i>' : ''}<span class="truncate">${escapeHtml(doc.name)}</span></div><div class="text-xs text-slate-500 mt-0.5">${doc.modified} • ${doc.sizeLabel}</div></div>
            </div>
            <button data-star="${doc.id}" class="p-1.5 rounded-full hover:bg-slate-100 ${doc.starred ? 'text-amber-500' : 'text-slate-300'}"><i data-lucide="star" class="w-4 h-4 ${doc.starred ? 'fill-amber-400' : ''}"></i></button>
          </div>
          <div class="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
            <span class="text-slate-500">${doc.comments.length} note${doc.comments.length === 1 ? '' : 's'}${doc.acroFormFields?.length ? ` • ${doc.acroFormFields.length} fields` : ''}</span>
            <span class="font-semibold text-acrobat-600 flex items-center gap-1">Open <i data-lucide="arrow-right" class="w-3.5 h-3.5"></i></span>
          </div>
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('[data-star]')) { e.stopPropagation(); doc.starred = !doc.starred; schedulePersist(); renderHome(); lucide.createIcons(); return; }
          openDocument(doc.id);
        });
        list.appendChild(card);
      });
    }

    function renderReaderHeader() {
      const doc = getActiveDoc();
      if (state.currentPage >= doc.pages.length) state.currentPage = Math.max(0, doc.pages.length - 1);
      document.getElementById('page-indicator').textContent = `${state.currentPage + 1} / ${doc.pages.length}`;
      document.getElementById('zoom-indicator').textContent = `${Math.round(state.zoom * 100)}%`;

      document.querySelectorAll('.mode-pill').forEach(btn => {
        const active = btn.dataset.panel === state.activePanel;
        btn.classList.toggle('bg-slate-900', active); btn.classList.toggle('text-white', active);
        btn.classList.toggle('text-slate-700', !active); btn.classList.toggle('hover:bg-slate-200/80', !active);
      });

      const badge = document.getElementById('comment-badge-left');
      if (doc.comments.length > 0) { badge.textContent = doc.comments.length; badge.classList.remove('hidden'); }
      else badge.classList.add('hidden');

      const banner = document.getElementById('active-tool-banner');
      const bannerText = document.getElementById('active-tool-banner-text');
      const bannerActions = document.getElementById('active-tool-banner-actions');
      if (state.cursorTool !== 'select') {
        banner.classList.remove('hidden'); banner.classList.add('flex');
        const labels = {
          comment: 'Comment Mode: Tap on a page to place a native PDF comment annotation',
          highlight: 'Highlight Mode: Drag across a page to highlight content',
          draw: 'Draw Mode: Sketch directly onto any page with touch or mouse',
          text: 'Add Text Mode: Tap anywhere on a page to place a text box',
          sign: 'Fill & Sign Mode: Tap on a page to stamp your active signature',
          redact: 'Redact Mode: Drag over sensitive areas, then click Apply to burn into PDF'
        };
        bannerText.textContent = labels[state.cursorTool] || 'Tool active';
        banner.className = `flex items-center justify-between px-3 py-1.5 text-white text-xs font-medium gap-2 ${
          state.cursorTool === 'redact' ? 'bg-rose-600' : state.cursorTool === 'highlight' ? 'bg-amber-600' : 'bg-blue-600'
        }`;
        const extraBtn = state.cursorTool === 'redact' ? `<button id="btn-banner-apply-redact" class="px-2.5 py-0.5 rounded bg-white text-rose-700 font-bold hover:bg-rose-50">Apply &amp; Burn Redactions</button>` : '';
        bannerActions.innerHTML = `${extraBtn}<button id="btn-banner-done" class="px-2.5 py-0.5 rounded bg-black/25 hover:bg-black/35 text-white font-semibold">Done</button>`;
        const doneBtn = document.getElementById('btn-banner-done');
        if (doneBtn) doneBtn.addEventListener('click', () => { state.cursorTool = 'select'; renderReaderHeader(); renderQuickTools(); renderPages(); });
        const applyBtn = document.getElementById('btn-banner-apply-redact');
        if (applyBtn) applyBtn.addEventListener('click', applyAndBurnRedactions);
      } else { banner.classList.add('hidden'); banner.classList.remove('flex'); }
    }

    function renderQuickTools() {
      document.querySelectorAll('.quick-tool-btn').forEach(btn => {
        const isActive = btn.dataset.cursor === state.cursorTool;
        btn.className = isActive ? 'quick-tool-btn p-2 rounded-xl bg-blue-600 text-white shadow-sm transition' : 'quick-tool-btn p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition';
      });
    }

    function renderBottomNav() {
      document.querySelectorAll('.bottom-nav-btn').forEach(btn => {
        const nav = btn.dataset.nav;
        const active = (nav === 'home' && state.view === 'home') || (nav === 'reader' && state.view === 'reader' && !state.activePanel) || (nav === 'tools' && state.view === 'reader' && state.activePanel && state.activePanel !== 'organize') || (nav === 'pages' && state.view === 'reader' && state.activePanel === 'organize');
        btn.className = `bottom-nav-btn flex flex-col items-center justify-center gap-0.5 px-3 py-1 rounded-xl transition ${active ? 'text-acrobat-600 font-bold' : 'text-slate-500'}`;
      });
    }

    function renderPages() {
      const doc = getActiveDoc();
      const lockedOverlay = document.getElementById('doc-locked-overlay');
      const container = document.getElementById('pdf-pages-container');

      if (doc.locked && !state.unlockedDocIds.has(doc.id)) {
        lockedOverlay.classList.remove('hidden'); container.classList.add('hidden');
        const waitSec = checkPinRateLimit(doc.id);
        const lockMsg = document.getElementById('unlock-lockout-msg');
        if (waitSec > 0) { lockMsg.textContent = `Too many attempts. Try again in ${waitSec}s.`; lockMsg.classList.remove('hidden'); }
        else lockMsg.classList.add('hidden');
        return;
      } else { lockedOverlay.classList.add('hidden'); container.classList.remove('hidden'); }

      setupLazyObserver(doc);
      container.innerHTML = '';
      let totalSearchMatches = 0;
      const matchedPages = [];
      const q = state.searchQuery.trim();
      const qRegex = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;

      // The page on screen is drawn first; its neighbours start once it is done (drawn together,
      // they shared the PDF engine and the first page took about twice as long to appear).
      const firstDraws = [], laterDraws = [];
      doc.pages.forEach((page, pIdx) => {
        const wrapper = document.createElement('div');
        wrapper.id = `pdf-page-wrap-${pIdx}`;
        wrapper.className = 'w-full flex flex-col items-center';

        let pageMatchesCount = 0, matchSnippet = '';
        if (qRegex && page.plainText) {
          const allMatches = page.plainText.match(qRegex);
          if (allMatches && allMatches.length > 0) {
            pageMatchesCount = allMatches.length;
            const firstIdx = page.plainText.toLowerCase().indexOf(q.toLowerCase());
            const start = Math.max(0, firstIdx - 40), end = Math.min(page.plainText.length, firstIdx + q.length + 60);
            matchSnippet = (start > 0 ? '…' : '') + page.plainText.slice(start, end) + (end < page.plainText.length ? '…' : '');
          }
        }

        if (q && page.sourcePdfDocId && pageMatchesCount > 0) {
          totalSearchMatches += pageMatchesCount; matchedPages.push(pIdx);
          const matchBar = document.createElement('div');
          matchBar.className = 'w-full mb-1.5 px-3 py-1.5 rounded-lg bg-amber-100 border border-amber-300 text-xs text-amber-950 flex items-center justify-between gap-2';
          matchBar.style.maxWidth = `${Math.round(740 * state.zoom)}px`;
          const highlightedSnippet = escapeHtml(matchSnippet).replace(qRegex, m => `<mark class="search-match font-bold">${m}</mark>`);
          matchBar.innerHTML = `<span class="truncate">${highlightedSnippet}</span><span class="shrink-0 font-bold bg-amber-300/70 px-1.5 py-0.5 rounded">${pageMatchesCount} match${pageMatchesCount === 1 ? '' : 'es'}</span>`;
          wrapper.appendChild(matchBar);
        }

        const card = document.createElement('div');
        card.className = 'pdf-page-card bg-white relative rounded-sm pdf-page-shadow overflow-hidden transition-transform w-full';
        card.style.maxWidth = `${Math.round(740 * state.zoom)}px`;
        card.style.minHeight = `${Math.round(480 * state.zoom)}px`;
        if (page.rotation) card.style.transform = `rotate(${page.rotation}deg)`;

        const contentLayer = document.createElement('div');
        contentLayer.className = 'relative z-10';
        if (page.sourcePdfDocId && page.sourcePageNumber) {
          const slot = document.createElement('div');
          slot.className = 'relative w-full min-h-[420px] bg-white';
          slot.dataset.pageIndex = String(pIdx);
          contentLayer.appendChild(slot);
          if (!pdfJsRegistry[page.sourcePdfDocId] && !savedPdfFailed.has(page.sourcePdfDocId) && state.docs.some(d => d.id === page.sourcePdfDocId && d.type === 'pdf-binary')) {
            // saved PDF not read back yet: read it now, then draw the pages
            slot.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Loading…</div>`;
            const srcId = page.sourcePdfDocId;
            if (!rerenderAfterLoad.has(srcId)) {
              rerenderAfterLoad.add(srcId);
              loadSavedPdf(state.docs.find(d => d.id === srcId)).then(() => {
                rerenderAfterLoad.delete(srcId);
                if (getActiveDoc() === doc && (pdfJsRegistry[srcId] || savedPdfFailed.has(srcId))) renderPages();
              });
            }
          } else if (!pdfJsRegistry[page.sourcePdfDocId]) {
            slot.innerHTML = `<div class="p-8 text-center text-xs text-rose-600 bg-rose-50 m-4 rounded-xl">Binary PDF data is not loaded in memory. Re-open the original file to view.</div>`;
          } else if (pIdx === state.currentPage) {
            firstDraws.push(renderPdfJsPageIntoSlot(doc, page, slot, 1.5));
          } else if (pIdx < 3 || Math.abs(pIdx - state.currentPage) <= 1) {
            laterDraws.push(() => { if (slot.isConnected) renderPdfJsPageIntoSlot(doc, page, slot, 1.5); });
          } else if (lazyObserver) {
            lazyObserver.observe(slot);
          }
        } else if (page.imageDataUrl) {
          contentLayer.innerHTML = `<div class="p-6"><img src="${page.imageDataUrl}" alt="Scanned Page ${pIdx + 1}" class="w-full h-auto rounded shadow-xs" /></div>`;
        } else {
          let html = page.html || `<div class="p-10 text-slate-400 text-sm text-center">Blank Page ${pIdx + 1}</div>`;
          if (qRegex) {
            let htmlMatches = 0;
            html = html.replace(/(>[^<]+<)/g, (seg) => seg.replace(qRegex, (m) => { htmlMatches++; return `<mark class="search-match">${m}</mark>`; }));
            if (htmlMatches > 0) { totalSearchMatches += htmlMatches; matchedPages.push(pIdx); }
          }
          contentLayer.innerHTML = html;
        }
        card.appendChild(contentLayer);

        const savedFields = state.formValues[doc.id] || {};
        contentLayer.querySelectorAll('.form-field-input').forEach(inp => {
          const key = inp.dataset.field;
          if (key && savedFields[key] !== undefined) inp.value = savedFields[key];
          inp.addEventListener('input', () => {
            if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
            state.formValues[doc.id][key] = inp.value;
            schedulePersist();
          });
        });

        const annotLayer = document.createElement('div');
        const isDragTool = ['highlight', 'redact', 'draw'].includes(state.cursorTool);
        const isPlaceTool = ['comment', 'text', 'sign'].includes(state.cursorTool);
        annotLayer.className = `annotation-layer ${isDragTool ? 'active-draw' : ''} ${isPlaceTool ? 'active-place' : ''}`;

        const strokes = (page.annotations || []).filter(a => a.type === 'stroke');
        if (strokes.length > 0) {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
          svg.classList.add('absolute', 'inset-0', 'w-full', 'h-full', 'pointer-events-none');
          strokes.forEach(st => {
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
            path.setAttribute('fill', 'none'); path.setAttribute('stroke', st.color || '#E1251B');
            path.setAttribute('stroke-width', '0.55'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
            path.setAttribute('points', st.points.map(pt => `${pt.x},${pt.y}`).join(' '));
            svg.appendChild(path);
          });
          annotLayer.appendChild(svg);
        }

        (page.annotations || []).forEach(an => {
          if (an.type === 'highlight') {
            const box = document.createElement('div');
            box.className = 'absolute rounded-xs pointer-events-none';
            box.style.left = `${an.x}%`; box.style.top = `${an.y}%`; box.style.width = `${an.w}%`; box.style.height = `${an.h}%`;
            box.style.background = an.color || 'rgba(253, 224, 71, 0.45)';
            annotLayer.appendChild(box);
          } else if (an.type === 'redact') {
            const box = document.createElement('div');
            box.className = `absolute ${an.applied ? 'redact-applied' : 'redact-preview'} flex items-center justify-center`;
            box.style.left = `${an.x}%`; box.style.top = `${an.y}%`; box.style.width = `${an.w}%`; box.style.height = `${an.h}%`;
            if (!an.applied) box.innerHTML = `<span class="text-[9px] font-bold uppercase text-rose-700 bg-white/80 px-1 rounded">Redact</span>`;
            annotLayer.appendChild(box);
          } else if (an.type === 'text') {
            const note = document.createElement('div');
            note.className = 'placed-item bg-blue-50/95 border border-blue-400 text-slate-900 text-xs font-medium px-2 py-1 rounded shadow-sm';
            note.style.left = `${an.x}%`; note.style.top = `${an.y}%`; note.textContent = an.text;
            note.addEventListener('click', (e) => { e.stopPropagation(); page.annotations = page.annotations.filter(x => x.id !== an.id); schedulePersist(); renderPages(); showToast('Text note removed'); });
            annotLayer.appendChild(note);
          } else if (an.type === 'sign') {
            const sig = document.createElement('div');
            sig.className = 'placed-item px-2 py-0.5 rounded hover:ring-2 ring-purple-400';
            sig.style.left = `${an.x}%`; sig.style.top = `${an.y}%`;
            sig.innerHTML = an.imgUrl ? `<img src="${an.imgUrl}" alt="Signature" class="h-11 w-auto pointer-events-none" />` : `<span class="font-script text-3xl text-indigo-900 leading-none">${escapeHtml(an.label || 'Signature')}</span>`;
            sig.addEventListener('click', (e) => { e.stopPropagation(); page.annotations = page.annotations.filter(x => x.id !== an.id); schedulePersist(); renderPages(); showToast('Signature removed'); });
            annotLayer.appendChild(sig);
          }
        });

        doc.comments.filter(c => c.pageIndex === pIdx).forEach((cm, idx) => {
          const pin = document.createElement('button');
          pin.className = 'sticky-pin'; pin.style.left = `${cm.x}%`; pin.style.top = `${cm.y}%`; pin.title = cm.text;
          pin.innerHTML = `<span class="text-[11px] font-bold">${idx + 1}</span>`;
          pin.addEventListener('click', (e) => { e.stopPropagation(); state.leftDrawer = 'comments'; renderLeftDrawer(); showToast(`Comment: "${cm.text}"`); });
          annotLayer.appendChild(pin);
        });

        attachPointerAnnotationHandlers(annotLayer, doc, page, pIdx);
        card.appendChild(annotLayer);

        const footer = document.createElement('div');
        footer.className = 'mt-1.5 text-[11px] font-semibold text-slate-500 flex items-center gap-2';
        footer.innerHTML = `<span>Page ${pIdx + 1} of ${doc.pages.length}</span>`;
        wrapper.appendChild(card); wrapper.appendChild(footer);
        container.appendChild(wrapper);
      });
      if (laterDraws.length) Promise.allSettled(firstDraws).then(() => laterDraws.forEach(f => f()));

      state.searchMatchedPages = matchedPages;
      document.getElementById('search-count').textContent = q ? `${totalSearchMatches} match${totalSearchMatches === 1 ? '' : 'es'}` : '0 matches';
    }

    function attachPointerAnnotationHandlers(layer, doc, page, pIdx) {
      let dragging = false, startX = 0, startY = 0, previewBox = null, activeStroke = null;
      function getPctCoords(e) {
        const rect = layer.getBoundingClientRect();
        return { x: Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)), y: Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100)) };
      }

      layer.addEventListener('pointerdown', (e) => {
        if (state.cursorTool === 'select') return;
        const pt = getPctCoords(e);
        if (state.cursorTool === 'comment') {
          openModal('Add Native PDF Comment', `
            <div class="space-y-3">
              <textarea id="new-comment-text" rows="3" placeholder="Write a comment (saved as a native PDF /Text annotation)..." class="w-full p-3 text-sm border border-slate-300 rounded-xl outline-none focus:border-amber-500"></textarea>
              <button id="btn-save-comment" class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm">Post Comment</button>
            </div>
          `, () => {
            const ta = document.getElementById('new-comment-text'); ta.focus();
            document.getElementById('btn-save-comment').addEventListener('click', () => {
              const txt = ta.value.trim(); if (!txt) return;
              doc.comments.push({ id: uid('cm'), pageIndex: pIdx, x: pt.x, y: pt.y, author: 'You', text: txt, time: new Date().toLocaleString(), resolved: false });
              schedulePersist(); closeModal(); renderReaderHeader(); renderPages();
              if (state.leftDrawer === 'comments') renderLeftDrawer();
              showToast('Comment added', 'success');
            });
          });
          return;
        }
        if (state.cursorTool === 'text') {
          openModal('Insert Text on PDF', `
            <div class="space-y-3">
              <input id="new-text-note" type="text" placeholder="Type text to insert..." class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:border-blue-500" />
              <button id="btn-save-text-note" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm">Place Text</button>
            </div>
          `, () => {
            const inp = document.getElementById('new-text-note'); inp.focus();
            document.getElementById('btn-save-text-note').addEventListener('click', () => {
              const txt = inp.value.trim(); if (!txt) return;
              page.annotations.push({ id: uid('txt'), type: 'text', x: pt.x, y: pt.y, text: txt });
              schedulePersist(); closeModal(); renderPages(); showToast('Text placed on page', 'success');
            });
          });
          return;
        }
        if (state.cursorTool === 'sign') {
          const sig = state.savedSignatures.find(s => s.id === state.selectedSignatureId) || state.savedSignatures[0];
          if (!sig) { openSignaturePadModal(); return; }
          page.annotations.push({ id: uid('sigp'), type: 'sign', x: Math.max(2, pt.x - 10), y: Math.max(2, pt.y - 3), label: sig.label, imgUrl: sig.imgUrl || null });
          schedulePersist(); renderPages(); showToast('Signature stamped on page', 'success');
          return;
        }
        if (['highlight', 'redact', 'draw'].includes(state.cursorTool)) {
          e.preventDefault(); try { layer.setPointerCapture(e.pointerId); } catch (err) {}
          dragging = true; startX = pt.x; startY = pt.y;
          if (state.cursorTool === 'draw') {
            activeStroke = { id: uid('stk'), type: 'stroke', color: state.drawColor, points: [pt] };
            page.annotations.push(activeStroke);
          } else {
            previewBox = document.createElement('div');
            previewBox.className = state.cursorTool === 'redact' ? 'absolute redact-preview' : 'absolute rounded-xs';
            if (state.cursorTool === 'highlight') previewBox.style.background = state.highlightColor;
            previewBox.style.left = `${startX}%`; previewBox.style.top = `${startY}%`; previewBox.style.width = '1%'; previewBox.style.height = '1%';
            layer.appendChild(previewBox);
          }
        }
      });

      layer.addEventListener('pointermove', (e) => {
        if (!dragging) return; e.preventDefault();
        const pt = getPctCoords(e);
        if (state.cursorTool === 'draw' && activeStroke) {
          activeStroke.points.push(pt);
          let svg = layer.querySelector('svg.live-stroke');
          if (!svg) {
            svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
            svg.classList.add('live-stroke', 'absolute', 'inset-0', 'w-full', 'h-full', 'pointer-events-none');
            layer.appendChild(svg);
          }
          svg.innerHTML = `<polyline fill="none" stroke="${activeStroke.color}" stroke-width="0.55" stroke-linecap="round" stroke-linejoin="round" points="${activeStroke.points.map(p => `${p.x},${p.y}`).join(' ')}" />`;
        } else if (previewBox) {
          previewBox.style.left = `${Math.min(startX, pt.x)}%`; previewBox.style.top = `${Math.min(startY, pt.y)}%`;
          previewBox.style.width = `${Math.abs(pt.x - startX)}%`; previewBox.style.height = `${Math.abs(pt.y - startY)}%`;
        }
      });

      const finishDrag = (e) => {
        if (!dragging) return; dragging = false;
        try { layer.releasePointerCapture(e.pointerId); } catch (err) {}
        if (state.cursorTool === 'draw') { activeStroke = null; schedulePersist(); renderPages(); }
        else if (previewBox) {
          const x = parseFloat(previewBox.style.left), y = parseFloat(previewBox.style.top);
          const w = parseFloat(previewBox.style.width), h = parseFloat(previewBox.style.height);
          previewBox.remove(); previewBox = null;
          if (w > 1.5 && h > 1) {
            page.annotations.push({ id: uid('box'), type: state.cursorTool, x, y, w, h, color: state.highlightColor, applied: false });
            schedulePersist(); renderPages();
            if (state.cursorTool === 'redact') { showToast('Marked for redaction — tap Apply to burn into PDF'); if (state.activePanel === 'redact') renderToolPanel(); }
          }
        }
      };
      layer.addEventListener('pointerup', finishDrag);
      layer.addEventListener('pointercancel', finishDrag);
    }

    // =========================================================================
    // DEEP PDF SANITIZATION (Catalog + Pages + Annots + AcroForm Field Actions)
    // =========================================================================
    async function inspectPdfSecurityStructures(libDoc) {
      const cat = libDoc.catalog;
      const hasXmp = !!cat.lookup(PDFLib.PDFName.of('Metadata'));
      let hasEmbeddedFiles = false;
      let hasJavaScript = !!cat.lookup(PDFLib.PDFName.of('OpenAction')) || !!cat.lookup(PDFLib.PDFName.of('AA'));
      let assocFiles = cat.lookup(PDFLib.PDFName.of('AF')) ? 1 : 0;

      const names = cat.lookup(PDFLib.PDFName.of('Names'));
      if (names && typeof names.lookup === 'function') {
        if (names.lookup(PDFLib.PDFName.of('EmbeddedFiles'))) hasEmbeddedFiles = true;
        if (names.lookup(PDFLib.PDFName.of('JavaScript'))) hasJavaScript = true;
      }

      let pageActions = 0, annotActions = 0, fieldActions = 0;
      for (const page of libDoc.getPages()) {
        if (page.node.lookup(PDFLib.PDFName.of('AA'))) pageActions++;
        if (page.node.lookup(PDFLib.PDFName.of('AF'))) assocFiles++;
        const annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
        if (annots && typeof annots.size === 'function') {
          for (let i = 0; i < annots.size(); i++) {
            const a = annots.lookup(i);
            if (a && typeof a.lookup === 'function') {
              if (a.lookup(PDFLib.PDFName.of('A')) || a.lookup(PDFLib.PDFName.of('AA')) || a.lookup(PDFLib.PDFName.of('JS'))) annotActions++;
            }
          }
        }
      }

      try {
        for (const f of libDoc.getForm().getFields()) {
          if (f.acroField && f.acroField.dict) {
            if (f.acroField.dict.lookup(PDFLib.PDFName.of('AA')) || f.acroField.dict.lookup(PDFLib.PDFName.of('A'))) fieldActions++;
            if (f.acroField.dict.lookup(PDFLib.PDFName.of('AF'))) assocFiles++;
          }
        }
      } catch (e) {}

      return { hasXmp, hasEmbeddedFiles, hasJavaScript, pageActions, annotActions, fieldActions, assocFiles };
    }

    async function sanitizeDocumentReal(doc, stripMeta, stripComm) {
      if (stripComm) doc.comments = [];
      if (stripMeta) {
        doc.metadata = { title: '', author: '', creator: '', subject: '', producer: '', keywords: '' };
        if (rawBytesRegistry[doc.id] && window.PDFLib) {
          try {
            const libDoc = await PDFLib.PDFDocument.load(rawBytesRegistry[doc.id], { ignoreEncryption: true });
            libDoc.setTitle(''); libDoc.setAuthor(''); libDoc.setSubject('');
            libDoc.setCreator(''); libDoc.setProducer(''); libDoc.setKeywords([]);

            // 1. Catalog-level active structures
            const cat = libDoc.catalog;
            cat.delete(PDFLib.PDFName.of('Metadata'));
            cat.delete(PDFLib.PDFName.of('OpenAction'));
            cat.delete(PDFLib.PDFName.of('AA'));
            cat.delete(PDFLib.PDFName.of('AF'));
            const names = cat.lookup(PDFLib.PDFName.of('Names'));
            if (names && typeof names.delete === 'function') {
              names.delete(PDFLib.PDFName.of('EmbeddedFiles'));
              names.delete(PDFLib.PDFName.of('JavaScript'));
            }

            // 2. Page-level & Annotation-level actions + associated files
            for (const page of libDoc.getPages()) {
              page.node.delete(PDFLib.PDFName.of('AA'));
              page.node.delete(PDFLib.PDFName.of('AF'));
              const annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
              if (annots && typeof annots.size === 'function') {
                for (let i = 0; i < annots.size(); i++) {
                  const a = annots.lookup(i);
                  if (a && typeof a.delete === 'function') {
                    a.delete(PDFLib.PDFName.of('A'));
                    a.delete(PDFLib.PDFName.of('AA'));
                    a.delete(PDFLib.PDFName.of('JS'));
                    a.delete(PDFLib.PDFName.of('AF'));
                  }
                }
              }
            }

            // 3. AcroForm field-level actions & associated files
            try {
              for (const f of libDoc.getForm().getFields()) {
                if (f.acroField && f.acroField.dict) {
                  f.acroField.dict.delete(PDFLib.PDFName.of('AA'));
                  f.acroField.dict.delete(PDFLib.PDFName.of('A'));
                  f.acroField.dict.delete(PDFLib.PDFName.of('AF'));
                }
              }
            } catch (e) {}

            const cleanBytes = await libDoc.save({ useObjectStreams: true });
            rawBytesRegistry[doc.id] = cleanBytes;
            // Reload PDF.js proxy immediately so the live viewer uses the sanitized bytes!
            if (window.pdfjsLib) {
              pdfJsRegistry[doc.id] = await pdfjsLib.getDocument({ data: cleanBytes.slice(0) }).promise;
            }
            doc.sizeLabel = formatBytes(cleanBytes.byteLength);
            doc.sanitizationReport = await inspectPdfSecurityStructures(libDoc);

            if (!state.ephemeralMode) {
              try { await idbPut(IDB_PDF_STORE, doc.id, cleanBytes); }
              catch (e) { showStorageWarning('Cleaned, but couldn\'t save on this device. Download the PDF to keep it.'); }
            }
          } catch (e) {
            showToast(`Sanitization failed: ${e.message || 'Error rewriting PDF'}`, 'error');
            return;
          }
        } else {
          doc.sanitizationReport = { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 };
        }
      }
      schedulePersist();
      showToast('Sanitized standard Info, XMP, EmbeddedFiles, /AF & Actions (reloaded viewer)', 'success');
    }

    // =========================================================================
    // LEFT DRAWER & TOOL PANEL
    // =========================================================================
    function renderLeftDrawer() {
      const drawer = document.getElementById('left-drawer');
      const titleEl = document.getElementById('left-drawer-title');
      const body = document.getElementById('left-drawer-body');
      const doc = getActiveDoc();

      document.querySelectorAll('.left-rail-btn').forEach(btn => {
        const active = btn.dataset.leftTab === state.leftDrawer;
        btn.className = `left-rail-btn p-2.5 rounded-xl transition relative ${active ? 'bg-acrobat-50 text-acrobat-600' : 'text-slate-600 hover:bg-slate-100'}`;
      });

      if (!state.leftDrawer) { drawer.classList.add('hidden'); drawer.classList.remove('flex'); return; }
      drawer.classList.remove('hidden'); drawer.classList.add('flex');

      if (state.leftDrawer === 'thumbnails') {
        titleEl.textContent = `Pages (${doc.pages.length})`;
        body.innerHTML = '';
        doc.pages.forEach((p, idx) => {
          const item = document.createElement('div');
          item.className = `p-2 rounded-xl border cursor-pointer transition ${state.currentPage === idx ? 'border-acrobat-500 bg-acrobat-50/50' : 'border-slate-200 hover:bg-slate-50'}`;
          item.innerHTML = `<div class="h-14 bg-white border border-slate-200 rounded-lg flex items-center justify-center relative"><span class="text-xs font-bold text-slate-500">Page ${idx + 1}</span>${p.rotation ? `<span class="absolute top-1 left-1 text-[9px] font-bold text-sky-700 bg-sky-50 px-1 rounded">${p.rotation}°</span>` : ''}</div><div class="flex items-center justify-between mt-1.5 text-[11px]"><span class="font-semibold text-slate-700">${(p.annotations || []).length} edit${(p.annotations || []).length === 1 ? '' : 's'}</span><div class="flex gap-1"><button data-thumb-rot="${idx}" title="Rotate" class="p-1 rounded hover:bg-slate-200 text-slate-600"><i data-lucide="rotate-cw" class="w-3 h-3"></i></button><button data-thumb-del="${idx}" title="Delete" class="p-1 rounded hover:bg-rose-100 text-rose-600"><i data-lucide="trash-2" class="w-3 h-3"></i></button></div></div>`;
          item.addEventListener('click', (e) => {
            if (e.target.closest('[data-thumb-rot]')) { e.stopPropagation(); rotatePage(idx); return; }
            if (e.target.closest('[data-thumb-del]')) { e.stopPropagation(); deletePage(idx); return; }
            jumpToPage(idx);
          });
          body.appendChild(item);
        });
      } else if (state.leftDrawer === 'bookmarks') {
        titleEl.textContent = 'Bookmarks';
        body.innerHTML = `<button id="btn-add-bookmark" class="w-full py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-1.5"><i data-lucide="bookmark-plus" class="w-3.5 h-3.5"></i> Bookmark Page ${state.currentPage + 1}</button><div id="bookmarks-list" class="space-y-1.5 pt-1"></div>`;
        document.getElementById('btn-add-bookmark').addEventListener('click', () => {
          doc.bookmarks.push({ pageIndex: state.currentPage, label: `Page ${state.currentPage + 1} Bookmark` });
          schedulePersist(); renderLeftDrawer(); lucide.createIcons(); showToast('Bookmark added', 'success');
        });
        const list = document.getElementById('bookmarks-list');
        if (doc.bookmarks.length === 0) list.innerHTML = `<div class="text-xs text-slate-400 text-center py-4">No bookmarks yet.</div>`;
        else doc.bookmarks.forEach(bm => {
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between p-2 rounded-lg bg-slate-50 hover:bg-slate-100 cursor-pointer text-xs';
          row.innerHTML = `<span class="font-medium text-slate-800 truncate">${escapeHtml(bm.label)}</span><span class="text-[10px] font-bold text-slate-400">p.${bm.pageIndex + 1}</span>`;
          row.addEventListener('click', () => jumpToPage(bm.pageIndex));
          list.appendChild(row);
        });
      } else if (state.leftDrawer === 'comments') {
        titleEl.textContent = `Comments (${doc.comments.length})`;
        body.innerHTML = `<button id="btn-new-comment-mode" class="w-full py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold flex items-center justify-center gap-1.5"><i data-lucide="message-square-plus" class="w-3.5 h-3.5"></i> Place Native PDF Comment</button><div id="comments-list" class="space-y-2 pt-1"></div>`;
        document.getElementById('btn-new-comment-mode').addEventListener('click', () => { state.cursorTool = 'comment'; renderReaderHeader(); renderQuickTools(); renderPages(); });
        const list = document.getElementById('comments-list');
        if (doc.comments.length === 0) list.innerHTML = `<div class="text-xs text-slate-400 text-center py-6">No comments yet.</div>`;
        else doc.comments.forEach(cm => {
          const card = document.createElement('div');
          card.className = `p-2.5 rounded-xl border text-xs space-y-1.5 ${cm.resolved ? 'bg-slate-50 border-slate-200 opacity-65' : 'bg-amber-50/60 border-amber-200'}`;
          card.innerHTML = `<div class="flex items-center justify-between"><span class="font-bold text-slate-800">${escapeHtml(cm.author)} • p.${cm.pageIndex + 1}</span><span class="text-[10px] text-slate-400">${escapeHtml(cm.time)}</span></div><p class="text-slate-700 leading-snug">${escapeHtml(cm.text)}</p><div class="flex items-center gap-2 pt-1"><button data-cm-resolve="${cm.id}" class="text-[11px] font-semibold text-emerald-700 hover:underline">${cm.resolved ? 'Reopen' : 'Resolve'}</button><button data-cm-del="${cm.id}" class="text-[11px] font-semibold text-rose-600 hover:underline">Delete</button></div>`;
          card.querySelector('[data-cm-resolve]').addEventListener('click', () => { cm.resolved = !cm.resolved; schedulePersist(); renderLeftDrawer(); lucide.createIcons(); });
          card.querySelector('[data-cm-del]').addEventListener('click', () => { doc.comments = doc.comments.filter(x => x.id !== cm.id); schedulePersist(); renderReaderHeader(); renderPages(); renderLeftDrawer(); lucide.createIcons(); });
          list.appendChild(card);
        });
      } else if (state.leftDrawer === 'sanitize') {
        titleEl.textContent = 'Remove hidden content';
        const meta = doc.metadata || {}, rep = doc.sanitizationReport || {};
        const entries = Object.entries(meta).filter(([, v]) => v && String(v).trim());
        body.innerHTML = `
          <div class="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-900 space-y-1">
            <div><strong>Inspected PDF Structures</strong></div>
            <div>• Info fields: <strong>${entries.length}</strong> | XMP: <strong>${rep.hasXmp ? 'Yes' : 'No'}</strong></div>
            <div>• EmbeddedFiles: <strong>${rep.hasEmbeddedFiles ? 'Yes' : 'No'}</strong> | AF: <strong>${rep.assocFiles || 0}</strong></div>
            <div>• Catalog JS/OpenAction: <strong>${rep.hasJavaScript ? 'Yes' : 'No'}</strong></div>
            <div>• Page/Annot/Field Actions: <strong>${rep.quick ? 'checked when cleaned' : (rep.pageActions || 0) + (rep.annotActions || 0) + (rep.fieldActions || 0)}</strong></div>
            ${rep.quick ? '<div class="text-[10px] text-sky-700">Quick check (large file, to save memory). Every page is checked and cleaned when you tap the button below.</div>' : ''}
          </div>
          <div class="space-y-1.5 text-xs pt-1">
            <label class="flex items-center gap-2 p-2 rounded-lg bg-slate-50"><input type="checkbox" id="san-meta" checked /> <span>Strip Info, XMP, Files &amp; All Actions</span></label>
            <label class="flex items-center gap-2 p-2 rounded-lg bg-slate-50"><input type="checkbox" id="san-comm" ${doc.comments.length ? 'checked' : ''} /> <span>Remove Comments (${doc.comments.length})</span></label>
          </div>
          <button id="btn-sanitize-now" class="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm transition">Sanitize Stored PDF Bytes</button>
          <p class="text-[10px] text-slate-400 leading-snug">Removes standard Info, Catalog /Metadata (XMP), /EmbeddedFiles, and Catalog/Page/Annot/Field Actions &amp; /AF entries, then reloads the viewer. Arbitrary custom/vendor streams are not recursively parsed.</p>
        `;
        document.getElementById('btn-sanitize-now').addEventListener('click', async () => {
          await sanitizeDocumentReal(doc, document.getElementById('san-meta').checked, document.getElementById('san-comm').checked);
          renderAll();
        });
      }
      lucide.createIcons();
    }

    function renderToolPanel() {
      const panel = document.getElementById('tool-panel'), titleEl = document.getElementById('tool-panel-title'), body = document.getElementById('tool-panel-body'), doc = getActiveDoc();
      if (!state.activePanel) { panel.classList.add('hidden'); panel.classList.remove('flex'); return; }
      panel.classList.remove('hidden'); panel.classList.add('flex');

      if (state.activePanel === 'all-tools') {
        titleEl.textContent = 'All PDF Tools';
        const tools = [
          { id: 'export', name: 'Export a PDF', desc: 'Native PDF, DOCX, PNG, JPG, CSV', icon: 'file-output', color: 'text-teal-600 bg-teal-50' },
          { id: 'forms', name: 'AcroForm Fields', desc: 'Text, Dropdown, Radio & Checkbox', icon: 'form-input', color: 'text-blue-600 bg-blue-50' },
          { id: 'edit', name: 'Edit a PDF', desc: 'Text, highlight, ink, native comments', icon: 'file-pen-line', color: 'text-pink-600 bg-pink-50' },
          { id: 'create', name: 'Create a PDF', desc: 'Build new PDF from text', icon: 'file-plus-2', color: 'text-acrobat-600 bg-acrobat-50' },
          { id: 'combine', name: 'Combine Files', desc: 'Join files into one PDF', icon: 'layers', color: 'text-indigo-600 bg-indigo-50' },
          { id: 'organize', name: 'Organize Pages', desc: 'Reorder, rotate, delete, split', icon: 'layout-grid', color: 'text-emerald-600 bg-emerald-50' },
          { id: 'sign', name: 'Fill & Sign', desc: 'Draw & place e-signatures', icon: 'pen-tool', color: 'text-purple-600 bg-purple-50' },
          { id: 'redact', name: 'Redact & Sanitize', desc: 'Burn redactions + deep action strip', icon: 'eraser', color: 'text-rose-600 bg-rose-50' },
          { id: 'read', name: 'Read & Listen', desc: 'Read aloud, summary, themes', icon: 'headphones', color: 'text-sky-600 bg-sky-50' },
          { id: 'compress', name: 'Compress a PDF', desc: 'Verified size reduction', icon: 'minimize-2', color: 'text-amber-600 bg-amber-50' },
          { id: 'protect', name: 'Privacy & Storage', desc: 'RAM-only mode + UI PIN cover', icon: 'eye-off', color: 'text-violet-600 bg-violet-50' }
        ];
        body.innerHTML = `<div class="relative"><i data-lucide="search" class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"></i><input id="tools-filter-input" type="text" placeholder="Search tools..." class="w-full pl-9 pr-3 py-2 text-xs bg-slate-100 rounded-xl outline-none focus:bg-white focus:ring-2 ring-acrobat-500/30" /></div><div id="all-tools-grid" class="space-y-1.5"></div>`;
        const renderGrid = (filterText = '') => {
          const grid = document.getElementById('all-tools-grid'); grid.innerHTML = '';
          tools.filter(t => t.name.toLowerCase().includes(filterText) || t.desc.toLowerCase().includes(filterText)).forEach(t => {
            const btn = document.createElement('button');
            btn.className = 'w-full flex items-center gap-3 p-2.5 rounded-xl hover:bg-slate-100 transition text-left';
            btn.innerHTML = `<span class="w-9 h-9 rounded-xl ${t.color} flex items-center justify-center shrink-0"><i data-lucide="${t.icon}" class="w-4 h-4"></i></span><div class="min-w-0"><div class="font-semibold text-xs text-slate-900">${t.name}</div><div class="text-[11px] text-slate-500 truncate">${t.desc}</div></div>`;
            btn.addEventListener('click', () => { if (t.id === 'create') openCreatePdfModal(); else { state.activePanel = t.id; renderReaderHeader(); renderToolPanel(); } });
            grid.appendChild(btn);
          });
          lucide.createIcons();
        };
        renderGrid();
        document.getElementById('tools-filter-input').addEventListener('input', (e) => renderGrid(e.target.value.trim().toLowerCase()));
      } else if (state.activePanel === 'forms') {
        titleEl.textContent = 'PDF Form Fields (AcroForm)';
        const fields = doc.acroFormFields || [], savedVals = state.formValues[doc.id] || {};
        if (fields.length === 0) {
          body.innerHTML = `<div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">No native PDF AcroForm fields detected in <strong>${escapeHtml(doc.name)}</strong>. Open any fillable PDF to edit text, checkbox, radio, and dropdown fields here or directly on the canvas.</div>`;
        } else {
          body.innerHTML = `<div class="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900">Detected <strong>${fields.length}</strong> AcroForm field${fields.length === 1 ? '' : 's'}. Values write back to native fields on export (and flatten appearances on structural page merges).</div><div id="acroform-panel-list" class="space-y-2.5"></div><button id="btn-export-filled-form" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs">Save Filled AcroForm PDF</button>`;
          const list = document.getElementById('acroform-panel-list');
          fields.forEach(f => {
            const row = document.createElement('div'); row.className = 'space-y-1 text-xs';
            const val = savedVals[f.name] !== undefined ? savedVals[f.name] : f.value;
            if (f.kind === 'checkbox') {
              row.innerHTML = `<label class="flex items-center gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer"><input type="checkbox" class="accent-blue-600" ${val ? 'checked' : ''} /><span class="font-semibold text-slate-800">${escapeHtml(f.name)}</span></label>`;
              row.querySelector('input').addEventListener('change', (e) => { if (!state.formValues[doc.id]) state.formValues[doc.id] = {}; state.formValues[doc.id][f.name] = e.target.checked; schedulePersist(); renderPages(); });
            } else if ((f.kind === 'dropdown' || f.kind === 'radio' || f.kind === 'optionlist') && Array.isArray(f.options)) {
              const isMulti = !!f.multiSelect;
              const selArr = Array.isArray(val) ? val.map(String) : [String(val || '')];
              row.innerHTML = `<label class="font-semibold text-slate-700 block">${escapeHtml(f.name)} (${f.kind}${isMulti ? ', multi' : ''})</label><select ${isMulti ? 'multiple size="3"' : ''} class="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-xs">${f.options.map(o => `<option value="${escapeHtml(o)}" ${selArr.includes(String(o)) ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
              row.querySelector('select').addEventListener('change', (e) => {
                if (!state.formValues[doc.id]) state.formValues[doc.id] = {};
                state.formValues[doc.id][f.name] = isMulti ? Array.from(e.target.selectedOptions).map(o => o.value) : e.target.value;
                schedulePersist(); renderPages();
              });
            } else {
              row.innerHTML = `<label class="font-semibold text-slate-700 block">${escapeHtml(f.name)}</label><input type="text" value="${escapeHtml(val || '')}" class="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs outline-none focus:border-blue-500" />`;
              row.querySelector('input').addEventListener('input', (e) => { if (!state.formValues[doc.id]) state.formValues[doc.id] = {}; state.formValues[doc.id][f.name] = e.target.value; schedulePersist(); });
            }
            list.appendChild(row);
          });
          document.getElementById('btn-export-filled-form').addEventListener('click', () => runExportWorkflow(doc, 'pdf'));
        }
      } else if (state.activePanel === 'read') {
        titleEl.textContent = 'Read & Listen';
        const snippet = (doc.pages[state.currentPage]?.plainText || '').slice(0, 220);
        body.innerHTML = `
          <div class="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div class="flex items-center justify-between"><div class="flex items-center gap-2"><span class="w-8 h-8 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center"><i data-lucide="headphones" class="w-4 h-4"></i></span><div><div class="font-bold text-xs text-slate-900">Read Aloud</div><div class="text-[11px] text-slate-500">Page ${state.currentPage + 1}</div></div></div><button id="btn-panel-speak" class="px-3 py-1.5 rounded-full text-xs font-bold ${state.isReadingAloud ? 'bg-rose-600 text-white' : 'bg-blue-600 text-white'}">${state.isReadingAloud ? 'Stop' : 'Play'}</button></div>
            <div class="flex items-center justify-between text-xs"><span class="text-slate-600">Speed: <strong id="rate-val">${state.speechRate}x</strong></span><input id="speech-rate-slider" type="range" min="0.7" max="1.6" step="0.1" value="${state.speechRate}" class="w-32 accent-blue-600" /></div>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <button data-set-theme="light" class="py-2 rounded-xl border text-xs font-semibold ${state.theme === 'light' ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200'}">Light</button>
            <button data-set-theme="sepia" class="py-2 rounded-xl border text-xs font-semibold ${state.theme === 'sepia' ? 'border-amber-600 bg-amber-50 text-amber-800' : 'border-slate-200 bg-[#FAF3E0]'}">Sepia</button>
            <button data-set-theme="dark" class="py-2 rounded-xl border text-xs font-semibold ${state.theme === 'dark' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-slate-800 text-white'}">Dark</button>
          </div>
          <div class="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs text-slate-700 leading-relaxed">${escapeHtml(snippet || 'No extractable text indexed on this page yet.')}${snippet.length >= 220 ? '...' : ''}</div>
        `;
        document.getElementById('btn-panel-speak').addEventListener('click', toggleReadAloud);
        document.getElementById('speech-rate-slider').addEventListener('input', (e) => { state.speechRate = parseFloat(e.target.value); document.getElementById('rate-val').textContent = `${state.speechRate}x`; });
        body.querySelectorAll('[data-set-theme]').forEach(btn => btn.addEventListener('click', () => { state.theme = btn.dataset.setTheme; schedulePersist(); renderAll(); }));
      } else if (state.activePanel === 'edit') {
        titleEl.textContent = 'Edit & Annotate PDF';
        body.innerHTML = `
          <div class="grid grid-cols-2 gap-2">
            <button data-pick-cursor="text" class="p-3 rounded-xl border ${state.cursorTool === 'text' ? 'border-blue-600 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'} text-left"><i data-lucide="type" class="w-4 h-4 text-blue-600 mb-1"></i><div class="font-bold text-xs">Add Text</div></button>
            <button data-pick-cursor="highlight" class="p-3 rounded-xl border ${state.cursorTool === 'highlight' ? 'border-amber-500 bg-amber-50' : 'border-slate-200 hover:bg-slate-50'} text-left"><i data-lucide="highlighter" class="w-4 h-4 text-amber-500 mb-1"></i><div class="font-bold text-xs">Highlight</div></button>
            <button data-pick-cursor="draw" class="p-3 rounded-xl border ${state.cursorTool === 'draw' ? 'border-rose-500 bg-rose-50' : 'border-slate-200 hover:bg-slate-50'} text-left"><i data-lucide="pencil" class="w-4 h-4 text-rose-600 mb-1"></i><div class="font-bold text-xs">Freehand Ink</div></button>
            <button data-pick-cursor="comment" class="p-3 rounded-xl border ${state.cursorTool === 'comment' ? 'border-orange-500 bg-orange-50' : 'border-slate-200 hover:bg-slate-50'} text-left"><i data-lucide="message-square-plus" class="w-4 h-4 text-orange-500 mb-1"></i><div class="font-bold text-xs">PDF Comment</div></button>
          </div>
          <div class="flex items-center gap-2 pt-1">${['#E1251B', '#2563EB', '#059669', '#7C3AED', '#111827'].map(c => `<button data-ink-color="${c}" class="w-7 h-7 rounded-full border-2 ${state.drawColor === c ? 'border-slate-900 scale-110' : 'border-white shadow'}" style="background:${c}"></button>`).join('')}</div>
          <button id="btn-clear-page-annots" class="w-full py-2 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-semibold">Clear Annotations on Page ${state.currentPage + 1}</button>
        `;
        body.querySelectorAll('[data-pick-cursor]').forEach(btn => btn.addEventListener('click', () => { state.cursorTool = btn.dataset.pickCursor; renderReaderHeader(); renderQuickTools(); renderPages(); renderToolPanel(); }));
        body.querySelectorAll('[data-ink-color]').forEach(btn => btn.addEventListener('click', () => { state.drawColor = btn.dataset.inkColor; renderToolPanel(); showToast('Ink color updated'); }));
        document.getElementById('btn-clear-page-annots').addEventListener('click', () => { doc.pages[state.currentPage].annotations = []; schedulePersist(); renderPages(); showToast('Page annotations cleared'); });
      } else if (state.activePanel === 'export') {
        titleEl.textContent = 'Export & Convert PDF';
        body.innerHTML = `
          <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs"><div class="text-[10px] font-bold uppercase text-slate-400">Selected Document</div><div class="font-bold text-slate-900 mt-0.5 truncate">${escapeHtml(doc.name)} (${doc.pages.length}p)</div></div>
          <select id="export-format-select" class="w-full px-3 py-2.5 text-xs font-medium bg-white border border-slate-300 rounded-xl outline-none focus:border-blue-600">
            <option value="pdf">PDF Document (*.pdf) — native vector + AcroForms + /Text comments</option>
            <option value="docx">Word Document (*.docx) — valid OOXML text</option>
            <option value="png">True PNG Image (*.png) — current page</option>
            <option value="jpg">JPEG Image (*.jpg) — current page</option>
            <option value="csv">Spreadsheet Data (*.csv)</option>
            <option value="txt">Plain Text (*.txt)</option>
          </select>
          <button id="btn-run-convert" class="w-full py-2.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-sm transition">Convert &amp; Download</button>
        `;
        document.getElementById('btn-run-convert').addEventListener('click', () => runExportWorkflow(doc, document.getElementById('export-format-select').value));
      } else if (state.activePanel === 'sign') {
        titleEl.textContent = 'Fill & Sign';
        body.innerHTML = `<p class="text-xs text-slate-600">Select a signature below, then tap anywhere on the PDF page to stamp it.</p><div class="space-y-2" id="saved-sigs-list"></div><button id="btn-open-sig-pad" class="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"><i data-lucide="pen-tool" class="w-3.5 h-3.5"></i> Draw / Create New Signature</button><button id="btn-stamp-date" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs">Stamp Today's Date</button>`;
        const list = document.getElementById('saved-sigs-list');
        state.savedSignatures.forEach(s => {
          const isSel = s.id === state.selectedSignatureId;
          const card = document.createElement('div');
          card.className = `p-3 rounded-xl border cursor-pointer flex items-center justify-between ${isSel ? 'border-purple-600 bg-purple-50/70' : 'border-slate-200 hover:bg-slate-50'}`;
          card.innerHTML = `<div>${s.imgUrl ? `<img src="${s.imgUrl}" class="h-8 w-auto" />` : `<span class="font-script text-2xl text-indigo-900">${escapeHtml(s.label)}</span>`}</div><span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${isSel ? 'bg-purple-600 text-white' : 'bg-slate-200 text-slate-600'}">${isSel ? 'Active' : 'Use'}</span>`;
          card.addEventListener('click', () => { state.selectedSignatureId = s.id; state.cursorTool = 'sign'; schedulePersist(); renderReaderHeader(); renderQuickTools(); renderPages(); renderToolPanel(); showToast('Tap on page to place signature'); });
          list.appendChild(card);
        });
        document.getElementById('btn-open-sig-pad').addEventListener('click', openSignaturePadModal);
        document.getElementById('btn-stamp-date').addEventListener('click', () => {
          const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          doc.pages[state.currentPage].annotations.push({ id: uid('dt'), type: 'text', x: 66, y: 84, text: today });
          schedulePersist(); renderPages(); showToast(`Stamped ${today}`, 'success');
        });
      } else if (state.activePanel === 'redact') {
        titleEl.textContent = 'Redact & Sanitize';
        const pendingRedacts = doc.pages.reduce((acc, p) => acc + p.annotations.filter(a => a.type === 'redact' && !a.applied).length, 0);
        body.innerHTML = `
          <div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 leading-relaxed"><strong>In-Place Burn:</strong> Applying redactions flattens redacted pages to pixels and overwrites stored bytes. If storage fails or RAM-only mode is active, download the PDF before closing.</div>
          <button id="btn-start-redact" class="w-full py-2.5 rounded-xl ${state.cursorTool === 'redact' ? 'bg-rose-700' : 'bg-rose-600 hover:bg-rose-700'} text-white font-bold text-xs flex items-center justify-center gap-1.5"><i data-lucide="eraser" class="w-4 h-4"></i> ${state.cursorTool === 'redact' ? 'Drawing Redactions (Active)' : 'Mark Areas to Redact'}</button>
          <button id="btn-apply-redactions" class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs disabled:opacity-40" ${pendingRedacts === 0 ? 'disabled' : ''}>Apply &amp; Burn Redactions (${pendingRedacts} pending)</button>
          <button id="btn-open-sanitize-panel" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5"><i data-lucide="shield-check" class="w-4 h-4 text-sky-600"></i> Deep Action &amp; XMP Sanitize</button>
        `;
        document.getElementById('btn-start-redact').addEventListener('click', () => { state.cursorTool = 'redact'; renderReaderHeader(); renderQuickTools(); renderPages(); renderToolPanel(); });
        document.getElementById('btn-apply-redactions').addEventListener('click', applyAndBurnRedactions);
        document.getElementById('btn-open-sanitize-panel').addEventListener('click', () => { state.leftDrawer = 'sanitize'; renderLeftDrawer(); });
      } else if (state.activePanel === 'organize') {
        titleEl.textContent = `Organize Pages (${doc.pages.length})`;
        body.innerHTML = `<div class="flex gap-2"><button id="btn-insert-blank" class="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"><i data-lucide="plus" class="w-3.5 h-3.5"></i> Blank Page</button><button id="btn-split-current" class="flex-1 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center justify-center gap-1"><i data-lucide="scissors" class="w-3.5 h-3.5"></i> Extract p.${state.currentPage + 1}</button></div><div id="org-pages-list" class="space-y-2"></div>`;
        document.getElementById('btn-insert-blank').addEventListener('click', async () => {
          const blank = window.sdpdfBlankPage ? await window.sdpdfBlankPage(doc, doc.pages.length - 1)
            : { id: uid('p-blank'), rotation: 0, annotations: [], textExtracted: true, plainText: '', blank: { w: 595, h: 842 }, html: `<div class="sdpdf-blank" style="width:100%;aspect-ratio:595/842;background:#fff"></div>` };
          doc.pages.push(blank);
          schedulePersist(); renderAll(); showToast('Blank page inserted', 'success');
        });
        document.getElementById('btn-split-current').addEventListener('click', async () => {
          const extractedPageNum = state.currentPage + 1;
          const origPage = doc.pages[state.currentPage];
          const tempDoc = {
            id: uid('doc-split'), name: doc.name.replace(/\.pdf$/i, '') + `_Page${extractedPageNum}.pdf`,
            metadata: { ...(doc.metadata || {}) }, comments: doc.comments.filter(c => c.pageIndex === state.currentPage).map(c => ({ ...c, pageIndex: 0 })),
            pages: [JSON.parse(JSON.stringify(origPage))], sourceFormDocId: doc.id
          };
          await materializeAndOpenBinaryPdf(tempDoc, `Extracted page ${extractedPageNum}`);
        });
        const list = document.getElementById('org-pages-list');
        doc.pages.forEach((p, idx) => {
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs';
          row.innerHTML = `<span class="font-bold text-slate-800">Page ${idx + 1} ${p.rotation ? `(${p.rotation}°)` : ''}</span><div class="flex items-center gap-1"><button data-mv-up="${idx}" ${idx === 0 ? 'disabled' : ''} class="p-1.5 rounded bg-white border border-slate-200 disabled:opacity-30"><i data-lucide="arrow-up" class="w-3.5 h-3.5"></i></button><button data-mv-dn="${idx}" ${idx === doc.pages.length - 1 ? 'disabled' : ''} class="p-1.5 rounded bg-white border border-slate-200 disabled:opacity-30"><i data-lucide="arrow-down" class="w-3.5 h-3.5"></i></button><button data-rot="${idx}" class="p-1.5 rounded bg-white border border-slate-200"><i data-lucide="rotate-cw" class="w-3.5 h-3.5"></i></button><button data-del="${idx}" class="p-1.5 rounded bg-white border border-rose-200 text-rose-600"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button></div>`;
          row.querySelector('[data-mv-up]').addEventListener('click', () => movePage(idx, idx - 1));
          row.querySelector('[data-mv-dn]').addEventListener('click', () => movePage(idx, idx + 1));
          row.querySelector('[data-rot]').addEventListener('click', () => rotatePage(idx));
          row.querySelector('[data-del]').addEventListener('click', () => deletePage(idx));
          list.appendChild(row);
        });
      } else if (state.activePanel === 'combine') {
        titleEl.textContent = 'Combine / Merge PDFs';
        const picked = combineSelection(doc);
        const rows = [...picked.map(id => state.docs.find(d => d.id === id)), ...state.docs.filter(d => !picked.includes(d.id))];
        body.innerHTML = `<p class="text-xs text-slate-600">Add your files, or tick documents that are already open. They are joined in the order you tick them. Filled form values are kept as part of the page.</p><button id="btn-merge-upload" class="w-full py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs">+ Add PDFs / Images</button><div id="merge-doc-checks" class="space-y-1.5">${rows.map(d => `<label class="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs cursor-pointer"><input type="checkbox" class="merge-chk accent-indigo-600" value="${d.id}" ${picked.includes(d.id) ? 'checked' : ''} /><div class="min-w-0 flex-1"><div class="font-semibold text-slate-800 truncate">${escapeHtml(d.name)}</div><div class="text-[10px] text-slate-500">${d.pages.length}p</div></div><span data-merge-pos="${d.id}" class="text-xs font-bold text-indigo-600"></span></label>`).join('')}</div><button id="btn-merge-execute" class="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm disabled:opacity-50"></button>`;
        const runBtn = document.getElementById('btn-merge-execute');
        const paintOrder = () => {
          body.querySelectorAll('[data-merge-pos]').forEach(el => { const n = combinePick.ids.indexOf(el.dataset.mergePos); el.textContent = n < 0 ? '' : String(n + 1); });
          runBtn.textContent = combinePick.ids.length < 2 ? 'Combine PDFs' : `Combine ${combinePick.ids.length} PDFs`;
        };
        paintOrder();
        body.querySelectorAll('.merge-chk').forEach(c => c.addEventListener('change', () => {
          combinePick.ids = combinePick.ids.filter(id => id !== c.value);
          if (c.checked) combinePick.ids.push(c.value);
          combinePick.touched = true;
          paintOrder();
        }));
        document.getElementById('btn-merge-upload').addEventListener('click', () => document.getElementById('file-merge-input').click());
        runBtn.addEventListener('click', async () => {
          const docs = combinePick.ids.map(id => state.docs.find(d => d.id === id)).filter(Boolean);
          if (docs.length < 2) { showToast('Select at least 2 documents to combine', 'error'); return; }
          runBtn.disabled = true;
          try {
            // Saved PDFs are read back in the background after start-up: wait for the ones needed here,
            // otherwise their pages would be written as plain text instead of the real page.
            for (const d of docs) {
              await loadSavedPdf(d);
              if (d.pages.some(p => p.sourcePdfDocId && !rawBytesRegistry[p.sourcePdfDocId])) { showToast(`Could not read ${d.name} from this device. Open the file again, then combine.`, 'error'); return; }
            }
            const combinedPages = [];
            docs.forEach(d => d.pages.forEach(p => combinedPages.push(JSON.parse(JSON.stringify(p)))));
            const tempDoc = { id: uid('doc-merged'), name: `Combined_${docs.length}_Files.pdf`, metadata: { title: `Combined ${docs.length} Files`, creator: 'SD-PDF' }, comments: [], pages: combinedPages };
            await materializeAndOpenBinaryPdf(tempDoc, `Combined ${combinedPages.length} pages`);
            if (state.docs.some(d => d.id === tempDoc.id)) {
              combinePick.ids = []; combinePick.touched = false;
              if (window.innerWidth < 768) state.activePanel = null;   // the panel covers the page on phones: show the result
              renderReaderHeader(); renderToolPanel(); renderBottomNav();
            }
          } finally { runBtn.disabled = false; }
        });
      } else if (state.activePanel === 'compress') {
        titleEl.textContent = 'Compress PDF';
        body.innerHTML = `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">Current size: <strong>${escapeHtml(doc.sizeLabel)}</strong>. Verified against original bytes.</div><div class="space-y-2 text-xs"><label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 cursor-pointer"><input type="radio" name="comp-lvl" value="lossless" checked class="accent-amber-600" /> <div><strong>Lossless Object Streams</strong></div></label><label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 cursor-pointer"><input type="radio" name="comp-lvl" value="med" class="accent-amber-600" /> <div><strong>Medium (Raster 72% JPEG)</strong></div></label><label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 cursor-pointer"><input type="radio" name="comp-lvl" value="high" class="accent-amber-600" /> <div><strong>High (Raster 48% JPEG)</strong></div></label></div><button id="btn-run-compress" class="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs">Compress &amp; Verify Size</button>`;
        document.getElementById('btn-run-compress').addEventListener('click', async () => runRealCompression(doc, body.querySelector('input[name="comp-lvl"]:checked').value));
      } else if (state.activePanel === 'protect') {
        titleEl.textContent = 'Privacy & Local Storage';
        body.innerHTML = `
          <button id="btn-goto-password" class="w-full p-3 rounded-xl bg-violet-50 border border-violet-200 text-left text-xs text-violet-900 flex items-center gap-2"><i data-lucide="lock" class="w-4 h-4 shrink-0"></i><span><strong>Need a real PDF password?</strong> Use Password Protect (AES-256) so the file itself needs a password to open.</span></button>
          <div class="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 space-y-2">
            <div class="font-bold">Private mode (for shared devices)</div>
            <p class="leading-relaxed">Normally your PDFs and signatures are saved on this device (not encrypted). Turn on <strong>Private mode</strong> to delete them now and keep everything only until you close the app.</p>
            <button id="btn-panel-ephemeral" class="w-full py-2 rounded-lg font-bold text-xs ${state.ephemeralMode ? 'bg-indigo-600 text-white' : 'bg-white border border-indigo-300 text-indigo-700'}">
              ${state.ephemeralMode ? 'RAM-Only Mode Active (Click to Re-enable Local Save)' : 'Wipe Local Storage & Switch to RAM-Only Mode'}
            </button>
          </div>
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
            <strong>UI Privacy Screen (Not Encryption):</strong> Optional PIN cover (PBKDF2 + lockout). Does not encrypt exported PDFs.
          </div>
          ${!doc.locked ? `
            <div class="space-y-2">
              <input id="protect-pass-input" type="password" placeholder="Set a PIN to lock this document" class="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl outline-none focus:border-indigo-500" />
              <button id="btn-apply-lock" class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs">Lock with PIN</button>
            </div>
          ` : `
            <div class="space-y-2">
              <input id="remove-pass-input" type="password" placeholder="Enter current PIN to remove" class="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl outline-none focus:border-rose-500" />
              <button id="btn-remove-lock" class="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs">Verify &amp; Remove Cover</button>
            </div>
          `}
        `;
        document.getElementById('btn-panel-ephemeral').addEventListener('click', toggleEphemeralMode);
        document.getElementById('btn-goto-password').addEventListener('click', () => { if (window.sdpdfOpenTool) window.sdpdfOpenTool('password'); });
        const applyBtn = document.getElementById('btn-apply-lock');
        if (applyBtn) applyBtn.addEventListener('click', async () => {
          const pw = document.getElementById('protect-pass-input').value.trim();
          if (!pw) { showToast('Enter a PIN first', 'error'); return; }
          const salt = generateSaltHex(); doc.passcodeSalt = salt; doc.passcodeHash = await derivePinHash(pw, salt); doc.locked = true;
          state.unlockedDocIds.delete(doc.id); schedulePersist(); renderAll(); showToast('Privacy screen cover enabled', 'success');
        });
        const remBtn = document.getElementById('btn-remove-lock');
        if (remBtn) remBtn.addEventListener('click', async () => {
          const waitSec = checkPinRateLimit(doc.id);
          if (waitSec > 0) { showToast(`Locked out for ${waitSec}s`, 'error'); return; }
          const pw = document.getElementById('remove-pass-input').value.trim();
          const checkHash = await derivePinHash(pw, doc.passcodeSalt || '');
          if (checkHash !== doc.passcodeHash) { recordPinFailure(doc.id); showToast('Incorrect PIN', 'error'); return; }
          resetPinFailures(doc.id); doc.locked = false; doc.passcodeHash = ''; doc.passcodeSalt = '';
          state.unlockedDocIds.add(doc.id); schedulePersist(); renderAll(); showToast('Privacy cover removed');
        });
      }
      lucide.createIcons();
    }

    // =========================================================================
    // MATERIALIZE MERGED / EXTRACTED / REDACTED DOCS + HONEST PERSISTENCE STATUS
    // =========================================================================
    // Combine PDFs: the ticked documents, in joining order. Kept outside the panel because every
    // added file redraws it. Until the user picks something, their open PDF is ticked (not a sample).
    const combinePick = { ids: [], touched: false };
    function combineSelection(activeDoc) {
      if (!combinePick.touched) combinePick.ids = activeDoc && activeDoc.type === 'pdf-binary' ? [activeDoc.id] : [];
      combinePick.ids = combinePick.ids.filter(id => state.docs.some(d => d.id === id));
      return combinePick.ids;
    }

    async function materializeAndOpenBinaryPdf(tempDoc, toastPrefix) {
      showToast('Building standalone binary PDF...');
      try {
        const bytes = await buildRealPdfBytes(tempDoc);
        const docId = tempDoc.id;
        rawBytesRegistry[docId] = bytes;
        if (!state.ephemeralMode) {
          try { await idbPut(IDB_PDF_STORE, docId, bytes); }
          catch (e) { showStorageWarning('PDF created, but couldn\'t save on this device. Download it to keep it.'); }
        }
        const pdfProxy = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        pdfJsRegistry[docId] = pdfProxy;
        const libDoc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
        const sanRep = await inspectPdfSecurityStructures(libDoc);
        const acroFields = extractAcroFormFields(libDoc);

        const pages = [];
        for (let i = 1; i <= pdfProxy.numPages; i++) {
          const prevText = tempDoc.pages[i - 1]?.plainText || '';
          pages.push({ id: uid('p-mat'), rotation: 0, annotations: [], plainText: prevText, textExtracted: !!prevText, sourcePdfDocId: docId, sourcePageNumber: i });
        }
        const newDoc = {
          id: docId, name: tempDoc.name, sizeLabel: formatBytes(bytes.byteLength), modified: 'Just now',
          starred: false, locked: false, passcodeHash: '', passcodeSalt: '', type: 'pdf-binary',
          indexingComplete: pages.every(p => p.textExtracted),
          metadata: tempDoc.metadata || {}, sanitizationReport: sanRep, acroFormFields: acroFields,
          bookmarks: [], comments: tempDoc.comments || [], pages
        };
        state.docs.unshift(newDoc);
        schedulePersist();
        openDocument(newDoc.id);
        if (!newDoc.indexingComplete) startBackgroundTextIndexing(newDoc);
        showToast(`${toastPrefix} → ${newDoc.name} (${newDoc.sizeLabel})`, 'success');
      } catch (err) {
        showToast(`Failed to build PDF: ${err.message || 'Error'}`, 'error');
      }
    }

    async function applyAndBurnRedactions() {
      const doc = getActiveDoc();
      let count = 0;
      doc.pages.forEach(p => { p.annotations.forEach(a => { if (a.type === 'redact' && !a.applied) { a.applied = true; count++; } }); });
      if (count === 0) { showToast('No pending redactions to apply'); return; }

      showToast('Burning redactions into PDF pixels...');
      try {
        const redactedBytes = await buildRealPdfBytes(doc);
        rawBytesRegistry[doc.id] = redactedBytes;

        let persistedToDisk = false;
        if (!state.ephemeralMode) {
          try {
            await idbPut(IDB_PDF_STORE, doc.id, redactedBytes);
            persistedToDisk = true;
          } catch (e) {
            showStorageWarning('Redaction applied, but couldn\'t save on this device. Download the redacted PDF now!');
          }
        }

        const pdfProxy = await pdfjsLib.getDocument({ data: redactedBytes.slice(0) }).promise;
        pdfJsRegistry[doc.id] = pdfProxy;
        doc.type = 'pdf-binary';
        doc.sizeLabel = formatBytes(redactedBytes.byteLength);
        doc.pages = doc.pages.map((p, i) => {
          const wasRedacted = p.annotations.some(a => a.type === 'redact' && a.applied);
          return {
            id: uid('p-red'), rotation: 0, annotations: [], textExtracted: true,
            plainText: wasRedacted ? '(Redacted page — rasterized to pixels)' : (p.plainText || ''),
            sourcePdfDocId: doc.id, sourcePageNumber: i + 1
          };
        });
        doc.indexingComplete = true;
        state.cursorTool = 'select';
        const metaSaved = await persistStateNow();
        renderAll();

        if (state.ephemeralMode) {
          showToast(`Redacted ${count} area(s) in RAM session — download PDF to save`, 'success');
        } else if (persistedToDisk && metaSaved) {
          showToast(`${count} redaction(s) permanently applied and saved`, 'success');
        } else {
          showToast(`Redacted in memory only (storage failed) — download PDF now!`, 'error');
        }
      } catch (err) {
        showToast(`Redaction burn failed: ${err.message || 'Error'}`, 'error');
      }
    }

    // =========================================================================
    // PAGE OPERATIONS & MODALS
    // =========================================================================
    function jumpToPage(idx) {
      const doc = getActiveDoc();
      state.currentPage = Math.max(0, Math.min(doc.pages.length - 1, idx));
      renderReaderHeader();
      if (state.leftDrawer === 'thumbnails') renderLeftDrawer();
      const target = document.getElementById(`pdf-page-wrap-${state.currentPage}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function rotatePage(idx) {
      const doc = getActiveDoc(); if (!doc.pages[idx]) return;
      doc.pages[idx].rotation = (doc.pages[idx].rotation + 90) % 360;
      schedulePersist(); renderPages(); if (state.activePanel === 'organize') renderToolPanel();
      showToast(`Rotated page ${idx + 1} to ${doc.pages[idx].rotation}°`);
    }
    function deletePage(idx) {
      const doc = getActiveDoc();
      if (doc.pages.length <= 1) { showToast('Cannot delete the only remaining page', 'error'); return; }
      doc.pages.splice(idx, 1);
      if (state.currentPage >= doc.pages.length) state.currentPage = doc.pages.length - 1;
      schedulePersist(); renderAll(); showToast(`Deleted page ${idx + 1}`);
    }
    function movePage(fromIdx, toIdx) {
      const doc = getActiveDoc();
      if (toIdx < 0 || toIdx >= doc.pages.length) return;
      const [moved] = doc.pages.splice(fromIdx, 1);
      doc.pages.splice(toIdx, 0, moved);
      state.currentPage = toIdx;
      schedulePersist(); renderAll(); showToast(`Moved page to position ${toIdx + 1}`);
    }

    function openSignaturePadModal() {
      openModal('Create E-Signature', `
        <div class="space-y-4">
          <div class="flex gap-2 border-b border-slate-200 pb-2"><button id="sig-tab-draw" class="px-3 py-1 rounded-lg bg-purple-600 text-white text-xs font-bold">Draw</button><button id="sig-tab-type" class="px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold">Type</button></div>
          <div id="sig-draw-box" class="space-y-2"><canvas id="sig-canvas" width="360" height="140" class="w-full h-36 border-2 border-dashed border-slate-300 rounded-xl bg-slate-50 touch-none cursor-crosshair"></canvas><div class="flex justify-between text-xs"><span class="text-slate-400">Draw with finger or mouse</span><button id="btn-sig-clear" class="text-rose-600 font-semibold hover:underline">Clear</button></div></div>
          <div id="sig-type-box" class="hidden space-y-2"><input id="sig-type-input" type="text" placeholder="Type your full name..." class="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:border-purple-500" /><div id="sig-type-preview" class="h-20 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-center font-script text-4xl text-indigo-900">Your Signature</div></div>
          <button id="btn-sig-save" class="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-sm">Save &amp; Use Signature</button>
        </div>
      `, () => {
        let mode = 'draw', drawing = false, hasDrawn = false;
        const canvas = document.getElementById('sig-canvas'), ctx = canvas.getContext('2d');
        ctx.strokeStyle = '#1E1B4B'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
        const getPos = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) }; };
        canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); try { canvas.setPointerCapture(e.pointerId); } catch (err) {} drawing = true; hasDrawn = true; const p = getPos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); });
        canvas.addEventListener('pointermove', (e) => { if (!drawing) return; e.preventDefault(); const p = getPos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
        canvas.addEventListener('pointerup', () => { drawing = false; });
        canvas.addEventListener('pointercancel', () => { drawing = false; });
        document.getElementById('btn-sig-clear').addEventListener('click', () => { ctx.clearRect(0, 0, canvas.width, canvas.height); hasDrawn = false; });
        document.getElementById('sig-tab-draw').addEventListener('click', () => { mode = 'draw'; document.getElementById('sig-draw-box').classList.remove('hidden'); document.getElementById('sig-type-box').classList.add('hidden'); document.getElementById('sig-tab-draw').className = 'px-3 py-1 rounded-lg bg-purple-600 text-white text-xs font-bold'; document.getElementById('sig-tab-type').className = 'px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold'; });
        document.getElementById('sig-tab-type').addEventListener('click', () => { mode = 'type'; document.getElementById('sig-draw-box').classList.add('hidden'); document.getElementById('sig-type-box').classList.remove('hidden'); document.getElementById('sig-tab-type').className = 'px-3 py-1 rounded-lg bg-purple-600 text-white text-xs font-bold'; document.getElementById('sig-tab-draw').className = 'px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold'; });
        document.getElementById('sig-type-input').addEventListener('input', (e) => { document.getElementById('sig-type-preview').textContent = e.target.value.trim() || 'Your Signature'; });
        document.getElementById('btn-sig-save').addEventListener('click', () => {
          const id = uid('sig');
          if (mode === 'draw') { if (!hasDrawn) { showToast('Draw your signature first', 'error'); return; } state.savedSignatures.unshift({ id, type: 'image', imgUrl: canvas.toDataURL('image/png'), label: 'Drawn Signature' }); }
          else { const name = document.getElementById('sig-type-input').value.trim(); if (!name) { showToast('Type your signature first', 'error'); return; } state.savedSignatures.unshift({ id, type: 'text', label: name }); }
          state.selectedSignatureId = id; state.cursorTool = 'sign'; schedulePersist(); closeModal(); renderAll(); showToast('Signature saved! Tap on the page to place it.', 'success');
        });
      });
    }

    function openCreatePdfModal() {
      openModal('Create New PDF Document', `
        <div class="space-y-3 text-xs">
          <div><label class="font-bold text-slate-700 block mb-1">File Name</label><input id="create-pdf-name" type="text" value="New_Document.pdf" class="w-full px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-acrobat-500" /></div>
          <div><label class="font-bold text-slate-700 block mb-1">Document Title</label><input id="create-pdf-title" type="text" placeholder="e.g. Project Proposal" class="w-full px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-acrobat-500" /></div>
          <div><label class="font-bold text-slate-700 block mb-1">Body Content</label><textarea id="create-pdf-body" rows="5" placeholder="Write your paragraphs here..." class="w-full p-3 border border-slate-300 rounded-xl outline-none focus:border-acrobat-500"></textarea></div>
          <button id="btn-create-pdf-go" class="w-full py-2.5 rounded-xl bg-acrobat-600 hover:bg-acrobat-700 text-white font-bold text-sm">Create PDF</button>
        </div>
      `, () => {
        document.getElementById('btn-create-pdf-go').addEventListener('click', () => {
          let fname = document.getElementById('create-pdf-name').value.trim() || 'Untitled.pdf';
          if (!fname.toLowerCase().endsWith('.pdf')) fname += '.pdf';
          const title = document.getElementById('create-pdf-title').value.trim() || 'Untitled Document';
          const bodyTxt = document.getElementById('create-pdf-body').value.trim() || 'Created with SD-PDF.';
          const paragraphs = bodyTxt.split(/\n+/).map(p => `<p class="text-sm text-slate-700 leading-relaxed">${escapeHtml(p)}</p>`).join('');
          const newDoc = {
            id: uid('doc-new'), name: fname, sizeLabel: 'Created', modified: 'Just now',
            starred: false, locked: false, passcodeHash: '', passcodeSalt: '', type: 'rich', indexingComplete: true,
            metadata: { title, author: 'You', creator: 'SD-PDF' },
            sanitizationReport: { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 },
            acroFormFields: [], bookmarks: [{ pageIndex: 0, label: title }], comments: [],
            pages: [{ id: uid('p-new'), rotation: 0, annotations: [], textExtracted: true, plainText: `${title}\n${bodyTxt}`, html: `<div class="p-8 sm:p-11 space-y-5"><h1 class="text-2xl sm:text-3xl font-bold text-slate-900 border-b border-slate-200 pb-3">${escapeHtml(title)}</h1><div class="space-y-3">${paragraphs}</div></div>` }]
          };
          state.docs.unshift(newDoc); schedulePersist(); closeModal(); openDocument(newDoc.id); showToast(`Created ${fname}`, 'success');
        });
      });
    }

    // =========================================================================
    // ACROFORM EXTRACTION + UPLOAD + UNIVERSAL IMAGE NORMALIZATION FOR SCANNING
    // =========================================================================
    // Field type by class. pdf-lib.min.js renames its classes when minified, so constructor.name
    // ('r', 'n'…) cannot be used; instanceof works with the minified build.
    function pdfLibFieldKind(f) {
      const L = window.PDFLib || {};
      if (L.PDFTextField && f instanceof L.PDFTextField) return 'PDFTextField';
      if (L.PDFCheckBox && f instanceof L.PDFCheckBox) return 'PDFCheckBox';
      if (L.PDFDropdown && f instanceof L.PDFDropdown) return 'PDFDropdown';
      if (L.PDFOptionList && f instanceof L.PDFOptionList) return 'PDFOptionList';
      if (L.PDFRadioGroup && f instanceof L.PDFRadioGroup) return 'PDFRadioGroup';
      return f && f.constructor ? f.constructor.name : '';
    }

    function extractAcroFormFields(libDoc) {
      const result = [];
      try {
        for (const f of libDoc.getForm().getFields()) {
          const name = f.getName(), ctor = pdfLibFieldKind(f);
          if (ctor === 'PDFTextField') result.push({ name, kind: 'text', value: f.getText() || '' });
          else if (ctor === 'PDFCheckBox') result.push({ name, kind: 'checkbox', value: f.isChecked() });
          else if (ctor === 'PDFDropdown') result.push({ name, kind: 'dropdown', value: (f.getSelected() || [])[0] || '', options: f.getOptions() || [] });
          else if (ctor === 'PDFOptionList') result.push({ name, kind: 'optionlist', multiSelect: typeof f.isMultiselect === 'function' ? f.isMultiselect() : false, value: f.getSelected() || [], options: f.getOptions() || [] });
          else if (ctor === 'PDFRadioGroup') result.push({ name, kind: 'radio', value: f.getSelected() || '', options: f.getOptions() || [] });
        }
      } catch (e) {}
      return result;
    }

    const MAX_PDF_BYTES = 75 * 1024 * 1024;
    const LIGHT_INSPECT_BYTES = 20 * 1024 * 1024;

    // Details of a large PDF (title, author, form fields, hidden scripts, attached files), read with
    // pdf.js, which already has the file open, instead of loading it a second time with pdf-lib.
    // The full check of every page and link action still runs when "Remove hidden content" is used.
    async function inspectWithPdfJs(doc, proxy) {
      const rep = doc.sanitizationReport || (doc.sanitizationReport = {});
      try {
        const m = await proxy.getMetadata();
        const i = (m && m.info) || {};
        doc.metadata = { title: i.Title || '', author: i.Author || '', subject: i.Subject || '', creator: i.Creator || '', producer: i.Producer || '', keywords: i.Keywords || '' };
        rep.hasXmp = !!(m && m.metadata);
      } catch (e) {}
      try { const js = await proxy.getJSActions(); if (js && Object.keys(js).length) rep.hasJavaScript = true; } catch (e) {}
      try { const a = await proxy.getAttachments(); if (a && Object.keys(a).length) rep.hasEmbeddedFiles = true; } catch (e) {}
      rep.quick = true;
      let objs = null;
      try { objs = await proxy.getFieldObjects(); } catch (e) {}
      doc.acroFormFields = acroFieldsFromPdfJs(objs);
      return doc.acroFormFields.length;
    }
    function acroFieldsFromPdfJs(objs) {
      const out = [];
      if (!objs) return out;
      for (const [name, widgets] of Object.entries(objs)) {
        const w = (widgets || []).find(x => x && x.type) || {};
        const val = w.value;
        if (w.type === 'text') out.push({ name, kind: 'text', value: val == null ? '' : String(val) });
        else if (w.type === 'checkbox') out.push({ name, kind: 'checkbox', value: !!val && val !== 'Off' });
        else if (w.type === 'radiobutton') {
          const options = [...new Set(widgets.map(x => x && x.exportValues).filter(v => v && v !== 'Off'))];
          out.push({ name, kind: 'radio', value: val && val !== 'Off' ? String(val) : '', options });
        } else if (w.type === 'combobox' || w.type === 'listbox') {
          const options = (w.items || []).map(it => String(it.displayValue != null ? it.displayValue : it.exportValue));
          if (w.type === 'combobox') out.push({ name, kind: 'dropdown', value: Array.isArray(val) ? (val[0] || '') : String(val || ''), options });
          else out.push({ name, kind: 'optionlist', multiSelect: !!w.multipleSelection, value: Array.isArray(val) ? val.map(String) : (val ? [String(val)] : []), options });
        }
      }
      return out;
    }
    const WARN_PDF_BYTES = 25 * 1024 * 1024;
    const MAX_SCAN_DIMENSION = 2400;

    function openPdfJsWithPasswordPrompt(rawBytes, filename) {
      openPdfJsWithPasswordPrompt.lastPassword = '';
      return new Promise((resolve, reject) => {
        const loadingTask = pdfjsLib.getDocument({ data: rawBytes.slice(0) });
        loadingTask.onPassword = (updatePassword, reason) => {
          const isRetry = reason === 2;
          openModal('Password-Protected PDF', `
            <div class="space-y-3 text-xs">
              <p class="text-slate-600"><strong>${escapeHtml(filename)}</strong> is encrypted. Enter its PDF password to open it.</p>
              ${isRetry ? '<div class="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-semibold">Incorrect password — please try again.</div>' : ''}
              <input id="enc-pdf-pw" type="password" placeholder="Enter PDF password..." class="w-full px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-blue-600" />
              <div class="flex gap-2">
                <button id="btn-enc-cancel" class="flex-1 py-2 rounded-xl border border-slate-300 text-slate-700 font-semibold">Cancel</button>
                <button id="btn-enc-open" class="flex-1 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold">Unlock PDF</button>
              </div>
            </div>
          `, () => {
            const inp = document.getElementById('enc-pdf-pw');
            inp.focus();
            const submit = () => {
              const pw = inp.value;
              closeModal();
              openPdfJsWithPasswordPrompt.lastPassword = pw;
              updatePassword(pw);
            };
            document.getElementById('btn-enc-open').addEventListener('click', submit);
            inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submit(); });
            document.getElementById('btn-enc-cancel').addEventListener('click', () => {
              closeModal();
              loadingTask.destroy();
              reject(new Error('Password entry cancelled'));
            });
          });
        };
        loadingTask.promise.then(resolve, reject);
      });
    }

    function confirmLargeFileModal(file) {
      return new Promise((resolve) => {
        openModal('Large PDF Preflight Warning', `
          <div class="space-y-3 text-xs">
            <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
              <strong>${escapeHtml(file.name)}</strong> is <strong>${formatBytes(file.size)}</strong>. Loading large PDFs in a mobile browser or WebView can use significant RAM.
            </div>
            <div class="flex gap-2">
              <button id="btn-large-cancel" class="flex-1 py-2 rounded-xl border border-slate-300 text-slate-700 font-semibold">Cancel</button>
              <button id="btn-large-proceed" class="flex-1 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold">Open Anyway</button>
            </div>
          </div>
        `, () => {
          document.getElementById('btn-large-cancel').addEventListener('click', () => { closeModal(); resolve(false); });
          document.getElementById('btn-large-proceed').addEventListener('click', () => { closeModal(); resolve(true); });
        });
      });
    }

    async function handleLocalPdfUpload(file) {
      if (!file) return;
      if (file.size > MAX_PDF_BYTES) {
        showToast(`File too large (${formatBytes(file.size)}). Max supported size in browser is 75 MB.`, 'error');
        return;
      }
      if (file.size > WARN_PDF_BYTES) {
        const proceed = await confirmLargeFileModal(file);
        if (!proceed) return;
      }
      showToast(`Opening ${file.name}...`);
      try {
        let rawBytes = new Uint8Array(await file.arrayBuffer());
        if (!window.pdfjsLib) throw new Error('PDF.js renderer unavailable');
        let pdfProxy = await openPdfJsWithPasswordPrompt(rawBytes, file.name);
        // Password-protected PDF: keep an unlocked copy, so editing, saving and every tool work
        // (pdf-lib cannot read encrypted files). Protect › Password Protect adds a password back.
        let unlockedFromPassword = false;
        if (window.sdpdfQpdf) {
          const plain = await window.sdpdfQpdf.unlockIfEncrypted(rawBytes, pdfProxy, openPdfJsWithPasswordPrompt.lastPassword);
          if (plain) {
            try {
              const plainProxy = await pdfjsLib.getDocument({ data: plain.slice(0) }).promise;
              if (plainProxy.numPages === pdfProxy.numPages) {
                try { pdfProxy.destroy(); } catch (e) {}
                pdfProxy = plainProxy; rawBytes = plain; unlockedFromPassword = true;
              } else { try { plainProxy.destroy(); } catch (e) {} }
            } catch (e) { console.warn('Unlocked copy did not open; keeping the original', e); }
          }
        }
        openPdfJsWithPasswordPrompt.lastPassword = '';
        const docId = uid('doc-up');
        pdfJsRegistry[docId] = pdfProxy;
        rawBytesRegistry[docId] = rawBytes;

        const pages = [];
        for (let i = 1; i <= pdfProxy.numPages; i++) {
          pages.push({ id: uid('p-up'), rotation: 0, annotations: [], plainText: '', textExtracted: false, sourcePdfDocId: docId, sourcePageNumber: i });
        }

        const newDoc = {
          id: docId, name: file.name, sizeLabel: formatBytes(rawBytes.byteLength), modified: 'Just now',
          starred: false, locked: false, passcodeHash: '', passcodeSalt: '', type: 'pdf-binary', indexingComplete: false,
          metadata: {}, sanitizationReport: { hasXmp: false, hasEmbeddedFiles: false, hasJavaScript: false, pageActions: 0, annotActions: 0, fieldActions: 0, assocFiles: 0 },
          acroFormFields: [], bookmarks: [], comments: [], pages
        };
        if (unlockedFromPassword) newDoc.unlockedFromPassword = true;
        // Show the PDF as soon as it can be drawn. Saving it on the phone and reading its details
        // (title, author, form fields, hidden scripts) happen right after, without holding it back.
        state.docs.unshift(newDoc);
        openDocument(newDoc.id);
        showToast(`Opened ${file.name} (${pages.length}p)`, 'success');
        try { window.dispatchEvent(new CustomEvent('sdpdf:file-opened', { detail: { id: docId } })); } catch (e) {}
        (async () => {
          await new Promise(r => setTimeout(r, 60));          // let the first page paint first
          if (!state.ephemeralMode) {
            try { await idbPut(IDB_PDF_STORE, docId, rawBytes); }
            catch (e) { showStorageWarning(`Could not save ${file.name} on this device (${e.message || 'quota'}).`); }
          }
          let fieldsFound = 0;
          if (rawBytes.byteLength > LIGHT_INSPECT_BYTES) {
            // Large PDF: pdf-lib would build a second full copy of the whole file in memory just to
            // read its details, on top of the copy pdf.js holds (this tipped phones over). pdf.js
            // already has the file open, so read the details from there instead.
            fieldsFound = await inspectWithPdfJs(newDoc, pdfProxy);
          } else if (window.PDFLib) {
            try {
              const libDoc = await PDFLib.PDFDocument.load(rawBytes, { ignoreEncryption: true });
              newDoc.metadata = { title: libDoc.getTitle() || '', author: libDoc.getAuthor() || '', subject: libDoc.getSubject() || '', creator: libDoc.getCreator() || '', producer: libDoc.getProducer() || '', keywords: libDoc.getKeywords() || '' };
              newDoc.sanitizationReport = await inspectPdfSecurityStructures(libDoc);
              newDoc.acroFormFields = extractAcroFormFields(libDoc);
              fieldsFound = newDoc.acroFormFields.length;
            } catch (e) {}
          }
          schedulePersist();
          if (!state.docs.includes(newDoc)) return;
          // form fields found: redraw so the fields get their full lists and options
          if (fieldsFound && getActiveDoc() === newDoc) { try { renderAll(); } catch (e) {} showToast(`${fieldsFound} form field${fieldsFound === 1 ? '' : 's'} ready to fill`, 'success'); }
          else { try { renderReaderHeader(); } catch (e) {} }
          startBackgroundTextIndexing(newDoc);
        })();
      } catch (err) {
        showToast(`Could not open PDF: ${err.message || 'Invalid file'}`, 'error');
      }
    }

    // Normalize ANY decodable image (WebP, GIF, BMP, PNG, JPG) to clean PNG via Canvas before PDF embedding
    async function handleScanImageUpload(file) {
      if (!file) return;
      showToast(`Converting ${file.name} to PDF...`);
      const objUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise((res, rej) => {
          const el = new Image();
          el.onload = () => res(el);
          el.onerror = () => rej(new Error('Unsupported image format — please use PNG, JPG, WebP, or GIF'));
          el.src = objUrl;
        });
        // Downsample high-resolution camera photos to safe canvas dimensions (<= 2400px)
        let w = img.naturalWidth || 1000;
        let h = img.naturalHeight || 1200;
        const maxDim = Math.max(w, h);
        if (maxDim > MAX_SCAN_DIMENSION) {
          const ratio = MAX_SCAN_DIMENSION / maxDim;
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const cleanPngDataUrl = c.toDataURL('image/png');

        const tempDoc = {
          id: uid('doc-scan'),
          name: file.name.replace(/\.[^.]+$/, '') + '_Scan.pdf',
          metadata: { title: file.name, creator: 'SD-PDF Scan' },
          comments: [],
          pages: [{ id: uid('p-sc'), rotation: 0, annotations: [], textExtracted: true, plainText: `Scanned image from ${file.name}.`, imageDataUrl: cleanPngDataUrl }]
        };
        await materializeAndOpenBinaryPdf(tempDoc, 'Converted image to PDF');
      } catch (err) {
        showToast(err.message || 'Could not convert image to PDF', 'error');
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    }

    // =========================================================================
    // RASTERIZE PAGE & NATIVE PDF BUILDER (AcroForms + Native /Text Comments)
    // =========================================================================
    async function renderPageToOffscreenCanvas(doc, page, pageIndex, scale = 2.0) {
      const canvas = document.createElement('canvas');
      let ctx;
      if (page.sourcePdfDocId && pdfJsRegistry[page.sourcePdfDocId]) {
        const pdfPage = await pdfJsRegistry[page.sourcePdfDocId].getPage(page.sourcePageNumber);
        let effScale = scale;
        const baseVp = pdfPage.getViewport({ scale: 1.0 });
        const maxSide = Math.max(baseVp.width, baseVp.height) * effScale;
        if (maxSide > 4096) effScale = 4096 / Math.max(baseVp.width, baseVp.height);
        const viewport = pdfPage.getViewport({ scale: effScale });
        canvas.width = viewport.width; canvas.height = viewport.height;
        ctx = canvas.getContext('2d');
        await pdfPage.render({ canvasContext: ctx, viewport }).promise;

        // Paint user-entered AcroForm values onto the raster canvas BEFORE redactions/PNG export!
        const formVals = state.formValues[doc.id] || state.formValues[page.sourcePdfDocId] || {};
        if (Object.keys(formVals).length > 0) {
          try {
            const annots = await pdfPage.getAnnotations();
            for (const w of annots) {
              if (w.subtype !== 'Widget' || !w.fieldName || formVals[w.fieldName] === undefined) continue;
              const val = formVals[w.fieldName];
              const rect = viewport.convertToViewportRectangle(w.rect);
              const rx = Math.min(rect[0], rect[2]), ry = Math.min(rect[1], rect[3]);
              const rw = Math.abs(rect[2] - rect[0]), rh = Math.abs(rect[3] - rect[1]);
              if (w.checkBox) {
                if (val) {
                  ctx.fillStyle = '#111827';
                  ctx.font = `bold ${Math.max(10, Math.round(rh * 0.8))}px Inter, sans-serif`;
                  ctx.fillText('✓', rx + rw * 0.15, ry + rh * 0.82);
                }
              } else if (w.radioButton) {
                const btnVal = w.buttonValue || w.exportValue || 'On';
                if (String(val) === btnVal) {
                  ctx.fillStyle = '#111827';
                  ctx.beginPath();
                  ctx.arc(rx + rw / 2, ry + rh / 2, Math.min(rw, rh) * 0.3, 0, Math.PI * 2);
                  ctx.fill();
                }
              } else {
                const textStr = Array.isArray(val) ? val.join(', ') : String(val);
                if (textStr) {
                  ctx.fillStyle = '#FFFFFF';
                  ctx.fillRect(rx + 1, ry + 1, Math.max(0, rw - 2), Math.max(0, rh - 2));
                  ctx.fillStyle = '#111827';
                  ctx.font = `${Math.max(10, Math.round(Math.min(rh * 0.65, 16 * effScale)))}px Inter, sans-serif`;
                  ctx.fillText(textStr, rx + 4, ry + rh * 0.72, Math.max(10, rw - 8));
                }
              }
            }
          } catch (e) {}
        }
      } else if (page.imageDataUrl) {
        const img = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = rej; el.src = page.imageDataUrl; });
        canvas.width = img.naturalWidth || 900; canvas.height = img.naturalHeight || 1160;
        ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } else if (page.blank && page.blank.w > 0 && page.blank.h > 0) {
        canvas.width = Math.round(page.blank.w * scale); canvas.height = Math.round(page.blank.h * scale);
        ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else if (window.sdpdfRenderHtmlPage && await (async () => {
        // built-in HTML page: draw it as it looks on screen (≈ the same width in points as a PDF page)
        const r = await window.sdpdfRenderHtmlPage(doc, page, pageIndex, scale * 595 / 740).catch(() => null);
        if (!r) return false;
        canvas.width = r.canvas.width; canvas.height = r.canvas.height;
        ctx = canvas.getContext('2d'); ctx.drawImage(r.canvas, 0, 0);
        return true;
      })()) {
        // drawn above
      } else {
        canvas.width = Math.round(612 * scale); canvas.height = Math.round(792 * scale);
        ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#E1251B'; ctx.fillRect(0, 0, canvas.width, 12 * scale);
        ctx.fillStyle = '#111827'; ctx.font = `bold ${Math.round(18 * scale)}px Inter, sans-serif`;
        ctx.fillText(`${doc.name} — Page ${pageIndex + 1}`, 40 * scale, 52 * scale);
        ctx.font = `${Math.round(11 * scale)}px Inter, sans-serif`; ctx.fillStyle = '#334155';
        let nextY = wrapCanvasText(ctx, page.plainText || '', 40 * scale, 88 * scale, canvas.width - 80 * scale, 18 * scale);
        const formEntries = Object.entries(state.formValues[doc.id] || {}).filter(([, v]) => v !== '' && v !== undefined);
        if (pageIndex === 0 && formEntries.length > 0) {
          nextY += 16 * scale; ctx.font = `bold ${Math.round(12 * scale)}px Inter, sans-serif`; ctx.fillStyle = '#1E3A8A';
          ctx.fillText('Filled Form Data:', 40 * scale, nextY); nextY += 18 * scale;
          ctx.font = `${Math.round(11 * scale)}px Inter, sans-serif`;
          formEntries.forEach(([k, v]) => { ctx.fillText(`${k}: ${v}`, 40 * scale, nextY); nextY += 16 * scale; });
        }
      }

      for (const an of (page.annotations || [])) {
        if (an.type === 'highlight') {
          ctx.fillStyle = an.color || 'rgba(253, 224, 71, 0.45)';
          ctx.fillRect((an.x / 100) * canvas.width, (an.y / 100) * canvas.height, (an.w / 100) * canvas.width, (an.h / 100) * canvas.height);
        } else if (an.type === 'redact' && an.applied) {
          ctx.fillStyle = '#000000';
          ctx.fillRect((an.x / 100) * canvas.width, (an.y / 100) * canvas.height, (an.w / 100) * canvas.width, (an.h / 100) * canvas.height);
        } else if (an.type === 'stroke' && an.points && an.points.length > 1) {
          ctx.strokeStyle = an.color || '#E1251B'; ctx.lineWidth = Math.max(2, canvas.width * 0.004);
          ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
          an.points.forEach((pt, idx) => { const px = (pt.x / 100) * canvas.width, py = (pt.y / 100) * canvas.height; if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
          ctx.stroke();
        } else if (an.type === 'text') {
          ctx.fillStyle = '#1D4ED8'; ctx.font = `bold ${Math.round(canvas.width * 0.018)}px Inter, sans-serif`;
          ctx.fillText(an.text || '', (an.x / 100) * canvas.width, (an.y / 100) * canvas.height + 14);
        } else if (an.type === 'sign') {
          if (an.imgUrl) {
            try {
              const sImg = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = an.imgUrl; });
              const drawH = canvas.height * 0.06, drawW = (sImg.width / sImg.height) * drawH;
              ctx.drawImage(sImg, (an.x / 100) * canvas.width, (an.y / 100) * canvas.height, drawW, drawH);
            } catch (e) {}
          } else {
            ctx.fillStyle = '#1E1B4B'; ctx.font = `italic bold ${Math.round(canvas.width * 0.032)}px Georgia, serif`;
            ctx.fillText(an.label || 'Signed', (an.x / 100) * canvas.width, (an.y / 100) * canvas.height + 24);
          }
        }
      }
      return canvas;
    }

    function applyFormValuesToPdfLibDoc(libDoc, formValuesMap) {
      if (!formValuesMap) return;
      try {
        const form = libDoc.getForm();
        for (const f of form.getFields()) {
          const name = f.getName();
          if (formValuesMap[name] === undefined) continue;
          const val = formValuesMap[name], ctor = pdfLibFieldKind(f);
          if (ctor === 'PDFCheckBox') { if (val) f.check(); else f.uncheck(); }
          else if (ctor === 'PDFDropdown') { try { f.select(String(val)); } catch (e) {} }
          else if (ctor === 'PDFOptionList') { try { f.select(Array.isArray(val) ? val.map(String) : [String(val)]); } catch (e) {} }
          else if (ctor === 'PDFRadioGroup') { try { f.select(String(val)); } catch (e) {} }
          else if (ctor === 'PDFTextField') { f.setText(String(val)); }
        }
      } catch (e) {}
    }

    // Add real native PDF /Text Sticky-Note Annotations (full untruncated text, author, timestamp, status)
    function attachNativePdfComments(outPdf, pdfPage, pageComments) {
      if (!pageComments || pageComments.length === 0) return;
      const { width: pw, height: ph } = pdfPage.getSize();
      const annotRefs = [];

      for (const cm of pageComments) {
        const x = Math.min(pw - 24, Math.max(12, (cm.x / 100) * pw));
        const y = Math.min(ph - 24, Math.max(12, ph - (cm.y / 100) * ph));
        const statusPrefix = cm.resolved ? '[Resolved] ' : '';
        const fullBody = `${statusPrefix}${cm.text || ''}\n— ${cm.author || 'User'} (${cm.time || ''})`;
        const annotDict = outPdf.context.obj({
          Type: PDFLib.PDFName.of('Annot'),
          Subtype: PDFLib.PDFName.of('Text'),
          Rect: [x, y, x + 20, y + 20],
          Contents: PDFLib.PDFString.of(fullBody),
          T: PDFLib.PDFString.of(cm.author || 'User'),
          Name: PDFLib.PDFName.of('Comment'),
          C: [1, 0.78, 0.15],
          Open: false
        });
        annotRefs.push(outPdf.context.register(annotDict));
      }

      const existingAnnots = pdfPage.node.lookup(PDFLib.PDFName.of('Annots'));
      if (existingAnnots && typeof existingAnnots.push === 'function') {
        annotRefs.forEach(ref => existingAnnots.push(ref));
      } else {
        pdfPage.node.set(PDFLib.PDFName.of('Annots'), outPdf.context.obj(annotRefs));
      }
    }

    async function buildRealPdfBytes(doc, options = {}) {
      const { compression = 'none' } = options;
      if (!window.PDFLib) throw new Error('PDF export library unavailable');

      const formValuesMap = state.formValues[doc.id] || (doc.sourceFormDocId ? state.formValues[doc.sourceFormDocId] : {}) || {};
      const formEntries = Object.entries(formValuesMap).filter(([, v]) => v !== '' && v !== undefined);
      const hasAnyRedaction = doc.pages.some(p => (p.annotations || []).some(a => a.type === 'redact' && a.applied));

      // Check if all pages belong to the same single binary PDF in strictly increasing order (supports in-place deletion & rotation while keeping 100% of interactive AcroForms!)
      const allFromSameDoc = doc.pages.length > 0 && doc.pages.every(p => p.sourcePdfDocId === doc.id && p.sourcePageNumber);
      const isIncreasingSubset = allFromSameDoc && doc.pages.every((p, idx) => idx === 0 || p.sourcePageNumber > doc.pages[idx - 1].sourcePageNumber);

      let outPdf;
      let usedInPlaceAcroForm = false;

      if (isIncreasingSubset && rawBytesRegistry[doc.id] && !hasAnyRedaction && compression === 'none' && (doc.acroFormFields || []).length > 0) {
        outPdf = await PDFLib.PDFDocument.load(rawBytesRegistry[doc.id], { ignoreEncryption: true });
        applyFormValuesToPdfLibDoc(outPdf, formValuesMap);
        // Delete removed pages in reverse order so remaining interactive AcroForms stay intact!
        const keptSet = new Set(doc.pages.map(p => p.sourcePageNumber - 1));
        for (let idx = outPdf.getPageCount() - 1; idx >= 0; idx--) {
          if (!keptSet.has(idx)) outPdf.removePage(idx);
        }
        usedInPlaceAcroForm = true;
      } else {
        outPdf = await PDFLib.PDFDocument.create();
      }

      const meta = doc.metadata || {};
      if (meta.title !== undefined) outPdf.setTitle(meta.title || '');
      if (meta.author !== undefined) outPdf.setAuthor(meta.author || '');
      if (meta.subject !== undefined) outPdf.setSubject(meta.subject || '');
      if (meta.creator !== undefined) outPdf.setCreator(meta.creator || '');

      const font = await outPdf.embedFont(PDFLib.StandardFonts.Helvetica);
      const boldFont = await outPdf.embedFont(PDFLib.StandardFonts.HelveticaBold);
      const sourceLibCache = {};

      for (let i = 0; i < doc.pages.length; i++) {
        const p = doc.pages[i];
        const hasAppliedRedaction = (p.annotations || []).some(a => a.type === 'redact' && a.applied);
        const forceRaster = compression === 'med' || compression === 'high';

        let pdfPage;
        if (usedInPlaceAcroForm) {
          pdfPage = outPdf.getPage(i);
          if (p.rotation) {
            const existingRot = pdfPage.getRotation().angle || 0;
            pdfPage.setRotation(PDFLib.degrees((existingRot + p.rotation) % 360));
          }
        } else if (hasAppliedRedaction || forceRaster) {
          const scale = compression === 'high' ? 1.0 : compression === 'med' ? 1.3 : 2.0;
          const offCanvas = await renderPageToOffscreenCanvas(doc, p, i, scale);
          const jpgQuality = compression === 'high' ? 0.48 : compression === 'med' ? 0.72 : 0.92;
          const dataUrl = hasAppliedRedaction && !forceRaster ? offCanvas.toDataURL('image/png') : offCanvas.toDataURL('image/jpeg', jpgQuality);
          const img = dataUrl.startsWith('data:image/png') ? await outPdf.embedPng(dataUrl) : await outPdf.embedJpg(dataUrl);
          const ptW = offCanvas.width / scale, ptH = offCanvas.height / scale;
          pdfPage = outPdf.addPage([ptW, ptH]);
          if (p.rotation) pdfPage.setRotation(PDFLib.degrees(p.rotation));
          pdfPage.drawImage(img, { x: 0, y: 0, width: ptW, height: ptH });
          attachNativePdfComments(outPdf, pdfPage, (doc.comments || []).filter(c => c.pageIndex === i));
          continue;
        } else if (p.sourcePdfDocId && rawBytesRegistry[p.sourcePdfDocId]) {
          if (!sourceLibCache[p.sourcePdfDocId]) {
            const srcDoc = await PDFLib.PDFDocument.load(rawBytesRegistry[p.sourcePdfDocId], { ignoreEncryption: true });
            // Preserve both filled AND blank AcroForm appearances when structurally copying pages
            const srcVals = state.formValues[p.sourcePdfDocId];
            if (srcVals && Object.keys(srcVals).length > 0) {
              applyFormValuesToPdfLibDoc(srcDoc, srcVals);
            }
            try {
              const srcForm = srcDoc.getForm();
              if (srcForm.getFields().length > 0) {
                srcForm.flatten();
              }
            } catch (e) {}
            sourceLibCache[p.sourcePdfDocId] = srcDoc;
          }
          const [copied] = await outPdf.copyPages(sourceLibCache[p.sourcePdfDocId], [p.sourcePageNumber - 1]);
          pdfPage = outPdf.addPage(copied);
          if (p.rotation) {
            const existingRot = pdfPage.getRotation().angle || 0;
            pdfPage.setRotation(PDFLib.degrees((existingRot + p.rotation) % 360));
          }
        } else if (p.imageDataUrl) {
          const img = await outPdf.embedPng(p.imageDataUrl);
          pdfPage = outPdf.addPage([img.width, img.height]);
          if (p.rotation) pdfPage.setRotation(PDFLib.degrees(p.rotation));
          pdfPage.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
        } else if (p.blank && p.blank.w > 0 && p.blank.h > 0) {
          // a real empty page, the same size as the page it was added next to
          pdfPage = outPdf.addPage([p.blank.w, p.blank.h]);
          if (p.rotation) pdfPage.setRotation(PDFLib.degrees(p.rotation));
        } else if (window.sdpdfDrawHtmlPageIntoPdf && (pdfPage = await window.sdpdfDrawHtmlPageIntoPdf(outPdf, doc, p, i, font).catch(() => null))) {
          // built-in HTML page saved as it looks on screen (layout + typed form values, text kept searchable)
          if (p.rotation) pdfPage.setRotation(PDFLib.degrees(p.rotation));
        } else {
          pdfPage = outPdf.addPage([595, 842]);
          if (p.rotation) pdfPage.setRotation(PDFLib.degrees(p.rotation));
          pdfPage.drawText(`${doc.name} — Page ${i + 1}`, { x: 48, y: 785, size: 15, font: boldFont, color: PDFLib.rgb(0.88, 0.14, 0.1) });
          const words = (p.plainText || '').split(/\s+/);
          let line = '', y = 748;
          for (const w of words) {
            const test = line ? `${line} ${w}` : w;
            if (test.length > 78) { pdfPage.drawText(line, { x: 48, y, size: 11, font, color: PDFLib.rgb(0.15, 0.18, 0.22) }); line = w; y -= 17; if (y < 150) break; }
            else line = test;
          }
          if (line && y >= 150) { pdfPage.drawText(line, { x: 48, y, size: 11, font, color: PDFLib.rgb(0.15, 0.18, 0.22) }); y -= 24; }
          if (i === 0 && formEntries.length > 0) {
            pdfPage.drawText('Filled Form Fields:', { x: 48, y: Math.max(90, y), size: 12, font: boldFont, color: PDFLib.rgb(0.12, 0.25, 0.65) });
            let fy = Math.max(72, y - 18);
            for (const [k, v] of formEntries) { if (fy < 42) break; pdfPage.drawText(`${k}: ${v}`, { x: 48, y: fy, size: 10.5, font, color: PDFLib.rgb(0.1, 0.12, 0.16) }); fy -= 16; }
          }
        }

        const { width: pw, height: ph } = pdfPage.getSize();
        for (const an of (p.annotations || [])) {
          if (an.type === 'highlight') {
            pdfPage.drawRectangle({ x: (an.x / 100) * pw, y: ph - ((an.y + an.h) / 100) * ph, width: (an.w / 100) * pw, height: (an.h / 100) * ph, color: PDFLib.rgb(0.99, 0.88, 0.28), opacity: 0.4 });
          } else if (an.type === 'text') {
            pdfPage.drawText(an.text || '', { x: (an.x / 100) * pw, y: Math.max(20, ph - (an.y / 100) * ph - 12), size: 11, font: boldFont, color: PDFLib.rgb(0.11, 0.3, 0.85) });
          } else if (an.type === 'sign') {
            if (an.imgUrl && an.imgUrl.startsWith('data:image/png')) {
              try {
                const sImg = await outPdf.embedPng(an.imgUrl);
                const sh = ph * 0.06, sw = (sImg.width / sImg.height) * sh;
                pdfPage.drawImage(sImg, { x: (an.x / 100) * pw, y: Math.max(10, ph - (an.y / 100) * ph - sh), width: sw, height: sh });
              } catch (e) {}
            } else {
              pdfPage.drawText(an.label || 'Signed', { x: (an.x / 100) * pw, y: Math.max(20, ph - (an.y / 100) * ph - 16), size: 16, font: boldFont, color: PDFLib.rgb(0.12, 0.11, 0.3) });
            }
          }
        }

        // Write native PDF /Text comment annotations (untruncated, with author, timestamp & status)
        attachNativePdfComments(outPdf, pdfPage, (doc.comments || []).filter(c => c.pageIndex === i));
      }

      return await outPdf.save({ useObjectStreams: true });
    }

    async function runRealCompression(doc, level) {
      showToast('Compressing PDF bytes...');
      try {
        const origSize = rawBytesRegistry[doc.id] ? rawBytesRegistry[doc.id].byteLength : null;
        let compressedBytes = await buildRealPdfBytes(doc, { compression: level });
        // Extra lossless pass with qpdf (recompresses streams, drops unused resources); kept only if smaller.
        if (window.sdpdfQpdf) {
          try {
            const q = await window.sdpdfQpdf.optimize(compressedBytes);
            if (q && q.byteLength > 8 && q.byteLength < compressedBytes.byteLength) {
              const check = await pdfjsLib.getDocument({ data: q.slice(0) }).promise;
              if (check.numPages === doc.pages.length) compressedBytes = q;
              try { check.destroy(); } catch (e) {}
            }
          } catch (e) { console.warn('qpdf optimize skipped', e); }
        }
        const newSize = compressedBytes.byteLength;
        const baseName = doc.name.replace(/\.pdf$/i, '');
        if (origSize && newSize >= origSize) {
          // Say what actually happened: a raster mode can make a text-only PDF bigger, not smaller.
          const tip = level === 'lossless' ? ' Try Medium or High (turns pages into images).'
            : (level === 'med' ? ' This PDF is mostly text, so turning pages into images would make it bigger. Try High, or keep the original.'
            : ' This PDF is mostly text, so turning pages into images would make it bigger — the original is already the smallest.');
          showToast(`Already as small as it gets (${formatBytes(origSize)}; ${level === 'lossless' ? 'optimized' : 'image version'} would be ${formatBytes(newSize)}).${tip}`, 'info');
          return;
        }
        doc.sizeLabel = formatBytes(newSize);
        triggerDownload(new Blob([compressedBytes], { type: 'application/pdf' }), `${baseName}_compressed.pdf`);
        renderToolPanel();
        showToast(`Downloaded smaller PDF (${origSize ? `${formatBytes(origSize)} → ` : ''}${formatBytes(newSize)})`, 'success');
      } catch (err) {
        showToast(`Compression failed: ${err.message || 'Error rebuilding PDF'}`, 'error');
      }
    }

    async function runExportWorkflow(doc, fmt) {
      const formatLabels = { pdf: 'PDF', docx: 'Word (.docx)', csv: 'CSV', txt: 'Plain Text', png: 'PNG Image', jpg: 'JPEG Image' };
      openModal('Exporting Document', `<div class="py-6 flex flex-col items-center text-center space-y-3"><div class="w-14 h-14 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center animate-pulse"><i data-lucide="file-output" class="w-7 h-7"></i></div><div class="font-bold text-base text-slate-900">Building ${formatLabels[fmt] || fmt.toUpperCase()}</div><div class="text-xs text-slate-500">${escapeHtml(doc.name)} • ${doc.pages.length}p</div></div>`);

      try {
        if (['txt', 'csv', 'docx'].includes(fmt)) {
          await ensureAllTextExtracted(doc);
        }
        const baseName = doc.name.replace(/\.pdf$/i, '');
        const formEntries = Object.entries(state.formValues[doc.id] || {}).filter(([, v]) => v !== '' && v !== undefined);
        const formBlock = formEntries.length ? '\n\n--- Filled Form Fields ---\n' + formEntries.map(([k, v]) => `${k}: ${v}`).join('\n') : '';
        const allText = doc.pages.map((p, i) => `--- Page ${i + 1} ---\n${p.plainText || ''}`).join('\n\n') + formBlock;

        if (fmt === 'txt') {
          triggerDownload(new Blob([allText], { type: 'text/plain;charset=utf-8' }), `${baseName}.txt`);
        } else if (fmt === 'csv') {
          const rows = [['Page', 'Content', 'Comments']];
          doc.pages.forEach((p, i) => {
            const cms = doc.comments.filter(c => c.pageIndex === i).map(c => c.text).join('; ');
            rows.push([i + 1, `"${(p.plainText || '').replace(/"/g, '""')}"`, `"${cms.replace(/"/g, '""')}"`]);
          });
          if (formEntries.length > 0) rows.push(['Form Fields', `"${formEntries.map(([k, v]) => `${k}=${v}`).join('; ').replace(/"/g, '""')}"`, '""']);
          triggerDownload(new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }), `${baseName}.csv`);
        } else if (fmt === 'docx') {
          triggerDownload(buildValidDocxBlob(doc, formEntries), `${baseName}.docx`);
        } else if (fmt === 'png' || fmt === 'jpg') {
          const page = doc.pages[state.currentPage];
          const offCanvas = await renderPageToOffscreenCanvas(doc, page, state.currentPage, 2.0);
          const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
          const blob = await new Promise((res, rej) => offCanvas.toBlob(b => b ? res(b) : rej(new Error('Image encode failed')), mime, 0.92));
          triggerDownload(blob, `${baseName}_page${state.currentPage + 1}.${fmt}`);
        } else {
          const bytes = await buildRealPdfBytes(doc);
          triggerDownload(new Blob([bytes], { type: 'application/pdf' }), `${baseName}_edited.pdf`);
        }
        closeModal();
        showToast(`Downloaded ${baseName} as ${formatLabels[fmt] || fmt}`, 'success');
      } catch (err) {
        closeModal();
        showToast(`Export failed: ${err.message || 'Unable to generate file'}`, 'error');
      }
    }

    function triggerDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function wrapCanvasText(ctx, text, x, y, maxW, lineH) {
      const words = text.split(' '); let line = '';
      for (let i = 0; i < words.length; i++) {
        const test = line + words[i] + ' ';
        if (ctx.measureText(test).width > maxW && i > 0) { ctx.fillText(line, x, y); line = words[i] + ' '; y += lineH; }
        else line = test;
      }
      ctx.fillText(line, x, y);
      return y + lineH;
    }

    // =========================================================================
    // EVENT LISTENERS
    // =========================================================================
    document.getElementById('btn-dismiss-storage-warn').addEventListener('click', () => {
      document.getElementById('storage-warning-banner').classList.add('hidden');
      document.getElementById('storage-warning-banner').classList.remove('flex');
    });
    document.getElementById('btn-ephemeral-badge').addEventListener('click', toggleEphemeralMode);
    document.getElementById('btn-home-ephemeral').addEventListener('click', toggleEphemeralMode);
    document.getElementById('btn-cancel-indexing').addEventListener('click', () => {
      if (activeIndexingController) activeIndexingController.cancelled = true;
      document.getElementById('indexing-bar').classList.add('hidden'); document.getElementById('indexing-bar').classList.remove('flex');
      showToast('Background text indexing cancelled');
    });

    document.getElementById('btn-brand-home').addEventListener('click', () => { state.view = state.view === 'home' ? 'reader' : 'home'; renderAll(); });
    // Android: the phone's own chooser lists FoldFiles, Files and the camera. (Opening a separate
    // picker screen through an intent link did nothing on the Fold, so the normal picker is used.)
    try { if (/[?&]native=1\b/.test(location.search)) { const u = new URL(location.href); u.searchParams.delete('native'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } } catch (e) {}
    function openPdfPicker() { document.getElementById('file-open-input').click(); }
    document.getElementById('btn-open-pdf-top').addEventListener('click', openPdfPicker);
    document.getElementById('btn-home-open').addEventListener('click', openPdfPicker);
    document.getElementById('btn-home-create').addEventListener('click', openCreatePdfModal);

    document.getElementById('file-open-input').addEventListener('change', (e) => { if (e.target.files[0]) handleLocalPdfUpload(e.target.files[0]); e.target.value = ''; });
    document.getElementById('file-merge-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      combineSelection(getActiveDoc()); combinePick.touched = true;
      for (const f of files) {
        const before = new Set(state.docs.map(d => d.id));
        if (f.type.startsWith('image/')) await handleScanImageUpload(f); else await handleLocalPdfUpload(f);
        state.docs.forEach(d => { if (!before.has(d.id)) combinePick.ids.push(d.id); });   // files just added are ticked
      }
      renderToolPanel();
    });
    document.getElementById('file-scan-input').addEventListener('change', (e) => { if (e.target.files[0]) handleScanImageUpload(e.target.files[0]); e.target.value = ''; });

    document.querySelectorAll('[data-home-tool]').forEach(btn => btn.addEventListener('click', () => {
      const t = btn.dataset.homeTool;
      if (t === 'scan') { document.getElementById('file-scan-input').click(); return; }
      state.view = 'reader'; state.activePanel = t; renderAll();
    }));
    document.querySelectorAll('.home-filter-btn').forEach(btn => btn.addEventListener('click', () => { state.homeFilter = btn.dataset.homeFilter; renderHome(); lucide.createIcons(); }));

    document.getElementById('btn-reset-storage').addEventListener('click', async () => {
      try {
        await idbWipeAll();
        Object.keys(rawBytesRegistry).forEach(k => delete rawBytesRegistry[k]);
        Object.keys(pdfJsRegistry).forEach(k => delete pdfJsRegistry[k]);
        Object.keys(pinAttempts).forEach(k => delete pinAttempts[k]);
        state.docs = createInitialDocs(); state.openTabIds = ['doc-welcome', 'doc-invoice', 'doc-form']; state.activeDocId = 'doc-welcome';
        state.formValues = {}; state.savedSignatures = [{ id: 'sig-init-1', type: 'text', label: 'A. Sharma', font: 'Caveat' }]; state.selectedSignatureId = 'sig-init-1';
        renderAll(); showToast('All saved data deleted from this device', 'success');
      } catch (err) {
        showStorageWarning(`Delete failed (${err.message || 'storage error'}). Clear this site's data in browser settings.`);
        showToast('Failed to wipe local storage', 'error');
      }
    });

    document.getElementById('home-search-input').addEventListener('input', (e) => { state.homeSearch = e.target.value; renderHome(); lucide.createIcons(); });
    document.querySelectorAll('.mode-pill').forEach(btn => btn.addEventListener('click', () => { state.activePanel = state.activePanel === btn.dataset.panel ? null : btn.dataset.panel; renderReaderHeader(); renderToolPanel(); renderBottomNav(); }));
    document.getElementById('btn-close-tool-panel').addEventListener('click', () => { state.activePanel = null; renderReaderHeader(); renderToolPanel(); renderBottomNav(); });
    document.querySelectorAll('.left-rail-btn').forEach(btn => btn.addEventListener('click', () => { state.leftDrawer = state.leftDrawer === btn.dataset.leftTab ? null : btn.dataset.leftTab; renderLeftDrawer(); }));
    document.getElementById('btn-close-left-drawer').addEventListener('click', () => { state.leftDrawer = null; renderLeftDrawer(); });

    document.querySelectorAll('.quick-tool-btn').forEach(btn => btn.addEventListener('click', () => {
      state.cursorTool = btn.dataset.cursor;
      if (state.cursorTool === 'sign' && state.savedSignatures.length === 0) openSignaturePadModal();
      renderReaderHeader(); renderQuickTools(); renderPages();
    }));

    document.getElementById('btn-undo-annot').addEventListener('click', () => {
      const doc = getActiveDoc(), page = doc.pages[state.currentPage];
      if (page && page.annotations.length > 0) { page.annotations.pop(); schedulePersist(); renderPages(); showToast('Undid last annotation'); }
      else showToast('Nothing to undo on this page');
    });

    document.getElementById('btn-prev-page').addEventListener('click', () => jumpToPage(state.currentPage - 1));
    document.getElementById('btn-next-page').addEventListener('click', () => jumpToPage(state.currentPage + 1));
    document.getElementById('btn-zoom-in').addEventListener('click', () => { state.zoom = Math.min(1.8, +(state.zoom + 0.15).toFixed(2)); renderReaderHeader(); renderPages(); });
    document.getElementById('btn-zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.55, +(state.zoom - 0.15).toFixed(2)); renderReaderHeader(); renderPages(); });
    document.getElementById('btn-rotate-page').addEventListener('click', () => rotatePage(state.currentPage));
    document.getElementById('btn-download-pdf').addEventListener('click', () => runExportWorkflow(getActiveDoc(), 'pdf'));

    document.getElementById('btn-toggle-search').addEventListener('click', () => {
      if (state.view === 'home') state.view = 'reader';
      const row = document.getElementById('search-bar-row'); row.classList.toggle('hidden'); row.classList.toggle('flex');
      if (!row.classList.contains('hidden')) document.getElementById('search-input').focus();
      renderAll();
    });
    document.getElementById('search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value; state.searchMatchCursor = 0; renderPages();
      if (state.searchMatchedPages.length > 0) jumpToPage(state.searchMatchedPages[0]);
    });
    document.getElementById('btn-search-next').addEventListener('click', () => { if (state.searchMatchedPages.length === 0) return; state.searchMatchCursor = (state.searchMatchCursor + 1) % state.searchMatchedPages.length; jumpToPage(state.searchMatchedPages[state.searchMatchCursor]); });
    document.getElementById('btn-search-prev').addEventListener('click', () => { if (state.searchMatchedPages.length === 0) return; state.searchMatchCursor = (state.searchMatchCursor - 1 + state.searchMatchedPages.length) % state.searchMatchedPages.length; jumpToPage(state.searchMatchedPages[state.searchMatchCursor]); });
    document.getElementById('btn-search-clear').addEventListener('click', () => { state.searchQuery = ''; document.getElementById('search-input').value = ''; document.getElementById('search-count').textContent = '0 matches'; renderPages(); });
    document.getElementById('btn-search-close').addEventListener('click', () => { state.searchQuery = ''; document.getElementById('search-input').value = ''; const row = document.getElementById('search-bar-row'); row.classList.add('hidden'); row.classList.remove('flex'); renderPages(); });

    document.getElementById('btn-read-aloud-top').addEventListener('click', toggleReadAloud);
    document.getElementById('btn-theme-cycle').addEventListener('click', () => {
      const order = ['light', 'sepia', 'dark']; state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
      schedulePersist(); renderAll(); showToast(`Reading theme: ${state.theme.charAt(0).toUpperCase() + state.theme.slice(1)}`);
    });

    document.getElementById('btn-share-top').addEventListener('click', () => {
      const doc = getActiveDoc();
      const baseName = doc.name.replace(/\.pdf$/i, '');
      // Share opens Android's own share sheet (WhatsApp, Gmail, Drive, Nearby Share…) through the
      // Web Share API. The PDF is built as soon as this dialog opens, because Chrome only allows
      // the share sheet within a few seconds of the tap; building it after the tap could miss that.
      const canShareFiles = (() => { try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'x.pdf', { type: 'application/pdf' })] })); } catch (e) { return false; } })();
      let built = null, buildError = null;
      openModal('Export & Share PDF', `<div class="space-y-3 text-xs"><div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-3"><img src="/icons/icon-192.png" alt="PDF" class="w-9 h-9 object-contain" /><div class="min-w-0"><div class="font-bold text-slate-900 truncate">${escapeHtml(doc.name)}</div><div class="text-slate-500">${doc.pages.length}p • ${doc.sizeLabel}</div></div></div>${canShareFiles ? '<button id="btn-share-send" disabled class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold">Preparing to share…</button>' : ''}<button id="btn-share-download" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold">Download PDF Copy</button>${canShareFiles ? '' : '<div class="text-slate-500 text-center">Sharing straight to other apps is not available in this browser. Download the copy, then share it from your Files app.</div>'}</div>`, () => {
        document.getElementById('btn-share-download').addEventListener('click', () => { closeModal(); runExportWorkflow(doc, 'pdf'); });
        const sendBtn = document.getElementById('btn-share-send');
        if (!sendBtn) return;
        buildRealPdfBytes(doc).then((bytes) => {
          built = new File([bytes], `${baseName}.pdf`, { type: 'application/pdf' });
          if (document.body.contains(sendBtn)) { sendBtn.disabled = false; sendBtn.textContent = 'Share PDF (WhatsApp, Gmail…)'; }
        }).catch((err) => {
          buildError = err; console.warn('[SD-PDF share] build failed', err);
          if (document.body.contains(sendBtn)) sendBtn.textContent = 'Could not prepare the PDF';
        });
        sendBtn.addEventListener('click', async () => {
          if (!built) return;
          try {
            await navigator.share({ files: [built], title: built.name });
            closeModal();
          } catch (err) {
            if (err && err.name === 'AbortError') return;   // the person closed the share sheet
            console.warn('[SD-PDF share] share failed', err);
            showToast(`Share did not open (${(err && err.name) || 'error'}). Use Download PDF Copy instead.`, 'error');
          }
        });
      });
    });

    document.getElementById('btn-unlock-doc').addEventListener('click', async () => {
      const doc = getActiveDoc();
      const waitSec = checkPinRateLimit(doc.id);
      if (waitSec > 0) { showToast(`Too many failed attempts. Wait ${waitSec}s.`, 'error'); renderPages(); return; }
      const val = document.getElementById('unlock-passcode-input').value.trim();
      const checkHash = await derivePinHash(val, doc.passcodeSalt || '');
      if (checkHash === doc.passcodeHash) { resetPinFailures(doc.id); state.unlockedDocIds.add(doc.id); document.getElementById('unlock-passcode-input').value = ''; renderPages(); showToast('Document revealed', 'success'); }
      else { recordPinFailure(doc.id); showToast('Incorrect PIN', 'error'); renderPages(); }
    });

    document.querySelectorAll('.bottom-nav-btn').forEach(btn => btn.addEventListener('click', () => {
      const nav = btn.dataset.nav;
      if (nav === 'home') { state.view = 'home'; state.activePanel = null; }
      else if (nav === 'reader') { if (!state.openTabIds.length && state.docs.length) state.openTabIds.push(getActiveDoc().id); state.view = 'reader'; state.activePanel = null; }
      else if (nav === 'tools') { state.view = 'reader'; state.activePanel = state.activePanel === 'all-tools' ? null : 'all-tools'; }
      else if (nav === 'pages') { state.view = 'reader'; state.activePanel = state.activePanel === 'organize' ? null : 'organize'; }
      else if (nav === 'comments') {
        state.view = 'reader'; const doc = getActiveDoc();
        openModal(`Comments (${doc.comments.length})`, `<div class="space-y-3 text-xs"><button id="mob-add-cm-btn" class="w-full py-2 rounded-xl bg-amber-500 text-white font-bold">+ Place Comment on Page</button><div class="space-y-2">${doc.comments.length === 0 ? '<p class="text-slate-400 text-center py-4">No comments yet.</p>' : doc.comments.map(c => `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200"><div class="font-bold text-slate-800">${escapeHtml(c.author)} • Page ${c.pageIndex + 1}</div><p class="text-slate-700 mt-1">${escapeHtml(c.text)}</p></div>`).join('')}</div></div>`, () => {
          document.getElementById('mob-add-cm-btn').addEventListener('click', () => { closeModal(); state.cursorTool = 'comment'; renderAll(); });
        });
      }
      renderAll();
    }));

    document.getElementById('btn-modal-close').addEventListener('click', closeModal);
    document.getElementById('app-modal-backdrop').addEventListener('click', (e) => { if (e.target === document.getElementById('app-modal-backdrop')) closeModal(); });

    // Shared / "Open with" / picked files wait for this, so loading your saved documents can't replace them.
    window.sdpdfBoot = (async function boot() {
      if (window.innerWidth >= 1024) state.activePanel = 'all-tools';
      // Keep the pages hidden until your saved documents are loaded, so the built-in
      // sample never flashes up before the PDF you were reading.
      document.documentElement.classList.add('sdpdf-loading');
      try {
        renderAll();
        await hydrateStateAsync();
        renderAll();
      } finally {
        requestAnimationFrame(() => document.documentElement.classList.remove('sdpdf-loading'));
      }
      // The rest of the saved PDFs: in the background. When a file is arriving from another app,
      // wait until it is open (or a few seconds) so the two don't compete for the PDF engine.
      const startRest = () => setTimeout(loadAllSavedPdfs, 300);
      if (LAUNCHED_WITH_FILE) {
        let started = false; const go = () => { if (!started) { started = true; startRest(); } };
        window.addEventListener('sdpdf:file-opened', go, { once: true }); setTimeout(go, 8000);
      } else startRest();
    })();
