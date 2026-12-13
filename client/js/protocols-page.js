/**
 * protocols-page.js — wires the protocol test page together.
 * Messages are shown with textContent (never innerHTML), so any text —
 * Arabic, quotes, <tags>, backslashes, typed "\n" — is shown exactly as sent.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let chat = null;

  /** Add one line to the log. */
  function show(m, mine) {
    const li = document.createElement('li');
    li.className = mine ? 'mine' : 'theirs';
    li.id = 'msg-' + m.id;

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = (mine ? 'to ' + m.to : 'from ' + m.from) +
      ' · ' + new Date(m.time).toLocaleTimeString() + (mine ? ' · sending…' : ' · #' + m.seq);

    const body = document.createElement('div');
    body.className = 'body';
    body.textContent = m.text;

    li.append(meta, body);
    $('log').append(li);
    li.scrollIntoView({ block: 'end' });
    return li;
  }

  function start(user) {
    $('login').hidden = true;
    $('chat').hidden = false;
    $('me-label').textContent = user;
    $('to').value = localStorage.getItem('lastTo') || '';

    chat = new ChatClient(user, {
      onMessage: function (m) {
        if (LatencyTest.handle(m)) return; // test traffic is not shown
        show(m, false);
      },
      onAck: function (m) {
        const li = $('msg-' + m.id);
        if (li) li.querySelector('.meta').textContent =
          li.querySelector('.meta').textContent.replace('sending…', 'sent ✓');
      },
      // ✓✓ (polling): ids of my messages the receiver now has. Repeats are harmless.
      onDelivered: function (ids) {
        for (const id of ids) {
          const li = $('msg-' + id);
          if (!li) continue;
          const meta = li.querySelector('.meta');
          meta.textContent = meta.textContent.replace(/sending…|sent ✓$/, 'delivered ✓✓');
        }
      },
      onReject: function (m, why) {
        const li = $('msg-' + m.id);
        if (li) li.querySelector('.meta').textContent += ' · rejected: ' + why;
      },
      onStatus: function (status, protocol) {
        $('status').textContent = status + ' · ' + protocol;
        $('status').className = 'status ' + status;
      },
    });

    ProtocolSwitch.mount($('protocol-switch'), chat);
    LatencyTest.init(chat, $('run-test'), $('test-out'));
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    const user = $('me').value.trim();
    if (!user) return;
    localStorage.setItem('me', user);
    start(user);
  });

  $('send-form').addEventListener('submit', function (e) {
    e.preventDefault();
    const to = $('to').value.trim();
    const text = $('text').value; // NOT trimmed: send exactly what was typed
    if (!to || !text) return;
    localStorage.setItem('lastTo', to);
    show(chat.send(to, text), true);
    $('text').value = '';
    $('text').focus();
  });

  // Enter sends, Shift+Enter makes a new line.
  $('text').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('send-form').requestSubmit();
    }
  });

  // No accounts on this page: "Change name" forgets the saved name so another one can be typed.
  $('change-name').addEventListener('click', function () {
    localStorage.removeItem('me');
    location.reload();
  });

  const saved = localStorage.getItem('me');
  if (saved) { $('me').value = saved; start(saved); }
})();
