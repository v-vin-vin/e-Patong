// ============================================================
// e-Patong — Admin panel: the "Chat" tab
// Loaded AFTER admin.js, so it can use its helpers:
//   $  esc  num  badge  adminApi  emptyHtml  errorHtml  loaders  showToast
//
// WHAT THE ADMIN SEES
//   Left : the list of conversations, in two clear groups
//            👤 Registered users (name + email)   and   🕶️ Guests (Guest #number)
//          with the filter buttons All / Registered / Guests.
//   Right: the open conversation + a reply box.
//
// "REAL TIME": the open conversation is refreshed every 3 seconds, the list
// every 6 seconds, and the red number on the tab every 10 seconds (even while
// you are on another tab). Nothing is refreshed while the browser tab is hidden.
//
// SAFETY: names, emails and message texts come from users, so they are put
// into the page with textContent / esc(), never as raw HTML.
// ============================================================
(function () {
  'use strict';

  const THREAD_POLL_MS  = 3000;
  const LIST_POLL_MS    = 6000;
  const SUMMARY_POLL_MS = 10000;
  const BASE_TITLE      = document.title;

  const chat = {
    filter: 'all',        // all | registered | guest
    q: '',
    activeId: null,       // the open conversation
    lastId: 0,            // newest message id on screen
    seen: new Set(),
    sending: false,
    listBusy: false,
    threadBusy: false,
  };

  const isChatTabOpen = () => !$('panel-chat').classList.contains('hidden');
  const adminVisible  = () => !$('admin-content').classList.contains('hidden');

  // ── small helpers ────────────────────────────────────────────
  function timeLabel(value) {
    const d = new Date(value);
    if (isNaN(d.getTime())) return '';
    const time = d.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
      ? time
      : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) + ' · ' + time;
  }
  const preview = (text) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > 60 ? t.slice(0, 57) + '…' : t;
  };

  // ── 1) the red number on the tab (and the page title) ────────
  async function refreshSummary() {
    if (!adminVisible() || document.hidden) return;
    try {
      const s = await adminApi('/chat/summary');
      const total = s.unread || 0;
      const badgeEl = $('chat-tab-badge');
      badgeEl.textContent = total > 99 ? '99+' : String(total);
      badgeEl.classList.toggle('hidden', total === 0);
      document.title = total > 0 ? `(${total}) ${BASE_TITLE}` : BASE_TITLE;

      // numbers on the filter buttons: "unread" if any, otherwise how many conversations
      const pill = (id, unread, count) => {
        const node = $(id);
        node.textContent = unread > 0 ? String(unread) : (count > 0 ? String(count) : '');
        node.classList.toggle('unread', unread > 0);
      };
      pill('chat-count-registered', s.registered.unread, s.registered.conversations);
      pill('chat-count-guest',      s.guest.unread,      s.guest.conversations);
      pill('chat-count-all',        s.unread,            s.registered.conversations + s.guest.conversations);
    } catch (e) { /* a missed refresh is fine; the next one will catch up */ }
  }

  // ── 2) the list of conversations ─────────────────────────────
  function conversationButton(c) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chat-item' + (c.id === chat.activeId ? ' active' : '');
    btn.dataset.chatOpen = String(c.id);

    const avatar = document.createElement('div');
    avatar.className = 'chat-avatar';
    if (c.type === 'registered' && c.avatar) {
      const img = document.createElement('img');
      img.src = c.avatar; img.alt = ''; img.referrerPolicy = 'no-referrer';
      avatar.appendChild(img);
    } else {
      avatar.textContent = c.type === 'guest' ? '🕶️' : (c.label || '?').charAt(0).toUpperCase();
    }

    const body = document.createElement('div');
    body.className = 'chat-item-body';
    const top = document.createElement('div');
    top.className = 'chat-item-top';
    const name = document.createElement('strong');
    name.textContent = c.label;
    const when = document.createElement('span');
    when.className = 'chat-item-time';
    when.textContent = timeLabel(c.last_message_at);
    top.appendChild(name); top.appendChild(when);

    const sub = document.createElement('div');
    sub.className = 'chat-item-sub';
    sub.textContent = c.type === 'registered' && c.email ? c.email : 'Not signed in';

    const last = document.createElement('div');
    last.className = 'chat-item-last' + (c.unread > 0 ? ' unread' : '');
    last.textContent = (c.last_sender === 'admin' ? 'You: ' : '') + preview(c.last_body);

    body.appendChild(top); body.appendChild(sub); body.appendChild(last);
    btn.appendChild(avatar); btn.appendChild(body);

    if (c.unread > 0) {
      const dot = document.createElement('span');
      dot.className = 'chat-unread';
      dot.textContent = c.unread > 99 ? '99+' : String(c.unread);
      btn.appendChild(dot);
    }
    return btn;
  }

  function groupHeading(icon, text, count) {
    const h = document.createElement('div');
    h.className = 'chat-group';
    h.textContent = `${icon} ${text} (${count})`;
    return h;
  }

  function renderList(conversations) {
    const box = $('chat-list');
    box.textContent = '';
    if (!conversations.length) {
      box.innerHTML = emptyHtml(chat.q ? 'Nobody matches your search.' : 'No conversations yet.');
      return;
    }
    // Separate the two kinds, each with its own heading
    const registered = conversations.filter((c) => c.type === 'registered');
    const guests     = conversations.filter((c) => c.type === 'guest');
    if (registered.length) {
      box.appendChild(groupHeading('👤', 'Registered users', registered.length));
      registered.forEach((c) => box.appendChild(conversationButton(c)));
    }
    if (guests.length) {
      box.appendChild(groupHeading('🕶️', 'Guests', guests.length));
      guests.forEach((c) => box.appendChild(conversationButton(c)));
    }
  }

  async function loadList(showSpinner) {
    if (chat.listBusy) return;
    chat.listBusy = true;
    const box = $('chat-list');
    if (showSpinner) box.innerHTML = loadingHtml();
    try {
      const params = new URLSearchParams({ type: chat.filter });
      if (chat.q) params.set('q', chat.q);
      const data = await adminApi(`/chat/conversations?${params}`);
      renderList(data.conversations);
    } catch (e) {
      if (showSpinner) box.innerHTML = errorHtml(e.message);
    } finally {
      chat.listBusy = false;
    }
  }

  // ── 3) one open conversation ─────────────────────────────────
  function appendMessage(m) {
    if (chat.seen.has(m.id)) return false;
    chat.seen.add(m.id);
    if (m.id > chat.lastId) chat.lastId = m.id;

    const row = document.createElement('div');
    row.className = 'chat-msg ' + (m.sender === 'admin' ? 'chat-msg-admin' : 'chat-msg-user');
    const bubble = document.createElement('div');
    bubble.className = 'chat-msg-bubble';
    bubble.textContent = m.body;                       // textContent: never HTML
    const meta = document.createElement('div');
    meta.className = 'chat-msg-meta';
    meta.textContent = timeLabel(m.created_at);
    row.appendChild(bubble); row.appendChild(meta);
    $('chat-thread-messages').appendChild(row);
    return true;
  }

  function scrollThread(force) {
    const box = $('chat-thread-messages');
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (force || nearBottom) box.scrollTop = box.scrollHeight;
  }

  function showThreadError(message) {
    const box = $('chat-thread-error');
    box.textContent = message || '';
    box.classList.toggle('hidden', !message);
  }

  function renderThreadHead(conv) {
    const who = $('chat-thread-who');
    who.textContent = '';
    const name = document.createElement('strong');
    name.textContent = conv.label;
    who.appendChild(name);
    who.appendChild(document.createTextNode(' '));
    const kind = document.createElement('span');
    kind.className = 'badge ' + (conv.type === 'guest' ? 'badge-orange' : 'badge-green');
    kind.textContent = conv.type === 'guest' ? '🕶️ Guest' : '👤 Registered';
    who.appendChild(kind);
    const sub = document.createElement('div');
    sub.className = 'text-sm cell-muted';
    sub.textContent = conv.type === 'registered'
      ? `${conv.email || ''} · chatting since ${formatDate(conv.created_at)}`
      : `Not signed in · chatting since ${formatDate(conv.created_at)}`;
    who.appendChild(sub);
  }

  async function openConversation(id) {
    chat.activeId = id;
    chat.lastId = 0;
    chat.seen = new Set();
    $('chat-placeholder').classList.add('hidden');
    $('chat-thread').classList.remove('hidden');
    $('chat-layout').classList.add('thread-open');         // phones: show the thread instead of the list
    $('chat-thread-messages').textContent = '';
    $('chat-thread-who').textContent = 'Loading…';
    showThreadError('');
    try {
      const data = await adminApi(`/chat/conversations/${id}/messages`);
      if (chat.activeId !== id) return;                    // the admin already clicked another one
      renderThreadHead(data.conversation);
      data.messages.forEach(appendMessage);
      scrollThread(true);
      $('chat-reply-input').focus();
    } catch (e) {
      showThreadError(e.message);
    }
    loadList(false);                                       // the unread dot disappears
    refreshSummary();
  }

  async function pollThread() {
    if (!chat.activeId || chat.threadBusy) return;
    chat.threadBusy = true;
    const id = chat.activeId;
    try {
      const data = await adminApi(`/chat/conversations/${id}/messages?after=${chat.lastId}`);
      if (chat.activeId !== id) return;
      let added = false;
      data.messages.forEach((m) => { if (appendMessage(m)) added = true; });
      if (added) { scrollThread(false); refreshSummary(); }
    } catch (e) { /* try again on the next tick */ }
    finally { chat.threadBusy = false; }
  }

  async function sendReply() {
    if (chat.sending || !chat.activeId) return;
    const input = $('chat-reply-input');
    const text = input.value.trim();
    if (!text) return;
    chat.sending = true;
    $('chat-reply-send').disabled = true;
    showThreadError('');
    try {
      const data = await adminApi(`/chat/conversations/${chat.activeId}/messages`, {
        method: 'POST', body: { body: text },
      });
      input.value = '';
      appendMessage(data.message);
      scrollThread(true);
      loadList(false);
    } catch (e) {
      showThreadError(e.message);
    } finally {
      chat.sending = false;
      $('chat-reply-send').disabled = false;
      input.focus();
    }
  }

  // ── 4) wiring ────────────────────────────────────────────────
  function setFilter(filter) {
    chat.filter = filter;
    document.querySelectorAll('[data-chat-filter]').forEach((b) =>
      b.classList.toggle('active', b.dataset.chatFilter === filter));
    loadList(true);
  }

  // The "Chat" tab was opened (admin.js calls this through the loaders list)
  loaders.chat = () => {
    loadList(true);
    refreshSummary();
    if (chat.activeId) pollThread();
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('chat-filters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-chat-filter]');
      if (b) setFilter(b.dataset.chatFilter);
    });

    $('chat-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-chat-open]');
      if (!b) return;
      openConversation(Number(b.dataset.chatOpen));
    });

    $('chat-search').addEventListener('submit', (e) => {
      e.preventDefault();
      chat.q = e.target.querySelector('input').value.trim();
      loadList(true);
    });

    $('chat-back').addEventListener('click', () => {         // phones only: back to the list
      chat.activeId = null;
      $('chat-layout').classList.remove('thread-open');
      $('chat-thread').classList.add('hidden');
      $('chat-placeholder').classList.remove('hidden');
      loadList(false);
    });

    $('chat-reply').addEventListener('submit', (e) => { e.preventDefault(); sendReply(); });
    $('chat-reply-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendReply(); }
    });

    // Timers. They do nothing while the tab is hidden or the admin check has not passed.
    setInterval(() => { if (isChatTabOpen() && adminVisible() && !document.hidden) pollThread(); }, THREAD_POLL_MS);
    setInterval(() => { if (isChatTabOpen() && adminVisible() && !document.hidden) loadList(false); }, LIST_POLL_MS);
    setInterval(refreshSummary, SUMMARY_POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSummary(); });
    setTimeout(refreshSummary, 1500);                        // first number soon after the page opens
  });
})();
