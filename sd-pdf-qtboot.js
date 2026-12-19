/* Runs where it is included, before the first paint (kept out of index.html so the page can forbid inline scripts). */
/* Put the quick tools where they belong before the first paint: docked in the left column,
   or at the spot they were dragged to. (sd-pdf-layout.js takes over once it loads.) */
(function () { try {
  var b = document.getElementById('floating-quick-tools'), h = document.documentElement;
  if (localStorage.getItem('sdpdf.qtDock') === '1' && matchMedia('(min-width: 768px)').matches) {
    var rail = document.querySelector('#view-reader > aside');
    if (rail) { var sep = document.createElement('div'); sep.id = 'qt-dock-sep'; rail.appendChild(sep); rail.appendChild(b); h.classList.add('qt-docked'); }
  } else {
    var p = JSON.parse(localStorage.getItem('sdpdf.qtPos') || 'null');
    if (p && isFinite(p.x) && isFinite(p.y)) { b.style.setProperty('left', p.x + 'px', 'important'); b.style.setProperty('top', p.y + 'px', 'important'); }
  }
} catch (e) {} })();
