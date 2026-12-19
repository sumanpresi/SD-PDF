# SD-PDF

A phone-first PDF reader and editor built as an installable web app (PWA), modelled on Adobe Acrobat Reader. Hosted on Vercel.

## Features

**Read**: tabs, thumbnails, bookmarks, the PDF's own outline, find in document, Liquid Mode (text reflowed to fit the screen, with headings, text size, fonts and themes), Read Aloud, light, sepia and dark themes.

**Comment & edit**: highlight, freehand ink, text, native PDF comments, undo, stamps (Approved, Draft, Confidential and others), watermark, page numbers, header and footer.

**Forms & sign**: fill AcroForm fields, **Make Form Fillable** (finds the blanks, boxes, checkboxes and table cells on a printed or scanned form and turns them into real form fields), draw and place signatures, date stamp.

**Pages**: organize (reorder, rotate, delete, blank page), split or extract by range, every N pages, odd or even, insert pages from another PDF, crop margins.

**Create & convert**: combine files, images or camera photos to PDF (with a clean document look), scan to PDF, create from text, export to PDF, DOCX, PNG, JPG, CSV or TXT, compress.

**Scans**: Recognize Text (OCR, 17 languages) and searchable PDF copies.

**Compare & convert text**: Compare PDFs (two open documents, page by page: pages added or removed are matched first, then the words added and removed are shown, with a downloadable report; only text is compared, and pages without text are listed as not compared), PDF to Markdown (headings from text size, lists, simple tables, with a preview that says what was guessed), and Search All Open PDFs (one search over every tab, with page numbers).

**Assistant**: on-device summary, questions answered from the document with page links, key terms. Optional **Smart search** finds answers by meaning with the all-MiniLM-L6-v2 model running on the phone (one-time download, then offline). With your own AI key, long documents send only the passages that match the question.

**Protect**: real PDF passwords with AES-256 (optionally blocking printing, copying or editing), password-protected PDFs are unlocked on opening so every tool works, redact (burned in), remove hidden actions and metadata, privacy PIN cover, RAM-only mode.

**Cloud**: Google Drive. Open any PDF, save a copy to the `SD-PDF` folder, or update the original.

**Settings**: one screen for your Google account (sign in, switch, sign out), AI providers and API keys (Gemini, OpenAI, Claude, OpenRouter, Groq, Mistral, DeepSeek, xAI, Perplexity, Together, or any OpenAI-compatible server) with live model lists and a Test button, display (theme, text size, quick-tools bar), storage and privacy, settings backup, install and updates.

**Galaxy Z Fold & multitasking**: adapts to the cover screen, inner screen, landscape, split screen, pop-up view and Flex mode; page controls always stay on screen; drop PDFs or photos from other apps to open them; press and hold a tab to reorder; two SD-PDF windows stay in sync.

**Tool search**: type what you want in plain words ("make this smaller", "put a password") in All tools.

**App**: install to the home screen, works offline, opens PDFs from Files ("Open with"), receives PDFs and images from Android's Share menu.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | App page: layout and markup, loads the scripts below in order |
| `sd-pdf-core.js` | Core app (viewer, annotations, forms, signing, redaction, organize, export) |
| `sd-pdf-plus.js` | Added tools: Drive, OCR, Liquid Mode, outline, split, insert, crop, watermark, header/footer, stamps, images to PDF, properties, print, assistant, settings |
| `sd-pdf-settings.js` | Settings screen and the AI provider router used by the Assistant; API keys are stored encrypted (AES-GCM, device-only key) |
| `sd-pdf-layout.js` | Fold / split-screen / pop-up layout, drag and drop, tab reordering, multi-window sync |
| `sd-pdf-protect.js`, `sd-pdf-qpdf-worker.js`, `vendor/qpdf/` | Password Protect (AES-256), unlocking encrypted PDFs, extra lossless compression, using qpdf compiled to WebAssembly |
| `sd-pdf-semantic.js`, `sd-pdf-embed-worker.js` | Assistant Smart search: on-device MiniLM meaning vectors (Transformers.js), cached in IndexedDB |
| `sd-pdf-toolsearch.js` | Plain-words tool search in All tools |
| `sd-pdf-formdetect.js` | Make Form Fillable: detects blanks on flat forms and adds real AcroForm fields |
| `sd-pdf-compare.js` | Compare PDFs, PDF to Markdown, Search All Open PDFs (tests: `node tests/compare.test.cjs`, `tests/e2e/compare-tools.cjs`) |
| `sd-pdf-config.js`, `sd-pdf-qtboot.js` | Google client ID; quick-tools placement before first paint (separate files because the page forbids inline scripts) |
| `vendor/tesseract-5.1.1/` | OCR engine served by the app itself (only language data is downloaded) |
| `sw.js` | Offline cache and share target |
| `manifest.webmanifest` | Install, file handler, share target |

## Google Drive setup

SD-PDF has its own Google Cloud project, **SD-PDF** (`sd-pdf-516211`), whose sign-in screen is named "SD-PDF". The OAuth Web client ID is set in `sd-pdf-config.js` (`window.SDPDF_GOOGLE_CLIENT_ID`) and only accepts `https://sd-pdf.vercel.app`. The project is in **Testing**; add any other Google account that should sign in under Google Auth Platform › Audience › Test users.

## Security rules (vercel.json)

The page only runs scripts from SD-PDF itself, Google sign-in (`accounts.google.com/gsi/`) and the
pinned Smart search engine (`cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/`). Inline
`<script>` blocks and `eval` are blocked, so put new code in a `.js` file. Network requests
(AI providers, Drive, OCR language data) are not restricted.
