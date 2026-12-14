/* SD-PDF accessibility helper.
 * Many toolbar buttons show only an icon. Screen readers (TalkBack) would announce them as just
 * "button". This gives every icon-only button a spoken name: its tooltip (title) if it has one,
 * otherwise a name based on its icon. It also hides decorative icons from screen readers and
 * keeps doing this for buttons that appear later (panels, menus, page lists).
 */
(function () {
  'use strict';
  const ICON_NAMES = {
    x: 'Close', 'x-circle': 'Close', search: 'Search', star: 'Star', 'trash-2': 'Delete', trash: 'Delete',
    'rotate-cw': 'Rotate', 'rotate-ccw': 'Rotate left', 'arrow-up': 'Move up', 'arrow-down': 'Move down',
    'chevron-up': 'Previous', 'chevron-down': 'Next', 'chevron-left': 'Back', 'chevron-right': 'Forward',
    'arrow-left': 'Back', plus: 'Add', minus: 'Remove', menu: 'Menu', 'more-vertical': 'More options',
    'more-horizontal': 'More options', settings: 'Settings', download: 'Download', share: 'Share',
    'share-2': 'Share', copy: 'Copy', check: 'Done', 'undo-2': 'Undo', 'redo-2': 'Redo', undo: 'Undo',
    redo: 'Redo', 'volume-2': 'Read aloud', pause: 'Pause', play: 'Play', square: 'Stop', save: 'Save',
    'folder-open': 'Open', upload: 'Upload', 'external-link': 'Open in new window', eye: 'Show',
    'eye-off': 'Hide', lock: 'Lock', unlock: 'Unlock', 'zoom-in': 'Zoom in', 'zoom-out': 'Zoom out',
    maximize: 'Full screen', 'maximize-2': 'Full screen', 'minimize-2': 'Exit full screen', edit: 'Edit',
    pencil: 'Draw', 'pen-tool': 'Signature', type: 'Text', highlighter: 'Highlight', eraser: 'Redact',
    bookmark: 'Bookmark', files: 'Pages', 'sun-moon': 'Reading theme', info: 'Information',
    'help-circle': 'Help', 'refresh-cw': 'Refresh', home: 'Home', 'log-out': 'Sign out', mic: 'Voice input'
  };

  function iconName(btn) {
    const el = btn.querySelector('[data-lucide], svg[class*="lucide-"]');
    if (!el) return '';
    let n = el.getAttribute('data-lucide') || '';
    if (!n) { const m = (el.getAttribute('class') || '').match(/lucide-([a-z0-9-]+)/); n = m ? m[1] : ''; }
    return n;
  }

  function label(btn) {
    if (btn.hasAttribute('aria-label') || btn.hasAttribute('aria-labelledby')) return;
    if ((btn.textContent || '').trim()) return;
    const title = (btn.getAttribute('title') || '').trim();
    let name = title;
    if (!name) {
      const n = iconName(btn);
      name = ICON_NAMES[n] || (n ? n.replace(/-\d+$/, '').replace(/-/g, ' ').replace(/^./, c => c.toUpperCase()) : '');
    }
    if (!name && btn.dataset && btn.dataset.inkColor) name = 'Ink colour ' + btn.dataset.inkColor;
    if (name) btn.setAttribute('aria-label', name);
  }

  function hideIcons(root) {
    root.querySelectorAll('svg.lucide:not([aria-hidden]), i[data-lucide]:not([aria-hidden])').forEach(i => i.setAttribute('aria-hidden', 'true'));
  }

  function sweep(root) {
    try {
      if (!root || !root.querySelectorAll) return;
      if (root.matches && root.matches('button, [role="button"]')) label(root);
      root.querySelectorAll('button, [role="button"]').forEach(label);
      hideIcons(root);
    } catch (e) { /* never let accessibility labelling break the app */ }
  }

  let queued = false;
  const pending = new Set();
  function flush() {
    queued = false;
    pending.forEach(sweep); pending.clear();
  }

  function start() {
    sweep(document.body);
    new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'childList') m.addedNodes.forEach(n => { if (n.nodeType === 1) pending.add(n); });
        else if (m.target && m.target.nodeType === 1) pending.add(m.target.closest('button') || m.target);
      }
      if (!queued && pending.size) { queued = true; setTimeout(flush, 120); }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
