// Pingo chat page: login, logout and starting the connection (Youssef Tarek, with Shaza's accounts).
// startChat creates the ChatClient (js/transport.js) and connects the callbacks to the page.

'use strict';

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
        showNotice(/unknown type/.test(reason) ? 'This server does not support leaving groups yet.' : reason, 'Could not leave the group');
        return;
      }
      if (msg.type === 'create_group' || msg.type === 'join_group') { showNotice(reason, msg.type === 'join_group' ? 'Could not join the group' : 'Could not create the group'); return; }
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

// Remembered on this phone: if the saved token is still valid, skip the login screen.
async function resume() {
  const savedToken = localStorage.getItem('pingo-token');
  if (!savedToken) return showLogin();
  try {
    const res = await fetch('/me', { headers: { Authorization: savedToken }, cache: 'no-store' });
    if (res.ok) return startChat((await res.json()).username, savedToken);
    logout('Please log in again.');
  } catch (e) {
    showLogin('Server not reachable.');
  }
}
