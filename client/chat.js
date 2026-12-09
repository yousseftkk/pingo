// Pingo chat page (Youssef Tarek). Message shapes follow docs/protocol-json.md.
//
// The connection, resending and seq rules live in js/transport.js (ChatClient), shared
// by both protocols. This file is the screen: login, contacts, one separate log per
// contact, and the little status marks on messages I sent.
//
// Login + history (Shaza): the phone logs in with username + password and keeps the
// token the server returns. On login and whenever a chat is opened, the full history
// is loaded from the server's database (GET /history), so a new phone or a cleared
// browser still shows every old message. Merging is by message id: nothing twice.
//
//   sending ... -> "received" ✓ (server saved it) -> "delivered" ✓✓ (receiver got it)
//   A "delivered" ack can arrive more than once (groups: one per member), so the UI
//   only ever moves a message forward and ignores repeats.

(function () {
  'use strict';

  const DEFAULT_CONTACTS = ['jana', 'youssef', 'youssefahmad', 'shaza'];
  const STATUS_TEXT = { sending: '…', received: '✓', delivered: '✓✓', failed: 'not sent' };
  const RANK = { sending: 0, received: 1, delivered: 2 };

  const $ = id => document.getElementById(id);

  let me = null;          // my username
  let token = null;       // login token from the server (Shaza)
  let chat = null;        // ChatClient
  let groups = {};
  let contacts = [];      // usernames (or group ids) I can chat with
  let logs = {};          // contact -> array of { id, from, text, time, status? }
  let unread = {};        // contact -> unread count
  let current = null;     // open chat
  let hookedSocket = null;

  // ---------- saving (so a reload keeps the history: lastSeq is saved by ChatClient) ----------
  const key = what => 'pingo:' + what + ':' + me;
  function save() {
    try {
      localStorage.setItem(key('groups'), JSON.stringify(groups));
      localStorage.setItem(key('logs'), JSON.stringify(logs));
      localStorage.setItem(key('contacts'), JSON.stringify(contacts));
    } catch (e) { /* storage full or blocked: the chat still works */ }
  }
  function load() {
    try {
      groups = JSON.parse(localStorage.getItem(key('groups'))) || {};
    } catch (e) {
      groups = {};
    }
    try { logs = JSON.parse(localStorage.getItem(key('logs'))) || {}; } catch (e) { logs = {}; }
    try { contacts = JSON.parse(localStorage.getItem(key('contacts'))) || []; } catch (e) { contacts = []; }
    // The page was closed while sending: those messages were never confirmed.
    Object.keys(logs).forEach(c => logs[c].forEach(m => { if (m.status === 'sending') m.status = 'failed'; }));
    DEFAULT_CONTACTS.forEach(addContact);
    contacts = contacts.filter(c => c !== me);
    contacts.forEach(c => { if (!logs[c]) logs[c] = []; unread[c] = 0; });
  }

  function addContact(name) {
    if (!name || name === me || contacts.indexOf(name) !== -1) return;
    contacts.push(name);
    if (!logs[name]) logs[name] = [];
    if (unread[name] === undefined) unread[name] = 0;
  }

  // ---------- history from the server database (Shaza) ----------
  /** Which chat log a stored message belongs to. */
  function contactOf(m) {
    if (m.type === 'group_message') return m.groupId;
    return m.from === me ? m.to : m.from;
  }

  /** Add messages from GET /history to the logs; skips ids already shown. */
  function mergeHistory(list) {
    let changed = false;
    const touched = new Set();
    list.forEach(m => {
      if (m.type === 'group_info') {               // groups I belong to
        if (!groups[m.groupId]) { groups[m.groupId] = m; addContact(m.groupId); changed = true; }
        return;
      }
      if (m.type !== 'message' && m.type !== 'group_message') return;
      const contact = contactOf(m);
      if (!contact || contact === me) return;      // messages to myself (latency test)
      addContact(contact);
      if (logs[contact].some(x => x.id === m.id)) return;
      const entry = { id: m.id, from: m.from, text: m.text, time: m.time, group: m.type === 'group_message' };
      if (m.from === me) entry.status = 'received';  // it is in the database, so the server has it
      logs[contact].push(entry);
      touched.add(contact);
      changed = true;
    });
    // History can arrive after live messages: keep each log in time order.
    touched.forEach(c => logs[c].sort((a, b) => a.time - b.time));
    if (changed) { save(); render(); }
  }

  async function loadHistory(contact) {
    try {
      const url = contact ? '/history/' + encodeURIComponent(contact) : '/history';
      const res = await fetch(url, { headers: { Authorization: token }, cache: 'no-store' });
      if (res.status === 401) return logout();
      if (res.ok) mergeHistory(await res.json());
    } catch (e) { /* offline: the saved copy on the phone is still shown */ }
  }

  async function authRequest(kind, username, password) {
    const res = await fetch('/' + kind, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: password }),
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function showLogin(message) {
    $('app').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = message || '';
  }

  function logout(message) {
    if (token) fetch('/logout', { method: 'POST', headers: { Authorization: token } }).catch(() => {});
    if (chat) chat.close();
    chat = null; hookedSocket = null; token = null; me = null; current = null; unread = {};
    localStorage.removeItem('pingo-user');
    localStorage.removeItem('pingo-token');
    showLogin(message);
  }

  // ---------- messages ----------
  function findMessage(id) {
    for (const c of Object.keys(logs)) {
      const m = logs[c].find(x => x.id === id);
      if (m) return m;
    }
    return null;
  }

  function setStatus(id, status) {
    const m = findMessage(id);
    if (!m || m.from !== me) return;
    if ((RANK[status] || 0) <= (RANK[m.status] || 0) && m.status !== 'failed') return; // never go backwards
    m.status = status;
    save();
    render();
  }

  function onIncoming(m) {
    if (m.type === 'group_info') {
      groups[m.groupId] = m;
      addContact(m.groupId);
      save();
      render();
      if (current === m.groupId) openChat(current);
      return;
    }

    if (m.type !== 'message' && m.type !== 'group_message') return;
    // private chat: filed under the sender; group message: under the group id
    const contact = m.type === 'group_message' ? m.groupId : m.from;
    if (!contact || contact === me) return;
    addContact(contact);
    if (logs[contact].some(x => x.id === m.id)) return;     // never show the same message twice
    logs[contact].push({ id: m.id, from: m.from, text: m.text, time: m.time, group: m.type === 'group_message' });
    if (contact !== current) unread[contact] += 1;
    // WebSocket phones tell the sender "delivered" (polling phones confirm with their next poll)
    if (hookedSocket && hookedSocket.connected && typeof m.seq === 'number') {
      hookedSocket.emit('message', { type: 'ack', id: m.id, status: 'delivered', seq: m.seq });
    }
    save();
    render();
  }

  function sendText(text) {
    if (!current || text.length === 0) return;
    const msg = groups[current] ? chat.sendGroup(current, text) : chat.send(current, text);            // same id is re-sent until the server acks
    logs[current].push({ id: msg.id, from: me, text: msg.text, time: msg.time, status: 'sending' });
    save();
    render();
  }

  // ---------- connection ----------
  function hookSocket() {
    const s = chat.transport && chat.transport.socket;
    if (!s || s === hookedSocket) return;
    hookedSocket = s;
    s.on('message', m => {
      if (m && m.type === 'ack' && m.status === 'delivered') setStatus(m.id, 'delivered');
    });
  }

  function startChat(name, loginToken) {
    me = name;
    token = loginToken;
    localStorage.setItem('pingo-user', me);
    localStorage.setItem('pingo-token', token);
    load();
    $('login').hidden = true;
    $('app').hidden = false;
    $('login-error').textContent = '';

    chat = new ChatClient(me, {
      token: token,
      onAuthFail: () => logout('Please log in again.'),
      onMessage: onIncoming,
      onAck: msg => setStatus(msg.id, 'received'),
      onReject: (msg, reason) => {
        if (msg.type === 'create_group' || msg.type === 'join_group') {
          alert(reason);
          return;
        }
        const m = findMessage(msg.id);
        if (m) { m.status = 'failed'; m.reason = reason; save(); render(); }
      },
      onStatus: (status, protocol) => {
        const el = $('status');
        el.textContent = status + ' · ' + protocol;
        el.className = status;
        hookSocket();
      },
    });
    const protocol = localStorage.getItem('pingo-protocol') || 'websocket';
    $('protocol').value = protocol;
    chat.setProtocol(protocol);
    hookSocket();
    render();
    loadHistory();      // every chat I have, from the server database
  }

  // ---------- drawing ----------
  function renderContacts() {
    const list = $('contact-list');
    list.innerHTML = '';
    contacts.forEach(c => {
      const li = document.createElement('li');
      if (c === current) li.className = 'active';
      const name = document.createElement('span');
      name.textContent = groups[c] ? groups[c].name : c;
      li.appendChild(name);
      if (unread[c] > 0) {
        const b = document.createElement('span');
        b.className = 'badge';
        b.textContent = unread[c];
        li.appendChild(b);
      }
      li.onclick = () => openChat(c);
      list.appendChild(li);
    });
  }

  function renderMessages() {
    const box = $('messages');
    box.innerHTML = '';
    if (!current) return;
    logs[current].forEach(m => {
      const div = document.createElement('div');
      div.className = 'msg' + (m.from === me ? ' mine' : '') + (m.status === 'failed' ? ' failed' : '');
      if (m.from !== me && m.group) {
        const who = document.createElement('div');
        who.className = 'who';
        who.textContent = m.from;
        div.appendChild(who);
      }
      const body = document.createElement('div');
      body.textContent = m.text;                    // textContent: shown exactly as typed
      div.appendChild(body);
      const t = document.createElement('div');
      t.className = 'time';
      let label = new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (m.from === me && m.status) label += '  ' + STATUS_TEXT[m.status];
      t.textContent = label;
      div.appendChild(t);
      box.appendChild(div);
    });
    box.scrollTop = box.scrollHeight;
  }

  function render() { renderContacts(); renderMessages(); }

  function openChat(c) {
    current = c;
    unread[c] = 0;
    $('chat-title').textContent = groups[c] ? groups[c].name : c;
    $('app').classList.add('in-chat');
    render();
    loadHistory(c);     // old messages of this chat (Shaza)
  }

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
  $('text').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {         // Enter sends, Shift+Enter = new line
      e.preventDefault();
      $('send-form').requestSubmit();
    }
  });
  $('back').onclick = () => { current = null; $('app').classList.remove('in-chat'); render(); };
  $('new-chat').onclick = () => {
    const name = (prompt('Username to chat with:') || '').trim().toLowerCase();
    if (name) { addContact(name); save(); openChat(name); }
  };
  $('new-group').onclick = () => {
    const name = (prompt('Group name:') || '').trim();
    if (!name) return;

    const input = prompt(
      'Member usernames, separated by commas:',
      DEFAULT_CONTACTS.filter(u => u !== me).join(', ')
    );

    if (input === null) return;

    const members = input.split(',')
      .map(m => m.trim().toLowerCase())
      .filter(Boolean);

    chat.createGroup(name, members);
  };

  $('join-group').onclick = () => {
    const id = (prompt('Enter group ID:') || '').trim();
    if (id) chat.joinGroup(id);
  };

  $('group-details').onclick = () => {
    const group = groups[current];

    if (!group) {
      alert('Select a group first.');
      return;
    }

    prompt(
      'Group: ' + group.name +
      '\nMembers: ' + group.members.join(', ') +
      '\nCopy this group ID:',
      group.groupId
    );
  };

  $('protocol').onchange = e => {
    localStorage.setItem('pingo-protocol', e.target.value);
    chat.setProtocol(e.target.value);
    hookSocket();
  };

  // Remembered on this phone: if the saved token is still valid, skip the login screen.
  (async function resume() {
    const savedToken = localStorage.getItem('pingo-token');
    if (!savedToken) return showLogin();
    try {
      const res = await fetch('/me', { headers: { Authorization: savedToken }, cache: 'no-store' });
      if (res.ok) return startChat((await res.json()).username, savedToken);
      logout('Please log in again.');
    } catch (e) {
      showLogin('Server not reachable.');
    }
  })();
})();
