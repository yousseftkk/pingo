// Pingo chat page: drawing the screen from the state (Youssef Tarek).
// renderContacts = the chat list, renderMessages = the open chat, renderInfo = the details panel.
// Nothing here changes the state; it only reads it and writes to the page.

'use strict';

function fmtMs(ms) { return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'; }
function speedText(list) {
  if (!list.length) return '\u2013';
  const avg = list.reduce((a, b) => a + b, 0) / list.length;
  return fmtMs(list[list.length - 1]) + ' (' + fmtMs(avg) + ')';
}

/** When the chat last had a message (a chat with no messages yet counts as brand new, so it sits on top). */
function lastTime(c) {
  const l = logs[c] || [];
  return l.length ? l[l.length - 1].time || 0 : Infinity;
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
  contacts.slice().sort((a, b) => lastTime(b) - lastTime(a)).forEach(c => {   // newest chat on top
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
