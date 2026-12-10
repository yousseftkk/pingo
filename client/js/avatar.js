// Pingo chat page: the round picture for a person or a group (Youssef Tarek).

'use strict';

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
