// ============================================================
// e-Patong — Chat widget (guests AND registered users -> admin)
//
// ONE script tag per page is all it needs:
//     <script src="../js/chat.js"></script>        (pages)
//     <script src="./js/chat.js"></script>         (index.html)
// It loads its own stylesheet (css/chat.css), finds out by itself whether
// the visitor is signed in, and adds a floating "Chat with admin" button.
// It does NOT depend on api.js / auth.js, so it works on every page.
//
// WHO IS WHO
//   Signed in -> the chat belongs to the account.
//   Guest     -> the server gives a secret token on the first message. We keep
//                it in localStorage and send it back in the X-Chat-Token header.
//                The admin sees the guest as "Guest #<number>".
//   A guest who signs in later keeps the old messages (the server attaches the
//   guest conversation to the account the first time the chat is used).
//
// "REAL TIME": the open chat asks the server for new messages every 3 seconds
// (only while the page is visible). When the chat is closed it only checks the
// unread number every 20 seconds, to show the red badge.
//
// SAFETY: message text is ALWAYS put into the page with textContent, never as
// HTML, so nobody can inject a script through the chat.
// ============================================================
(function () {
  'use strict';
  if (window.__epatongChatLoaded) return;
  window.__epatongChatLoaded = true;

  var TOKEN_KEY    = 'epatong_chat_token';
  var OPEN_POLL_MS = 3000;
  var IDLE_POLL_MS = 20000;
  var MAX_LEN      = 500;

  // Load the stylesheet that sits next to this script (css/chat.css)
  var thisScript = document.currentScript;
  if (thisScript && thisScript.src) {
    var link = document.createElement('link');
    link.rel  = 'stylesheet';
    link.href = thisScript.src.replace(/js\/chat\.js.*$/, 'css/chat.css?v=1');
    document.head.appendChild(link);
  }

  var state = {
    me: null,            // signed-in user (or null = guest)
    open: false,
    lastId: 0,
    seen: {},            // message ids already on screen
    unread: 0,
    sending: false,
    pollTimer: null,
    idleTimer: null,
  };
  var el = {};           // the elements we create

  // ── tiny helpers ─────────────────────────────────────────────
  function getToken()      { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t)     { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) { /* private mode: chat still works until reload */ } }
  function clearToken()    { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} }

  // fetch that gives up after a while (the same idea as api.js) and always sends the cookie + token
  function chatFetch(path, options) {
    options = options || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 8000);
    var headers = Object.assign({}, options.headers || {});
    var token = getToken();
    if (token) headers['X-Chat-Token'] = token;
    return fetch('/api/chat' + path, Object.assign({}, options, {
      credentials: 'include', headers: headers, signal: controller.signal,
    })).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data };
      });
    }).finally(function () { clearTimeout(timer); });
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function timeLabel(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var time = d.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString()
      ? time
      : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) + ' · ' + time;
  }

  // ── build the widget ─────────────────────────────────────────
  function build() {
    el.root = make('div', 'ep-chat');

    el.button = make('button', 'ep-chat-fab');
    el.button.type = 'button';
    el.button.setAttribute('aria-label', 'Chat with the e-Patong admin');
    el.button.title = 'Chat with admin';
    el.button.appendChild(make('span', 'ep-chat-fab-icon', '💬'));
    el.button.appendChild(make('span', 'ep-chat-fab-text', 'Chat with admin'));
    el.badge = make('span', 'ep-chat-badge ep-hidden');
    el.button.appendChild(el.badge);

    el.panel = make('div', 'ep-chat-panel ep-hidden');
    el.panel.setAttribute('role', 'dialog');
    el.panel.setAttribute('aria-label', 'Chat with the e-Patong admin');

    var head = make('div', 'ep-chat-head');
    var titles = make('div', 'ep-chat-titles');
    titles.appendChild(make('div', 'ep-chat-title', '💬 Chat with admin'));
    el.who = make('div', 'ep-chat-who');
    titles.appendChild(el.who);
    el.close = make('button', 'ep-chat-close', '×');
    el.close.type = 'button';
    el.close.setAttribute('aria-label', 'Close chat');
    head.appendChild(titles);
    head.appendChild(el.close);

    el.notice = make('div', 'ep-chat-notice');            // guest notice (filled in render)
    el.list   = make('div', 'ep-chat-messages');
    el.list.setAttribute('aria-live', 'polite');
    el.error  = make('div', 'ep-chat-error ep-hidden');

    el.form  = make('form', 'ep-chat-form');
    el.input = make('textarea', 'ep-chat-input');
    el.input.rows = 1;
    el.input.maxLength = MAX_LEN;
    el.input.placeholder = 'Type your message…';
    el.input.setAttribute('aria-label', 'Your message');
    el.send = make('button', 'ep-chat-send', 'Send');
    el.send.type = 'submit';
    el.form.appendChild(el.input);
    el.form.appendChild(el.send);

    el.panel.appendChild(head);
    el.panel.appendChild(el.notice);
    el.panel.appendChild(el.list);
    el.panel.appendChild(el.error);
    el.panel.appendChild(el.form);

    el.root.appendChild(el.panel);
    el.root.appendChild(el.button);
    document.body.appendChild(el.root);

    el.button.addEventListener('click', function () { state.open ? closePanel() : openPanel(); });
    el.close.addEventListener('click', closePanel);
    el.form.addEventListener('submit', function (e) { e.preventDefault(); sendMessage(); });
    el.input.addEventListener('keydown', function (e) {
      // Enter sends, Shift+Enter makes a new line
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    });
    el.input.addEventListener('input', autosize);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.open) closePanel(); });
  }

  function autosize() {
    el.input.style.height = 'auto';
    el.input.style.height = Math.min(el.input.scrollHeight, 110) + 'px';
  }

  function renderIdentity() {
    el.who.textContent = state.me
      ? 'Signed in as ' + state.me.name
      : "You're chatting as a guest";

    el.notice.textContent = '';
    if (state.me) { el.notice.classList.add('ep-hidden'); return; }
    el.notice.classList.remove('ep-hidden');
    el.notice.appendChild(document.createTextNode('The admin will see you as a guest. '));
    var a = make('a', null, 'Sign in with Google');
    a.href = '/api/auth/google';
    el.notice.appendChild(a);
    el.notice.appendChild(document.createTextNode(' to keep this chat with your account.'));
  }

  function showError(message) {
    el.error.textContent = message || '';
    el.error.classList.toggle('ep-hidden', !message);
  }

  function setUnread(n) {
    state.unread = n;
    el.badge.textContent = n > 99 ? '99+' : String(n);
    el.badge.classList.toggle('ep-hidden', !(n > 0) || state.open);
  }

  // ── messages on screen ───────────────────────────────────────
  function addMessage(m) {
    if (state.seen[m.id]) return false;
    state.seen[m.id] = true;
    if (m.id > state.lastId) state.lastId = m.id;

    var row = make('div', 'ep-msg ' + (m.sender === 'admin' ? 'ep-msg-admin' : 'ep-msg-me'));
    var bubble = make('div', 'ep-msg-bubble');
    bubble.textContent = m.body;                         // textContent: never HTML
    var meta = make('div', 'ep-msg-meta', (m.sender === 'admin' ? 'Admin · ' : '') + timeLabel(m.created_at));
    row.appendChild(bubble);
    row.appendChild(meta);
    el.list.appendChild(row);
    return true;
  }

  function renderEmptyHint() {
    var hint = el.list.querySelector('.ep-chat-empty');
    if (!el.list.querySelector('.ep-msg')) {
      if (!hint) el.list.appendChild(make('div', 'ep-chat-empty',
        '👋 Hi! Ask us anything about scanning, points or rewards. The admin replies when available.'));
    } else if (hint) {
      hint.remove();
    }
  }

  function scrollDown(force) {
    var nearBottom = el.list.scrollHeight - el.list.scrollTop - el.list.clientHeight < 80;
    if (force || nearBottom) el.list.scrollTop = el.list.scrollHeight;
  }

  function handleClaimed(data) {
    // The guest conversation now belongs to the account: the old token is useless.
    if (data && data.claimed) clearToken();
  }

  // ── talking to the server ────────────────────────────────────
  function loadMessages(initial) {
    return chatFetch('/messages?after=' + (initial ? 0 : state.lastId)).then(function (r) {
      if (!r.ok) { if (initial) showError(r.data.error || 'Could not load the chat.'); return; }
      showError('');
      handleClaimed(r.data);
      var added = false;
      (r.data.messages || []).forEach(function (m) { if (addMessage(m)) added = true; });
      renderEmptyHint();
      if (added) scrollDown(initial);
      setUnread(0);
    }).catch(function () { if (initial) showError('Could not reach the server. Check your connection.'); });
  }

  function sendMessage() {
    if (state.sending) return;
    var text = el.input.value.trim();
    if (!text) return;
    state.sending = true;
    el.send.disabled = true;
    showError('');

    chatFetch('/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: text }),
    }).then(function (r) {
      if (!r.ok) { showError(r.data.error || 'Could not send your message.'); return; }
      if (r.data.token) setToken(r.data.token);          // a guest's first message: keep the secret token
      el.input.value = '';
      autosize();
      addMessage(r.data.message);
      renderEmptyHint();
      scrollDown(true);
    }).catch(function () {
      showError('Could not send. Check your connection and try again.');
    }).finally(function () {
      state.sending = false;
      el.send.disabled = false;
      el.input.focus();
    });
  }

  // ── polling ──────────────────────────────────────────────────
  function startOpenPolling() {
    stopOpenPolling();
    state.pollTimer = setInterval(function () {
      if (!document.hidden) loadMessages(false);
    }, OPEN_POLL_MS);
  }
  function stopOpenPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  function checkUnread() {
    if (state.open || document.hidden) return;
    // A guest with no token has no conversation yet: nothing to ask.
    if (!state.me && !getToken()) return;
    chatFetch('/unread').then(function (r) {
      if (!r.ok) return;
      handleClaimed(r.data);
      setUnread(Number(r.data.unread) || 0);
    }).catch(function () { /* offline: try again next time */ });
  }

  function openPanel() {
    state.open = true;
    el.panel.classList.remove('ep-hidden');
    el.button.classList.add('ep-open');
    el.button.setAttribute('aria-expanded', 'true');
    setUnread(0);
    renderIdentity();
    state.seen = {}; state.lastId = 0; el.list.textContent = '';
    loadMessages(true).then(function () { el.input.focus(); });
    startOpenPolling();
  }

  function closePanel() {
    state.open = false;
    el.panel.classList.add('ep-hidden');
    el.button.classList.remove('ep-open');
    el.button.setAttribute('aria-expanded', 'false');
    stopOpenPolling();
    el.button.focus();
  }

  // ── start ────────────────────────────────────────────────────
  function start() {
    // Who is this? (Admins use the Chat tab of the admin panel, so they get no widget.)
    fetch('/api/auth/me', { credentials: 'include', cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .catch(function () { return { user: null }; })
      .then(function (data) {
        state.me = data && data.user ? data.user : null;
        if (state.me && state.me.role === 'admin') return;
        build();
        renderIdentity();
        checkUnread();
        state.idleTimer = setInterval(checkUnread, IDLE_POLL_MS);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) checkUnread(); });
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
