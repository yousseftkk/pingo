// Pingo chat page (Youssef Tarek). Message shapes follow docs/protocol-json.md.
//
// The connection, resending and seq rules live in js/transport.js (ChatClient), shared
// by both protocols. This file is the screen: login, contacts, one separate log per
// contact, and the little status marks on messages I sent.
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
  let chat = null;        // ChatClient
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
    } catch (e) { /* storage full or blocked: the chat still works */ }
  }
  function load() {
    try { groups = JSON.parse(localStorage.getItem(key('groups'))) || {}; } catch (e) { groups = {}; }
    try { logs = JSON.parse(localStorage.getItem(key('logs'))) || {}; } catch (e) { logs = {}; }
    try { contacts = JSON.parse(localStorage.getItem(key('contacts'))) || []; } catch (e) { contacts = []; }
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

  function startChat(name) {
    me = name;
    localStorage.setItem('pingo-user', me);
    load();
    $('login').hidden = true;
    $('app').hidden = false;

    chat = new ChatClient(me, {
      onMessage: m => { if (m && m.from) stopTyping(m.from); onIncoming(m); },
      onTyping: onTyping,
      onAck: msg => setStatus(msg.id, 'received'),
      onDelivered: ids => ids.forEach(id => setStatus(id, 'delivered')),   // polling senders (if the poll reply carries them)
      onReject: (msg, reason) => {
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
      if (typingTimers[c] && !groups[c]) {            // they are typing right now: show it instead of the last message
        prev.textContent = 'typing\u2026';
        prev.classList.add('typing');
      } else {
        prev.textContent = last ? (last.from === me ? 'You: ' : (groups[c] ? last.from + ': ' : '')) + last.text : 'No messages yet';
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
    $('info-recv').textContent = log.filter(m => m.from !== me).length;
    $('info-deliv').textContent = log.filter(m => m.from === me && m.status === 'delivered').length;
    $('info-rtt').textContent = speedText(speed.received);
    $('info-e2e').textContent = speedText(speed.delivered);
  }

  function render() { renderContacts(); renderMessages(); renderInfo(); }

  // "typing…" under the chat name (WebSocket only, one-to-one chats only)
  const typingTimers = {};
  function paintTyping() {
    renderContacts();                                           // chat list: "typing…" instead of the last message
    const on = !!(current && !groups[current] && typingTimers[current]);
    $('typing').hidden = !on;                                   // small line under the chat name
    const box = $('messages');
    const old = $('typing-bubble');
    if (old) old.remove();
    if (!on) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    const b = document.createElement('div');                    // three animated dots at the end of the chat
    b.id = 'typing-bubble';
    b.className = 'msg typing';
    b.innerHTML = '<span></span><span></span><span></span>';
    box.appendChild(b);
    if (near) box.scrollTop = box.scrollHeight;
  }
  // (the contact list shows it too: see renderContacts)
  function onTyping(from) {
    clearTimeout(typingTimers[from]);
    typingTimers[from] = setTimeout(() => { delete typingTimers[from]; paintTyping(); }, 3000);   // gone 3 s after the last signal
    paintTyping();
  }
  function stopTyping(from) {
    if (typingTimers[from]) { clearTimeout(typingTimers[from]); delete typingTimers[from]; paintTyping(); }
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
  }

  // ---------- events ----------
  $('login-form').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('username').value.trim().toLowerCase();
    if (name) startChat(name);
  });

  $('send-form').addEventListener('submit', e => {
    e.preventDefault();
    const box = $('text');
    sendText(box.value);
    box.value = '';
  });
  let lastTypingSent = 0;
  $('text').addEventListener('input', () => {
    if (!current || groups[current] || !$('text').value) return;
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
    if (id) chat.joinGroup(id);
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

  // Remembered on this phone: skip the login screen
  const remembered = localStorage.getItem('pingo-user');
  if (remembered) startChat(remembered);
})();
