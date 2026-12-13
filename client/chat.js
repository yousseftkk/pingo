// Pingo chat page: the entry point (Youssef Tarek). Message shapes follow docs/protocol-json.md.
//
// This file wires the buttons and forms to the code in the other page files and starts the
// page. Where things are (all in client/js/, loaded in this order by index.html):
//   transport.js  connection, resending, seq rules, receipts (shared by both protocols)
//   state.js      shared state, saving on this phone
//   avatar.js     round pictures for people and groups
//   render.js     drawing the chat list, the open chat and the details panel
//   typing.js     the "typing..." hint
//   history.js    history from the server database, login/register requests (Shaza's routes)
//   messages.js   incoming and outgoing messages, status marks, group join/leave, opening a chat
//   session.js    login, logout, starting the connection
//
//   sending ... -> "received" (server saved it) -> "delivered" (receiver got it; for a group,
//   every member got it). The UI only ever moves a message forward and ignores repeats.

'use strict';

// Open  /?reset  to clear this phone's saved name, history and message numbers.
// (Needed after the server restarts only if it was started without a database.)
if (new URLSearchParams(location.search).has('reset')) {
  try { localStorage.clear(); } catch (e) { /* ignore */ }
  location.replace(location.pathname);
} else {
  wireEvents();
  resume();
}

function wireEvents() {
  // ---------- events ----------
  // Log in (form submit) or register (second button), then start the chat.
  async function doAuth(kind) {
    const name = $('username').value.trim().toLowerCase();
    const password = $('password').value;
    if (!name || !password) { $('login-error').textContent = 'Enter a username and a password.'; return; }
    $('login-error').textContent = kind === 'register' ? 'Creating account…' : 'Logging in…';
    try {
      if (kind === 'register') await authRequest('register', name, password);
      const d = await authRequest('login', name, password);
      $('password').value = '';
      startChat(d.username, d.token);
    } catch (err) {
      $('login-error').textContent = err.message === 'Failed to fetch' ? 'Server not reachable.' : err.message;
    }
  }
  $('login-form').addEventListener('submit', e => { e.preventDefault(); doAuth('login'); });
  $('register-btn').onclick = () => doAuth('register');
  $('logout').onclick = () => logout();

  $('send-form').addEventListener('submit', e => {
    e.preventDefault();
    const box = $('text');
    sendText(box.value);
    box.value = '';
  });
  let lastTypingSent = 0;
  $('text').addEventListener('input', () => {
    if (!current || !$('text').value) return;
    const now = Date.now();
    if (now - lastTypingSent > 2000) { lastTypingSent = now; chat.typing(current); }   // at most once every 2 s
  });
  $('text').addEventListener('keydown', e => {
    const touch = window.matchMedia('(pointer: coarse)').matches;   // phone / tablet keyboard
    if (e.key === 'Enter' && !e.shiftKey && !touch) {   // laptop: Enter sends, Shift+Enter = new line; phone: Enter = new line, arrow button sends
      e.preventDefault();
      $('send-form').requestSubmit();
    }
  });
  // Light / dark switch (the choice is remembered on this phone)
  function paintThemeButton() {
    $('theme').textContent = document.documentElement.dataset.theme === 'dark' ? '\u2600' : '\u263E';   // sun / moon
  }
  $('theme').onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('pingo-theme', next); } catch (e) {}
    paintThemeButton();
  };
  paintThemeButton();

  // Chat details are optional: open them from the chat header, close with x / Esc / back
  function showInfo(open) { $('app').classList.toggle('show-info', open); renderInfo(); }
  $('info-btn').onclick = () => showInfo(!$('app').classList.contains('show-info'));
  $('chat-avatar').onclick = $('chat-title').onclick = () => { if (current) showInfo(!$('app').classList.contains('show-info')); };
  $('info-close').onclick = () => showInfo(false);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') showInfo(false); });
  $('app').addEventListener('click', e => { if (e.target === $('app')) showInfo(false); });   // tap on the dimmed area (phone)

  $('back').onclick = () => { current = null; $('app').classList.remove('in-chat', 'show-info'); $('info-btn').hidden = true; paintTyping(); render(); };
  $('new-chat').onclick = async e => {
    const v = await showDialog({
      title: 'New chat', ok: 'Open chat', opener: e.currentTarget,
      fields: [{ name: 'user', label: 'Username', placeholder: 'for example jana', lower: true, required: true, errorName: 'a username',
                 suggest: contacts.filter(c => !groups[c] && c !== me) }],
    });
    if (v) {
      const name = v.user.split(',')[0].trim();
      if (name) { addContact(name); save(); openChat(name); }
    }
  };
  $('new-group').onclick = async e => {
    const v = await showDialog({
      title: 'New group', ok: 'Create group', opener: e.currentTarget,
      fields: [
        { name: 'name', label: 'Group name', placeholder: 'for example Group Project', required: true, errorName: 'a group name' },
        { name: 'members', label: 'Members', placeholder: 'usernames, separated by commas', hint: 'You are added automatically.',
          suggest: contacts.filter(c => !groups[c] && c !== me) },
      ],
    });
    if (!v) return;
    const members = v.members.split(',').map(m => m.trim().toLowerCase()).filter(Boolean);
    chat.createGroup(v.name, members);
  };
  $('join-group').onclick = async e => {
    const v = await showDialog({
      title: 'Join a group', ok: 'Join', opener: e.currentTarget,
      fields: [{ name: 'id', label: 'Group ID', placeholder: 'paste the ID from the group details', required: true, errorName: 'a group ID' }],
    });
    if (v) chat.joinGroup(v.id);
  };
  $('info-leave').onclick = async e => {
    const g = current && groups[current];
    if (!g) return;
    const v = await showDialog({
      title: 'Leave "' + g.name + '"?', text: 'You will stop receiving its messages. You can join again with the group ID.',
      ok: 'Leave group', danger: true, opener: e.currentTarget,
    });
    if (!v) return;
    const msg = chat.leaveGroup(current);
    if (msg && msg.id) pendingLeaves[msg.id] = current;
  };
  $('info-copy').onclick = () => {
    const box = $('info-gid');
    box.select();
    try { navigator.clipboard.writeText(box.value); } catch (e) { document.execCommand('copy'); }
    $('info-copy').textContent = 'Copied';
    setTimeout(() => { $('info-copy').textContent = 'Copy'; }, 1500);
  };

  $('protocol').onchange = e => {
    localStorage.setItem('pingo-protocol', e.target.value);
    chat.setProtocol(e.target.value);
    hookSocket();
  };
}
