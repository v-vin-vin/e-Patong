// ============================================================
// e-Patong — Admin navigation helpers (loaded AFTER admin.js)
//
//   • remembers where you are:  /admin/#chat opens the Chat section,
//     and refreshing the page keeps you in the same section
//   • phone: the "Menu" button opens/closes the section list, and shows
//     the name of the section you are in
//   • Overview: "Needs your attention" (unread messages) and shortcuts
//
// It uses things from admin.js: $  showTab  loaders  adminApi
// Nothing here changes data. If this file fails to load, the admin panel
// still works (the sidebar buttons are the same buttons as before).
// ============================================================
(function () {
  'use strict';

  const TAB_NAMES = new Set([...document.querySelectorAll('.admin-tab')].map((b) => b.dataset.tab));
  const menuBtn = $('admin-menu-toggle');
  const tabsNav = $('admin-tabs');
  const isPhoneLayout = () => window.matchMedia('(max-width: 900px)').matches;

  function setMenu(open) {
    tabsNav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // The label on the phone's Menu button = the section you are in (without the red number)
  function updateLabel(name) {
    const btn = document.querySelector(`.admin-tab[data-tab="${name}"]`);
    if (!btn) return;
    const label = [...btn.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    $('admin-current').textContent = label || btn.textContent.trim();
  }

  // The section named in the address (e.g. /admin/#chat). admin.js always opens Overview first when it
  // starts; we turn THAT first call into the section from the address, so a link or a refresh lands in the right place.
  let bootTarget = TAB_NAMES.has(location.hash.slice(1)) ? location.hash.slice(1) : null;

  // Wrap showTab: same behavior as before + label, address bar, close the phone menu.
  const originalShowTab = window.showTab;
  window.showTab = function (name) {
    if (bootTarget) { const t = bootTarget; bootTarget = null; if (name === 'overview') name = t; }
    originalShowTab(name);
    updateLabel(name);
    try { history.replaceState(null, '', '#' + name); } catch (e) { /* not important */ }
    if (isPhoneLayout()) {
      setMenu(false);
      $('admin-content').scrollIntoView({ block: 'start' });
    }
  };

  // ── Overview: what needs attention ──
  async function renderAttention() {
    const box = $('attention');
    if (!box) return;
    try {
      const s = await adminApi('/chat/summary');
      const n = s.unread || 0;
      box.innerHTML = '';
      const item = document.createElement('div');
      item.className = 'attention-item ' + (n > 0 ? 'todo' : 'ok');
      const text = document.createElement('span');
      if (n > 0) {
        text.textContent = `💬 ${n} unread message${n > 1 ? 's' : ''}` +
          ` (${s.registered.unread} from users, ${s.guest.unread} from guests)`;
        const go = document.createElement('button');
        go.type = 'button'; go.className = 'btn btn-primary btn-sm'; go.dataset.go = 'chat'; go.textContent = 'Open chat';
        item.append(text, go);
      } else {
        text.textContent = '✅ All caught up. No unread messages.';
        item.append(text);
      }
      box.appendChild(item);
    } catch (e) {
      box.innerHTML = '';                                  // the numbers above still work
    }
  }
  const originalOverview = loaders.overview;
  loaders.overview = async () => { await originalOverview(); renderAttention(); };

  document.addEventListener('DOMContentLoaded', () => {
    menuBtn.addEventListener('click', () => setMenu(!tabsNav.classList.contains('open')));
    document.addEventListener('click', (e) => {            // shortcut buttons and the "Open chat" button
      const go = e.target.closest('[data-go]');
      if (go && TAB_NAMES.has(go.dataset.go)) showTab(go.dataset.go);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
    window.addEventListener('hashchange', () => {          // back/forward buttons
      const name = location.hash.slice(1);
      if (TAB_NAMES.has(name)) showTab(name);
    });

  });
})();
