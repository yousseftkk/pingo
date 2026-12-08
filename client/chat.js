// Pingo chat UI. Message shapes follow docs/protocol-json.md

const me = 'youssef';                       // later: the logged-in username
const contacts = [
  { id: 'jana',     name: 'Jana',          type: 'private' },
  { id: 'youssefa', name: 'Youssef Ahmad', type: 'private' },
  { id: 'shaza',    name: 'Shaza',         type: 'private' },
  { id: 'g-1',      name: 'Networks team', type: 'group' },
];

const logs = {};          // contact id -> array of messages (one separate log per chat)
const unread = {};        // contact id -> number of unread messages
const seen = new Set();   // message ids already shown (duplicate check)
const statuses = {};      // message id -> 'sending' | 'received' | 'delivered' | 'failed' (local only, never sent)
const pending = new Map();// message id -> { msg, tries, timer } for messages waiting for an ack
const RESEND_MS = 3000;   // resend if no ack after 3 seconds
const MAX_TRIES = 5;
let current = null;       // id of the open chat
let counter = 0;
let lastSeq = 0;          // last seq accepted from the server (server-sent messages carry seq)

contacts.forEach(c => { logs[c.id] = []; unread[c.id] = 0; });

const $ = id => document.getElementById(id);

// ---------- sending ----------
function sendToServer(msg) {
  // TODO: replace with the real connection (socket.emit('message', msg)) once the server runs
  console.log('would send:', JSON.stringify(msg));
}

function sendMessage(text) {
  if (!current || text.length === 0) return;
  const contact = contacts.find(c => c.id === current);
  counter += 1;
  const id = me + '-' + Date.now() + '-' + counter;
  const msg = contact.type === 'group'
    ? { type: 'group_message', id, from: me, groupId: contact.id, text, time: Date.now() }
    : { type: 'message', id, from: me, to: contact.id, text, time: Date.now() };
  store(contact.id, msg);
  statuses[id] = 'sending';
  sendToServer(msg);
  track(msg);
  render();
}

// Resend the same message (same id) until an ack arrives
function track(msg) {
  const entry = { msg: msg, tries: 1, timer: null };
  entry.timer = setInterval(() => {
    if (entry.tries >= MAX_TRIES) {
      clearInterval(entry.timer);
      pending.delete(msg.id);
      statuses[msg.id] = 'failed';
      render();
      return;
    }
    entry.tries += 1;
    sendToServer(msg);     // same id, so the server ignores it if it already has it
  }, RESEND_MS);
  pending.set(msg.id, entry);
}

function handleAck(ack) {
  const entry = pending.get(ack.id);
  if (entry) { clearInterval(entry.timer); pending.delete(ack.id); }
  if (statuses[ack.id] === 'delivered') return;   // never go backwards
  statuses[ack.id] = ack.status;
  render();
}

// ---------- receiving ----------
function receive(msg) {
  if (msg.type === 'ack') { handleAck(msg); return; }
  if (msg.type !== 'message' && msg.type !== 'group_message') return;

  // Seq rules: accept only lastSeq + 1; a repeat or a gap is not stored
  if (typeof msg.seq === 'number') {
    if (msg.seq === lastSeq + 1) {
      lastSeq = msg.seq;
    } else {
      // repeat (seq <= lastSeq) or gap (reconnect sync will fill it later): just re-confirm
      sendToServer({ type: 'ack', id: msg.id, status: 'delivered', seq: lastSeq });
      return;
    }
  }
  // Confirm delivery. Cumulative: seq is our new lastSeq
  const confirm = { type: 'ack', id: msg.id, status: 'delivered' };
  if (typeof msg.seq === 'number') confirm.seq = lastSeq;
  sendToServer(confirm);

  if (seen.has(msg.id)) return;                       // ignore repeats
  const key = msg.type === 'message' ? msg.from : msg.groupId;
  if (!logs[key]) return;
  store(key, msg);
  if (key !== current) unread[key] += 1;
  render();
}

function store(key, msg) {
  seen.add(msg.id);
  logs[key].push(msg);
}

// ---------- drawing ----------
const STATUS_TEXT = { sending: '…', received: '✓', delivered: '✓✓', failed: 'not sent' };

function renderContacts() {
  const list = $('contact-list');
  list.innerHTML = '';
  contacts.forEach(c => {
    const li = document.createElement('li');
    if (c.id === current) li.className = 'active';
    const name = document.createElement('span');
    name.textContent = c.name + (c.type === 'group' ? ' (group)' : '');
    li.appendChild(name);
    if (unread[c.id] > 0) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = unread[c.id];
      li.appendChild(b);
    }
    li.onclick = () => openChat(c.id);
    list.appendChild(li);
  });
}

function renderMessages() {
  const box = $('messages');
  box.innerHTML = '';
  if (!current) return;
  logs[current].forEach(m => {
    const div = document.createElement('div');
    div.className = 'msg' + (m.from === me ? ' mine' : '');
    if (m.from !== me && m.type === 'group_message') {
      const who = document.createElement('div');
      who.className = 'who';
      who.textContent = m.from;
      div.appendChild(who);
    }
    const body = document.createElement('div');
    body.textContent = m.text;                  // textContent: shown exactly as typed
    div.appendChild(body);
    const t = document.createElement('div');
    t.className = 'time';
    let label = new Date(m.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (m.from === me && statuses[m.id]) label += '  ' + STATUS_TEXT[statuses[m.id]];
    t.textContent = label;
    div.appendChild(t);
    box.appendChild(div);
  });
  box.scrollTop = box.scrollHeight;
}

function render() { renderContacts(); renderMessages(); }

function openChat(id) {
  current = id;
  unread[id] = 0;
  $('chat-title').textContent = contacts.find(c => c.id === id).name;
  $('app').classList.add('in-chat');
  render();
}

// ---------- events ----------
$('send-form').addEventListener('submit', e => {
  e.preventDefault();
  const box = $('text');
  sendMessage(box.value);
  box.value = '';
});
$('text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {       // Enter sends, Shift+Enter = new line
    e.preventDefault();
    $('send-form').requestSubmit();
  }
});
$('back').onclick = () => { current = null; $('app').classList.remove('in-chat'); render(); };

// ---------- fake incoming messages to test with ----------
receive({ type: 'message', id: 'jana-1-1', from: 'jana', to: me, text: 'Hi, did you push the format?', time: Date.now() });
receive({ type: 'message', id: 'shaza-1-1', from: 'shaza', to: me, text: 'مرحبا', time: Date.now() });
receive({ type: 'group_message', id: 'jana-1-2', from: 'jana', groupId: 'g-1', text: 'Team chat is live', time: Date.now() });
render();
