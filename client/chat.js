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

  const DEFAULT_CONTACTS = ['jana', 'youssef', 'youssefahmad', 'shaza'];
  const STATUS_TEXT = { sending: '…', received: '✓', delivered: '✓✓', failed: 'not sent' };
  const RANK = { sending: 0, received: 1, delivered: 2 };

  const $ = id => document.getElementById(id);

  let me = null;          // my username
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

  function startChat(name) {
    me = name;
    localStorage.setItem('pingo-user', me);
    load();
    $('login').hidden = true;
    $('app').hidden = false;

    chat = new ChatClient(me, {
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

  // Remembered on this phone: skip the login screen
  const remembered = localStorage.getItem('pingo-user');
  if (remembered) startChat(remembered);
})();
