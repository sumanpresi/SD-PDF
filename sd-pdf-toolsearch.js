/* SD-PDF Tool search — type what you want in plain words ("make this smaller", "put a password",
 * "join two PDFs") in All tools, and the best matching tools are shown first.
 * Each tool has a short "intent" text listing the ways people ask for it; the typed words are
 * matched against those texts (word stems, rarer words count more). Works offline, instantly. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // Core tools live in index.html's All tools list; the rest are opened through sdpdfOpenTool.
  const CORE = new Set(['export', 'forms', 'edit', 'create', 'combine', 'organize', 'sign', 'redact', 'read', 'compress', 'protect']);
  const INTENTS = {
    compress: 'compress reduce shrink smaller size file size lighter make smaller too big too large email attach whatsapp upload limit optimize minimize kb mb',
    password: 'password protect lock encrypt encryption secure security aes secret confidential open password set password add password restrict printing copying permissions',
    protect: 'privacy pin cover hide app cover screen ram only mode storage shared device do not store wipe local data',
    combine: 'combine merge join append attach together two pdfs multiple files one pdf bind concatenate add files',
    organize: 'organize rotate turn sideways upside down reorder rearrange move pages order delete remove page blank page duplicate sort pages',
    split: 'split extract take out pull out separate break into parts pages range every pages odd even save some pages cut document',
    insert: 'insert add pages from another pdf pages into this document attach pages',
    crop: 'crop trim margins cut edges white border page size',
    export: 'export convert save as word docx doc text txt csv excel image png jpg jpeg picture photo',
    create: 'create new pdf from text write type a document blank',
    images: 'images photos pictures camera scan to pdf jpg png gallery convert photo picture into pdf',
    ocr: 'ocr recognize text scanned scan searchable copy text from scan image text extract text hindi bengali language read scan',
    forms: 'form fields fill form fillable acroform text box checkbox dropdown radio type into form',
    formdetect: 'detect fields make fillable flat form printed form scanned form add fields automatically find boxes lines checkboxes create form fields',
    sign: 'sign signature fill and sign e-sign esign initials autograph date stamp signing',
    edit: 'edit text edit words fix typo highlight underline strike ink draw pen annotate comment note markup',
    redact: 'redact black out hide blackout remove sensitive information sanitize strip metadata hidden actions javascript clean',
    findredact: 'find and redact redact all every page search redact black out number card number credit card debit card masked xxxx aadhaar pan phone mobile email ifsc account personal details sensitive hide everywhere remove all occurrences',
    read: 'read aloud listen speak voice audio text to speech tts narrate dark theme sepia',
    assistant: 'assistant ai summary summarize summarise ask question chat answer explain key points key terms gpt gemini claude meaning find answer',
    liquid: 'liquid mode reflow fit screen phone mobile readable big text small screen zoom reading view',
    outline: 'outline bookmarks chapters table of contents toc navigation sections headings',
    watermark: 'watermark draft confidential logo background text transparent stamp on every page',
    headerfooter: 'page numbers numbering header footer bates number pages add numbers top bottom',
    stamp: 'stamp approved draft confidential rejected final received reviewed rubber stamp',
    properties: 'properties metadata title author change author change title keywords subject info details',
    print: 'print printer paper hard copy',
    drive: 'google drive cloud open from drive save to drive upload backup sync',
    settings: 'settings preferences account login api key ai provider theme install update google account'
  };

  const STOP = new Set('a an the and or to of in on for with my me i this that it is are be can do how want please pdf file document doc into from some put get'.split(' '));
  function stem(w) {
    if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
    else if (w.length > 4 && w.endsWith('es')) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
    return w;
  }
  const toks = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => !STOP.has(w)).map(stem);

  let index = null;
  function build(tools) {
    const docs = tools.map(t => {
      const words = toks(`${t.name} ${t.desc} ${INTENTS[t.id] || ''}`);
      return { t, set: new Set(words), text: ' ' + words.join(' ') + ' ' };
    });
    const df = {};
    docs.forEach(d => d.set.forEach(w => { df[w] = (df[w] || 0) + 1; }));
    return { docs, df, n: docs.length };
  }
  function rank(query, tools) {
    if (!index || index.n !== tools.length) index = build(tools);
    const q = toks(query); if (!q.length) return [];
    const res = index.docs.map(d => {
      let sc = 0;
      q.forEach(w => {
        const idf = Math.log(1 + index.n / (index.df[w] || 0.5));
        if (d.set.has(w)) sc += idf;
        else if (w.length >= 4) { for (const x of d.set) { if (x.length >= 4 && (x.startsWith(w) || w.startsWith(x))) { sc += idf * 0.6; break; } } }
      });
      // Word pairs in the same order as an intent phrase ("too big", "fill form") count extra
      for (let i = 0; i + 1 < q.length; i++) if (d.text.includes(' ' + q[i] + ' ' + q[i + 1] + ' ')) sc += 1.5;
      return { t: d.t, sc };
    }).filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc);
    if (!res.length) return [];
    const top = res[0].sc;
    return res.filter(x => x.sc >= top * 0.6).slice(0, 3).map(x => x.t);
  }

  function allTools() {
    const core = [
      { id: 'export', name: 'Export a PDF', desc: 'PDF, DOCX, PNG, JPG, CSV', icon: 'file-output', color: 'text-teal-600 bg-teal-50' },
      { id: 'forms', name: 'AcroForm Fields', desc: 'Fill text boxes, checkboxes, lists', icon: 'form-input', color: 'text-blue-600 bg-blue-50' },
      { id: 'edit', name: 'Edit a PDF', desc: 'Text, highlight, ink, comments', icon: 'file-pen-line', color: 'text-pink-600 bg-pink-50' },
      { id: 'create', name: 'Create a PDF', desc: 'Build new PDF from text', icon: 'file-plus-2', color: 'text-acrobat-600 bg-acrobat-50' },
      { id: 'combine', name: 'Combine Files', desc: 'Merge PDFs into one', icon: 'layers', color: 'text-indigo-600 bg-indigo-50' },
      { id: 'organize', name: 'Organize Pages', desc: 'Reorder, rotate, delete', icon: 'layout-grid', color: 'text-emerald-600 bg-emerald-50' },
      { id: 'sign', name: 'Fill & Sign', desc: 'Draw and place signatures', icon: 'pen-tool', color: 'text-purple-600 bg-purple-50' },
      { id: 'redact', name: 'Redact & Sanitize', desc: 'Black out, strip hidden data', icon: 'eraser', color: 'text-rose-600 bg-rose-50' },
      { id: 'read', name: 'Read & Listen', desc: 'Read aloud, themes', icon: 'headphones', color: 'text-sky-600 bg-sky-50' },
      { id: 'compress', name: 'Compress a PDF', desc: 'Make the file smaller', icon: 'minimize-2', color: 'text-amber-600 bg-amber-50' },
      { id: 'protect', name: 'Privacy & Storage', desc: 'RAM-only mode, PIN cover', icon: 'eye-off', color: 'text-violet-600 bg-violet-50' }
    ];
    const plus = window.sdpdfTools ? window.sdpdfTools() : [];
    return core.concat(plus.filter(t => !CORE.has(t.id)));
  }

  function openAny(id) {
    if (CORE.has(id)) {
      if (id === 'create' && typeof openCreatePdfModal === 'function') { openCreatePdfModal(); return; }
      state.view = 'reader'; state.activePanel = id;
      if (typeof renderAll === 'function') renderAll(); else { renderReaderHeader(); renderToolPanel(); }
      return;
    }
    if (window.sdpdfOpenTool) window.sdpdfOpenTool(id);
  }

  function attach() {
    const input = $('tools-filter-input'); if (!input || input.dataset.tsWired) return;
    input.dataset.tsWired = '1';
    input.placeholder = 'Search tools, or say what you want to do…';
    const box = document.createElement('div'); box.id = 'ts-best'; box.className = 'hidden';
    input.parentNode.insertAdjacentElement('afterend', box);
    const draw = () => {
      const q = input.value.trim();
      const best = q.length >= 3 ? rank(q, allTools()) : [];
      if (!best.length) { box.className = 'hidden'; box.innerHTML = ''; return; }
      box.className = 'mt-2 p-2 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1';
      box.innerHTML = '<div class="text-[10px] font-bold uppercase tracking-wider text-amber-700 px-1">Best match</div>';
      best.forEach(t => {
        const b = document.createElement('button'); b.dataset.tsTool = t.id;
        b.className = 'w-full flex items-center gap-3 p-2 rounded-lg hover:bg-white transition text-left';
        b.innerHTML = `<span class="w-8 h-8 rounded-lg ${t.color} flex items-center justify-center shrink-0"><i data-lucide="${t.icon}" class="w-4 h-4"></i></span><div class="min-w-0"><div class="font-semibold text-xs text-slate-900">${t.name}</div><div class="text-[11px] text-slate-500 truncate">${t.desc}</div></div>`;
        b.onclick = () => openAny(t.id);
        box.appendChild(b);
      });
      try { lucide.createIcons(); } catch (e) {}
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const f = box.querySelector('[data-ts-tool]'); if (f) f.click(); } });
  }

  const prev = renderToolPanel;
  renderToolPanel = function () {
    prev.apply(this, arguments);
    if (state.activePanel === 'all-tools') attach();
  };
  window.sdpdfToolSearch = { rank: (q) => rank(q, allTools()).map(t => t.id), openAny };
})();
