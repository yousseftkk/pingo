// Pingo chat page: the "typing..." hint (Youssef Tarek). WebSocket only, see docs/protocol-json.md.

'use strict';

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
