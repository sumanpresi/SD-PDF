// Fallback for "Share to SD-PDF" when the app's offline helper (service worker) is not running
// yet, e.g. the very first time the app is opened from WhatsApp. Normally sw.js answers
// POST /share-target itself and this never runs. Without it the phone showed an error page.
// The file cannot be kept here, so the app opens and asks to share it once more.
module.exports = (req, res) => {
  res.statusCode = 303;
  res.setHeader('Location', '/?shared=retry');
  res.setHeader('Cache-Control', 'no-store');
  res.end();
};
