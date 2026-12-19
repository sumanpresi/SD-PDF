# tesseract.js 5.1.1 (OCR engine), served by SD-PDF itself

Copied unchanged from the npm packages `tesseract.js@5.1.1` (`dist/tesseract.min.js`, `dist/worker.min.js`)
and `tesseract.js-core@5.1.1` (the two LSTM builds SD-PDF uses, OEM 1). Apache-2.0, see the LICENSE files.

They used to be loaded from cdn.jsdelivr.net, which meant code from another server ran inside SD-PDF
with access to open PDFs and stored AI keys. Now only the language data (not code) is downloaded.
The folder name carries the version so the offline cache can keep it across app updates.
