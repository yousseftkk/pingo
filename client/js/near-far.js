/**
 * near-far.js — Shaza's measurement: delay near vs far from the Wi-Fi router.
 *
 * Method (same for both paths):
 *   - Send N = 50 tiny pings, one every GAP_MS = 200 ms.
 *   - Round-trip time (RTT) of each = time the echo arrives − time it was sent,
 *     both read from the phone's own clock (performance.now), so the phone and
 *     the laptop never need synchronised clocks.
 *   - A ping with no answer after TIMEOUT_MS counts as lost.
 *   - Report: received / sent, average, median, min, max, and jitter
 *     (average change between two consecutive RTTs; Wi-Fi far away = more jitter).
 *   - The result is POSTed to /api/nearfar and saved in SQLite.
 *
 * WebSocket path = the same open connection the chat uses (Protocol 1).
 * HTTP path      = one new HTTP request per ping, like a poll (Protocol 2).
 */
(function () {
  'use strict';

  const N = 50;
  const GAP_MS = 200;
  const TIMEOUT_MS = 2000;

  const $ = id => document.getElementById(id);
  const token = localStorage.getItem('pingo-token');
  let socket = null;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const round = x => (x === null ? null : Math.round(x * 10) / 10);

  /** One WebSocket ping: resolves with the RTT in ms, or null if lost. */
  function wsPing(n) {
    return new Promise(resolve => {
      const t0 = performance.now();
      socket.timeout(TIMEOUT_MS).emit('nf-ping', { n: n }, err => {
        resolve(err ? null : performance.now() - t0);
      });
    });
  }

  /** One HTTP ping: a fresh GET request each time. */
  async function httpPing(n) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const res = await fetch('/api/nearfar/ping?n=' + n, { cache: 'no-store', signal: controller.signal });
      await res.json();
      return performance.now() - t0;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function summarise(rtts) {
    const ok = rtts.filter(x => x !== null);
    if (ok.length === 0) return { received: 0, avgMs: null, medianMs: null, minMs: null, maxMs: null, jitterMs: null };
    const sorted = ok.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    let jitter = 0;
    for (let i = 1; i < ok.length; i++) jitter += Math.abs(ok[i] - ok[i - 1]);
    return {
      received: ok.length,
      avgMs: round(ok.reduce((a, b) => a + b, 0) / ok.length),
      medianMs: round(median),
      minMs: round(sorted[0]),
      maxMs: round(sorted[sorted.length - 1]),
      jitterMs: round(ok.length > 1 ? jitter / (ok.length - 1) : 0),
    };
  }

  async function run() {
    const button = $('run');
    const protocol = $('protocol').value;
    if (protocol === 'websocket' && !(socket && socket.connected)) {
      $('out').textContent = 'WebSocket not connected yet. Wait a second and try again.';
      return;
    }
    button.disabled = true;
    const rtts = [];
    for (let i = 1; i <= N; i++) {
      rtts.push(protocol === 'websocket' ? await wsPing(i) : await httpPing(i));
      $('bar').firstElementChild.style.width = (100 * i / N) + '%';
      $('out').textContent = 'ping ' + i + ' / ' + N;
      await sleep(GAP_MS);
    }
    const s = summarise(rtts);
    const result = Object.assign({
      place: $('place').value,
      distance: $('distance').value,
      protocol: protocol,
      sent: N,
    }, s);
    $('out').textContent =
      'place: ' + result.place + (result.distance ? ' (' + result.distance + ')' : '') + '\n' +
      'path: ' + protocol + '\n' +
      'received: ' + s.received + ' / ' + N + '  (lost ' + (N - s.received) + ')\n' +
      'avg ' + s.avgMs + ' ms, median ' + s.medianMs + ' ms, min ' + s.minMs +
      ', max ' + s.maxMs + ', jitter ' + s.jitterMs + ' ms';
    try {
      const res = await fetch('/api/nearfar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify(result),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      $('out').textContent += '\nsaved on the server.';
    } catch (e) {
      $('out').textContent += '\nNOT saved (' + e.message + '): write these numbers down.';
    }
    button.disabled = false;
    loadResults();
  }

  async function loadResults() {
    try {
      const rows = await (await fetch('/api/nearfar', { cache: 'no-store' })).json();
      const body = $('results');
      body.innerHTML = '';
      rows.forEach(r => {
        const tr = document.createElement('tr');
        const cells = [
          new Date(r.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          r.place + (r.distance ? ' · ' + r.distance : ''),
          r.protocol, r.received + '/' + r.sent, r.avg_ms, r.median_ms, r.min_ms, r.max_ms, r.jitter_ms,
        ];
        cells.forEach(c => { const td = document.createElement('td'); td.textContent = c === null ? '-' : c; tr.appendChild(td); });
        body.appendChild(tr);
      });
    } catch (e) { /* server not reachable */ }
  }

  // ---- start: needs the login from the main chat page
  if (!token) {
    $('who').innerHTML = 'Not logged in. <a href="/">Log in on the chat page</a> first, then come back.';
    $('run').disabled = true;
  } else {
    socket = io('/nearfar', { transports: ['websocket'], auth: { token: token } });
    socket.on('connect', () => { $('who').textContent = 'Logged in as ' + localStorage.getItem('pingo-user') + ' · connected'; });
    socket.on('disconnect', () => { $('who').textContent = 'Disconnected (out of Wi-Fi range?)'; });
    socket.on('connect_error', e => { $('who').textContent = 'Cannot connect: ' + e.message; });
    $('run').onclick = run;
  }
  loadResults();
})();
