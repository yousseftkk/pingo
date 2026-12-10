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

  // Open  /?reset  to clear this phone's saved name, history and message numbers.
  // Needed after the server restarts: its mailboxes start again from seq 1, so a phone
  // that remembers an older, higher number would ignore every new message.
  if (new URLSearchParams(location.search).has('reset')) {
    try { localStorage.clear(); } catch (e) { /* ignore */ }
    location.replace(location.pathname);
    return;
  }

  const STATUS_TEXT = { sending: '…', received: '✓', delivered: '✓✓', failed: 'not sent' };
  const RANK = { sending: 0, received: 1, delivered: 2 };

  const $ = id => document.getElementById(id);

  let me = null;          // my username
  let token = null;       // login token from the server (Shaza)
  let chat = null;        // ChatClient
  let leftGroups = {};     // groupId -> true: groups I left (an old group_info must not bring them back)
  const pendingLeaves = {}; // request id -> groupId, until the server acks it
  let groups = {};        // groupId -> { groupId, name, members } (from the server's group_info)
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
      localStorage.setItem(key('left'), JSON.stringify(leftGroups));
    } catch (e) { /* storage full or blocked: the chat still works */ }
  }
  function load() {
    try { groups = JSON.parse(localStorage.getItem(key('groups'))) || {}; } catch (e) { groups = {}; }
    try { logs = JSON.parse(localStorage.getItem(key('logs'))) || {}; } catch (e) { logs = {}; }
    try { contacts = JSON.parse(localStorage.getItem(key('contacts'))) || []; } catch (e) { contacts = []; }
    try { leftGroups = JSON.parse(localStorage.getItem(key('left'))) || {}; } catch (e) { leftGroups = {}; }
    // The page was closed while sending: those messages were never confirmed.
    Object.keys(logs).forEach(c => logs[c].forEach(m => { if (m.status === 'sending') m.status = 'failed'; }));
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
        if (leftGroups[m.groupId]) return;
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

  // Speed numbers for the info panel (this page session only): how long each tick took
  const sentAt = {};
  const speed = { received: [], delivered: [] };
  function fmtMs(ms) { return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'; }
  function speedText(list) {
    if (!list.length) return '\u2013';
    const avg = list.reduce((a, b) => a + b, 0) / list.length;
    return fmtMs(list[list.length - 1]) + ' (' + fmtMs(avg) + ')';
  }

  function setStatus(id, status) {
    const m = findMessage(id);
    if (!m || m.from !== me) return;
    if ((RANK[status] || 0) <= (RANK[m.status] || 0) && m.status !== 'failed') return; // never go backwards
    if (sentAt[id] && speed[status]) speed[status].push(Date.now() - sentAt[id]);
    m.status = status;
    save();
    render();
  }

  // a group's display name (groups are filed under their id)
  function labelOf(c) { return groups[c] ? groups[c].name : c; }

  /** A grey centred line in the group chat. Local to this device (not a protocol message); the id stops repeats. */
  function systemLine(groupId, key, text) {
    const id = 'sys:' + groupId + ':' + key;
    if (logs[groupId].some(x => x.id === id)) return;
    logs[groupId].push({ id, system: true, text, time: Date.now() });
  }
  function nameList(names) {
    const n = names.map(u => (u === me ? 'you' : u));
    return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1];
  }
  /** The server sends the whole member list every time it changes: compare it with what we knew. */
  function noteGroupChange(before, info) {
    const gid = info.groupId, members = info.members || [];
    if (!before) {
      const creator = members[0];                          // the creator is always listed first
      systemLine(gid, 'start', (creator === me ? 'You' : creator) + ' created the group');
      const added = members.slice(1);
      if (added.length) systemLine(gid, 'added', (creator === me ? 'You' : creator) + ' added ' + nameList(added));
      return;
    }
    members.filter(u => !before.members.includes(u)).forEach(u => {
      systemLine(gid, 'join:' + u, (u === me ? 'You' : u) + ' joined the group');
    });
    before.members.filter(u => !members.includes(u)).forEach(u => {
      systemLine(gid, 'left:' + u + ':' + Date.now(), u + ' left the group');   // may leave and join again, so each leave gets its own id
    });
  }

  /** Forget a group on this device (I left it). */
  function removeGroup(gid) {
    leftGroups[gid] = true;
    delete groups[gid];
    delete logs[gid];
    delete unread[gid];
    delete shown[gid];
    contacts = contacts.filter(c => c !== gid);
    if (current === gid) {
      current = null;
      $('app').classList.remove('in-chat', 'show-info');
      $('info-btn').hidden = true;
      $('chat-avatar').hidden = true;
      $('chat-title').textContent = 'Select a chat';
    }
    save();
    render();
  }

  function onIncoming(m) {
    if (m.type === 'group_info') {
      if (leftGroups[m.groupId]) return;                 // I left this group: ignore its updates
      if (groups[m.groupId] && !(m.members || []).includes(me)) { removeGroup(m.groupId); return; }   // removed (e.g. left on another device)
      const before = groups[m.groupId];                 // what we knew about this group (undefined = first time)
      groups[m.groupId] = m;
      addContact(m.groupId);
      noteGroupChange(before, m);                       // "ann created the group", "bob joined the group"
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
    sentAt[msg.id] = Date.now();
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
    $('me-name').textContent = me;
    paintAvatar($('me-avatar'), me, false);
    $('login-error').textContent = '';

    chat = new ChatClient(me, {
      token: token,
      onAuthFail: () => logout('Please log in again.'),
      onMessage: m => { if (m && m.from) stopTyping(m.from, m.type === 'group_message' ? m.groupId : null); onIncoming(m); },
      onTyping: onTyping,
      onAck: msg => {
        if (pendingLeaves[msg.id]) { const gid = pendingLeaves[msg.id]; delete pendingLeaves[msg.id]; removeGroup(gid); return; }   // server confirmed: I left
        setStatus(msg.id, 'received');
      },
      onDelivered: ids => ids.forEach(id => setStatus(id, 'delivered')),   // polling senders (if the poll reply carries them)
      onReject: (msg, reason) => {
        if (msg.type === 'leave_group') {
          delete pendingLeaves[msg.id];
          alert(/unknown type/.test(reason) ? 'This server does not support leaving groups yet.' : reason);
          return;
        }
        if (msg.type === 'create_group' || msg.type === 'join_group') { alert(reason); return; }
        const m = findMessage(msg.id);
        if (m) { m.status = 'failed'; m.reason = reason; save(); render(); }
      },
      onStatus: (status, protocol) => {
        const el = $('status');
        el.textContent = status + ' · ' + protocol;
        el.className = status;
        renderInfo();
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
  // Same name -> same colour, so a contact always looks the same.
  // Groups get a two-people icon instead of a letter.
  const GROUP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11.2a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6zm6.4-.6a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4zM9 13c-2.9 0-6.2 1.5-6.2 3.9V19h12.4v-2.1C15.2 14.5 11.9 13 9 13zm6.4.2c-.4 0-.8 0-1.2.1 1.2.9 2 2 2 3.6V19h5v-2c0-2.2-3-3.8-5.8-3.8z" fill="currentColor"/></svg>';
  function paintAvatar(el, name, isGroup) {
    let n = 0;
    for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) % 360;
    el.style.setProperty('--hue', n);
    el.classList.toggle('group', !!isGroup);
    if (isGroup) el.innerHTML = GROUP_ICON;
    else el.textContent = name.charAt(0).toUpperCase();
  }

  function renderContacts() {
    const list = $('contact-list');
    list.innerHTML = '';
    if (!contacts.length) {
      const hint = document.createElement('li');
      hint.className = 'hint';
      hint.textContent = 'No chats yet. Tap + New chat and type a username.';
      list.appendChild(hint);
    }
    contacts.forEach(c => {
      const li = document.createElement('li');
      if (c === current) li.className = 'active';
      const av = document.createElement('span');
      av.className = 'avatar';
      paintAvatar(av, labelOf(c), !!groups[c]);
      const info = document.createElement('div');
      info.className = 'info';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = labelOf(c);
      const last = (logs[c] || []).slice(-1)[0];
      const prev = document.createElement('span');
      prev.className = 'preview';
      if (typers(c).length) {                          // someone is typing right now: show it instead of the last message
        prev.textContent = typingText(c);
        prev.classList.add('typing');
      } else {
        prev.textContent = last ? (last.system ? '' : (last.from === me ? 'You: ' : (groups[c] ? last.from + ': ' : ''))) + last.text : 'No messages yet';
      }
      info.appendChild(name);
      info.appendChild(prev);
      li.appendChild(av);
      li.appendChild(info);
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

  const shown = {};   // how many messages of each chat were already on screen (only new ones animate)

  function renderMessages() {
    const box = $('messages');
    box.innerHTML = '';
    if (!current) {
      const e = document.createElement('div');
      e.className = 'empty';
      e.innerHTML = '<span class="sonar"></span>';
      e.appendChild(document.createTextNode('Pick someone from the list to start chatting.'));
      box.appendChild(e);
      return;
    }
    if (!logs[current].length) {
      const e = document.createElement('div');
      e.className = 'empty';
      e.innerHTML = '<span class="sonar"></span>';
      e.appendChild(document.createTextNode('No messages yet. Say hi to ' + labelOf(current) + '!'));
      box.appendChild(e);
    }
    const seen = shown[current] === undefined ? logs[current].length : shown[current];
    logs[current].forEach((m, i) => {
      if (m.system) {                                   // "bob joined the group"
        const s = document.createElement('div');
        s.className = 'sys';
        s.textContent = m.text;
        box.appendChild(s);
        return;
      }
      const div = document.createElement('div');
      div.className = (i >= seen ? 'msg pop' : 'msg') + (m.from === me ? ' mine' : '') + (m.status === 'failed' ? ' failed' : '');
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
      t.textContent = new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (m.from === me && m.status) {
        const s = document.createElement('span');
        s.className = 'tick ' + m.status;
        s.textContent = STATUS_TEXT[m.status];
        t.appendChild(s);
      }
      div.appendChild(t);
      box.appendChild(div);
    });
    shown[current] = logs[current].length;
    paintTyping();                                  // keep the typing bubble at the bottom after a re-render
    box.scrollTop = box.scrollHeight;
  }

  function renderInfo() {
    const body = document.querySelector('#info .info-body');
    const empty = document.querySelector('#info .info-empty');
    body.hidden = !current;
    empty.hidden = !!current;
    if (!current) return;
    paintAvatar($('info-avatar'), labelOf(current), !!groups[current]);
    $('info-name').textContent = labelOf(current);
    const g = groups[current];
    $('info-group').hidden = !g;
    if (g) {
      $('info-members').textContent = g.members.join(', ');
      $('info-gid').value = g.groupId;
    }
    $('info-conn').textContent = $('status').textContent;
    const log = logs[current] || [];
    $('info-sent').textContent = log.filter(m => m.from === me).length;
    $('info-recv').textContent = log.filter(m => !m.system && m.from !== me).length;
    $('info-deliv').textContent = log.filter(m => m.from === me && m.status === 'delivered').length;
    $('info-rtt').textContent = speedText(speed.received);
    $('info-e2e').textContent = speedText(speed.delivered);
  }

  function render() { renderContacts(); renderMessages(); renderInfo(); }

  // "typing…" in the chat header, the chat list and as a bubble (WebSocket only).
  // typingTimers[chat] = { username: timeoutId }. A chat is a username, or a group id.
  const typingTimers = {};
  function typers(chat) { return typingTimers[chat] ? Object.keys(typingTimers[chat]) : []; }
  function typingText(chat, short) {
    const who = typers(chat);
    if (!who.length) return '';
    if (!groups[chat]) return 'typing\u2026';
    if (who.length === 1) return who[0] + ' is typing\u2026';
    if (who.length === 2) return who[0] + ' and ' + who[1] + ' are typing\u2026';
    return who.length + ' people are typing\u2026';
  }
  function paintTyping() {
    renderContacts();                                           // chat list: "typing…" instead of the last message
    const on = !!(current && typers(current).length);
    const line = $('typing');
    line.hidden = !on;                                          // small line under the chat name
    if (on) line.textContent = typingText(current);
    const box = $('messages');
    const old = $('typing-bubble');
    if (old) old.remove();
    if (!on) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    const b = document.createElement('div');                    // three animated dots at the end of the chat
    b.id = 'typing-bubble';
    b.className = 'msg typing';
    if (groups[current]) {
      const w = document.createElement('div');
      w.className = 'who';
      w.textContent = typers(current).join(', ');               // textContent: names are never HTML
      b.appendChild(w);
    }
    const dots = document.createElement('div');
    dots.className = 'dots';
    dots.innerHTML = '<span></span><span></span><span></span>';
    b.appendChild(dots);
    box.appendChild(b);
    if (near) box.scrollTop = box.scrollHeight;
  }
  function onTyping(from, group) {
    const chat = group || from;
    if (from === me) return;
    const slot = typingTimers[chat] || (typingTimers[chat] = {});
    clearTimeout(slot[from]);
    slot[from] = setTimeout(() => {                            // gone 3 s after the last signal
      if (typingTimers[chat]) { delete typingTimers[chat][from]; if (!Object.keys(typingTimers[chat]).length) delete typingTimers[chat]; }
      paintTyping();
    }, 3000);
    paintTyping();
  }
  function stopTyping(from, group) {                            // their message arrived: stop showing typing
    const chat = group || from, slot = typingTimers[chat];
    if (!slot || !slot[from]) return;
    clearTimeout(slot[from]);
    delete slot[from];
    if (!Object.keys(slot).length) delete typingTimers[chat];
    paintTyping();
  }

  function openChat(c) {
    current = c;
    unread[c] = 0;
    $('chat-title').textContent = labelOf(c);
    $('chat-avatar').hidden = false;
    $('info-btn').hidden = false;
    paintAvatar($('chat-avatar'), labelOf(c), !!groups[c]);
    $('app').classList.add('in-chat');
    paintTyping();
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
  $('new-chat').onclick = () => {
    const name = (prompt('Username to chat with:') || '').trim().toLowerCase();
    if (name) { addContact(name); save(); openChat(name); }
  };
  $('new-group').onclick = () => {
    const name = (prompt('Group name:') || '').trim();
    if (!name) return;
    const input = prompt('Member usernames, separated by commas:', '');
    if (input === null) return;
    const members = input.split(',').map(m => m.trim().toLowerCase()).filter(Boolean);
    chat.createGroup(name, members);
  };
  $('join-group').onclick = () => {
    const id = (prompt('Enter group ID:') || '').trim();
    if (id) { delete leftGroups[id]; save(); chat.joinGroup(id); }   // joining again undoes "left"
  };
  $('info-leave').onclick = () => {
    const g = current && groups[current];
    if (!g) return;
    if (!confirm('Leave "' + g.name + '"? You will stop receiving its messages.')) return;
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
