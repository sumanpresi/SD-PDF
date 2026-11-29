# SD-PDF

A phone-first PDF reader and editor built as an installable web app (PWA), modelled on Adobe Acrobat Reader. Hosted on Vercel.

## Features

**Read**: tabs, thumbnails, bookmarks, the PDF's own outline, find in document, Liquid Mode (text reflowed to fit the screen, with headings, text size, fonts and themes), Read Aloud, light, sepia and dark themes.

**Comment & edit**: highlight, freehand ink, text, native PDF comments, undo, stamps (Approved, Draft, Confidential and others), watermark, page numbers, header and footer.

**Forms & sign**: fill AcroForm fields, draw and place signatures, date stamp.

**Pages**: organize (reorder, rotate, delete, blank page), split or extract by range, every N pages, odd or even, insert pages from another PDF, crop margins.

**Create & convert**: combine files, images or camera photos to PDF (with a clean document look), scan to PDF, create from text, export to PDF, DOCX, PNG, JPG, CSV or TXT, compress.

**Scans**: Recognize Text (OCR, 17 languages) and searchable PDF copies.

**Assistant**: on-device summary, questions answered from the document with page links, key terms. Gemini can be added with your own API key.

**Protect**: redact (burned in), remove hidden actions and metadata, privacy PIN cover, RAM-only mode.

**Cloud**: Google Drive. Open any PDF, save a copy to the `SD-PDF` folder, or update the original.

**Settings**: one screen for your Google account (sign in, switch, sign out), AI providers and API keys (Gemini, OpenAI, Claude, OpenRouter, Groq, Mistral, DeepSeek, xAI, Perplexity, Together, or any OpenAI-compatible server) with live model lists and a Test button, display (theme, text size, quick-tools bar), storage and privacy, settings backup, install and updates.

**Galaxy Z Fold & multitasking**: adapts to the cover screen, inner screen, landscape, split screen, pop-up view and Flex mode; page controls always stay on screen; drop PDFs or photos from other apps to open them; press and hold a tab to reorder; two SD-PDF windows stay in sync.

**App**: install to the home screen, works offline, opens PDFs from Files ("Open with"), receives PDFs and images from Android's Share menu.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Core app (viewer, annotations, forms, signing, redaction, organize, export) |
| `sd-pdf-plus.js` | Added tools: Drive, OCR, Liquid Mode, outline, split, insert, crop, watermark, header/footer, stamps, images to PDF, properties, print, assistant, settings |
| `sd-pdf-settings.js` | Settings screen and the AI provider router used by the Assistant |
| `sd-pdf-layout.js` | Fold / split-screen / pop-up layout, drag and drop, tab reordering, multi-window sync |
| `sw.js` | Offline cache and share target |
| `manifest.webmanifest` | Install, file handler, share target |

## Google Drive setup

SD-PDF has its own Google Cloud project, **SD-PDF** (`sd-pdf-516211`), whose sign-in screen is named "SD-PDF". The OAuth Web client ID is set in `index.html` (`window.SDPDF_GOOGLE_CLIENT_ID`) and only accepts `https://sd-pdf.vercel.app`. The project is in **Testing**; add any other Google account that should sign in under Google Auth Platform › Audience › Test users.
