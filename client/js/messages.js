// Pingo chat page: messages and chats (Youssef Tarek).
// Incoming and outgoing messages, the status marks (sending, ✓, ✓✓), group join/leave lines,
// and opening or leaving a chat.

'use strict';

function setStatus(id, status) {
  const m = findMessage(id);
  if (!m || m.from !== me) return;
  if ((RANK[status] || 0) <= (RANK[m.status] || 0) && m.status !== 'failed') return; // never go backwards
  if (sentAt[id] && speed[status]) speed[status].push(Date.now() - sentAt[id]);
  m.status = status;
  save();
  render();
}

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
    if (!(m.members || []).includes(me)) { removeGroup(m.groupId); return; }   // the list no longer has me: I left (maybe on another device)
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
