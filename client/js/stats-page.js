/**
 * stats-page.js — draws the live server stats.
 * The server pushes a snapshot every second on the Socket.IO namespace
 * "/stats" (see server/metrics/statsRoutes.js); this page only displays it.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const history = []; // last 60 snapshots for the chart

  function fmtBytes(n) {
    if (n === null || n === undefined) return '–';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function sum(s, field) {
    return s.websocket[field] + s.polling[field];
  }

  /** Replace a list's items using textContent only (user names are untrusted). */
  function fillList(ul, items) {
    ul.replaceChildren();
    if (items.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'none';
      ul.append(li);
    }
    for (const text of items) {
      const li = document.createElement('li');
      li.textContent = text;
      ul.append(li);
    }
  }

  function fillTable(tbody, rows) {
    tbody.replaceChildren();
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const cell of row) {
        const td = document.createElement(tr.children.length === 0 ? 'th' : 'td');
        td.textContent = cell === null || cell === undefined ? '–' : String(cell);
        tr.append(td);
      }
      tbody.append(tr);
    }
  }

  function render(s) {
    const ps = s.perSecond;
    const t = s.totals;

    $('conn-total').textContent = s.connections.total;
    $('conn-split').textContent = s.connections.websocket + ' WebSocket · ' + s.connections.polling + ' polling';
    $('msg-rate').textContent = sum(ps, 'messagesIn');
    $('out-rate').textContent = fmtBytes(sum(ps, 'bytesOut')) + '/s';
    $('in-rate').textContent = fmtBytes(sum(ps, 'bytesIn')) + '/s';
    $('out-total').textContent = fmtBytes(sum(t, 'bytesOut')) + ' total';
    $('in-total').textContent = fmtBytes(sum(t, 'bytesIn')) + ' total';
    for (const el of document.querySelectorAll('.win')) el.textContent = s.windowSec;

    const perMsg = function (p) {
      return t[p].messagesIn ? fmtBytes((t[p].bytesIn + t[p].bytesOut) / t[p].messagesIn) : null;
    };
    const wait = function (p) {
      return s.avgServerWaitMs[p] === null ? null : s.avgServerWaitMs[p] + ' ms';
    };
    fillTable($('compare'), [
      ['Connected phones', s.connections.websocket, s.connections.polling],
      ['Messages in / s', ps.websocket.messagesIn, ps.polling.messagesIn],
      ['HTTP requests / s', '—', ps.polling.requests],
      ['Data sent / s', fmtBytes(ps.websocket.bytesOut) + '/s', fmtBytes(ps.polling.bytesOut) + '/s'],
      ['Data received / s', fmtBytes(ps.websocket.bytesIn) + '/s', fmtBytes(ps.polling.bytesIn) + '/s'],
      ['Messages total', t.websocket.messagesIn, t.polling.messagesIn],
      ['Bytes total (in+out)', fmtBytes(t.websocket.bytesIn + t.websocket.bytesOut), fmtBytes(t.polling.bytesIn + t.polling.bytesOut)],
      ['Bytes per message', perMsg('websocket'), perMsg('polling')],
      ['Avg wait on server', wait('websocket'), wait('polling')],
    ]);

    fillList($('users'), s.connections.users.map((u) => u.user + ' — ' + u.protocol));
    fillList($('pending'), Object.keys(s.pending)
      .filter((u) => s.pending[u] > 0)
      .map((u) => u + ': ' + s.pending[u] + ' message(s)'));

    fillTable($('results'), s.results.slice().reverse().map((r) => [
      r.device, r.protocol, r.samples, r.avgMs, r.minMs, r.maxMs, r.bytes,
    ]));

    history.push({ msgs: sum(ps, 'messagesIn'), kb: sum(ps, 'bytesOut') / 1024 });
    if (history.length > 60) history.shift();
    drawChart();
  }

  /** Two simple lines on a canvas: messages/s and KB/s sent. */
  function drawChart() {
    const c = $('chart');
    const w = c.width = c.clientWidth * devicePixelRatio;
    const h = c.height = 140 * devicePixelRatio;
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.strokeStyle = '#ddd';
    g.beginPath(); g.moveTo(0, h - 1); g.lineTo(w, h - 1); g.stroke();

    function line(key, color) {
      const max = Math.max(1, ...history.map((p) => p[key]));
      g.strokeStyle = color;
      g.lineWidth = 2 * devicePixelRatio;
      g.beginPath();
      history.forEach(function (p, i) {
        const x = (i / 59) * w;
        const y = h - 4 - (p[key] / max) * (h - 12);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();
    }
    line('msgs', '#4f46e5');
    line('kb', '#0d9488');
  }

  const socket = io('/stats', { transports: ['websocket'] });
  socket.on('connect', () => { $('live').textContent = 'live'; $('live').className = 'status online'; });
  socket.on('disconnect', () => { $('live').textContent = 'server unreachable'; $('live').className = 'status offline'; });
  socket.on('stats', render);

  $('reset').addEventListener('click', function () {
    if (confirm('Reset all counters to zero?')) fetch('/api/stats/reset', { method: 'POST' });
  });
})();
