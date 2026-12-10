// Pingo chat page: what the server database knows (Shaza's accounts and history, used by the page).
// Messages from GET /history are merged into the logs by message id, so nothing appears twice.

'use strict';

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
