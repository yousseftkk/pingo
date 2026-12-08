/**
 * latency-test.js — measures delay and data used on the CURRENT protocol,
 * from a real phone over real Wi-Fi (for the protocol comparison in the PDF).
 *
 * Method:
 *   - Send N messages to MYSELF, one every GAP_MS (700 ms), through the server.
 *   - Delay of each = time it comes back − time it was sent (same phone clock,
 *     so no clock sync problem). Path: phone -> server -> phone, the same two
 *     hops as Phone A -> server -> Phone B.
 *   - Data used = server byte counters for this protocol, read before and after.
 *   - The result is POSTed to /api/results and appears on the stats page.
 */
(function () {
  'use strict';

  const N = 20;
  const GAP_MS = 700; // not a divisor of the 1 s poll interval, so sends hit every point of the poll cycle
  const MARK = '[latency-test]';

  let chat = null;
  let out = null;
  let pending = null; // id -> send time, while a test runs

  async function protocolBytes(protocol) {
    const s = await (await fetch('/api/stats', { cache: 'no-store' })).json();
    return s.totals[protocol].bytesIn + s.totals[protocol].bytesOut;
  }

  /** Called for every incoming message; returns true if it was test traffic. */
  function handle(m) {
    if (typeof m.text !== 'string' || m.text.indexOf(MARK) !== 0) return false;
    if (pending && pending.sent[m.id] !== undefined) {
      pending.delays.push(performance.now() - pending.sent[m.id]);
      delete pending.sent[m.id];
      out.textContent = 'received ' + pending.delays.length + ' / ' + N;
    }
    return true;
  }

  async function run(button) {
    button.disabled = true;
    const protocol = chat.protocol;
    pending = { sent: {}, delays: [] };
    try {
      const before = await protocolBytes(protocol);
      for (let i = 1; i <= N; i++) {
        const m = chat.send(chat.user, MARK + ' ' + i);
        pending.sent[m.id] = performance.now();
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
      // wait up to 5 s for the last ones
      const deadline = Date.now() + 5000;
      while (pending.delays.length < N && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const bytes = (await protocolBytes(protocol)) - before;

      const d = pending.delays;
      const result = {
        device: chat.user,
        protocol: protocol,
        samples: d.length,
        avgMs: d.length ? d.reduce((a, b) => a + b, 0) / d.length : null,
        minMs: d.length ? Math.min.apply(null, d) : null,
        maxMs: d.length ? Math.max.apply(null, d) : null,
        bytes: bytes,
      };
      await fetch('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(result),
      });
      out.textContent =
        'protocol: ' + protocol + '\n' +
        'received: ' + d.length + ' / ' + N + '\n' +
        'avg: ' + Math.round(result.avgMs) + ' ms  (min ' + Math.round(result.minMs) +
        ', max ' + Math.round(result.maxMs) + ')\n' +
        'data: ' + bytes + ' bytes (whole server, this protocol)';
    } catch (err) {
      out.textContent = 'test failed: ' + err.message;
    }
    pending = null;
    button.disabled = false;
  }

  function init(chatClient, button, output) {
    chat = chatClient;
    out = output;
    button.addEventListener('click', function () { run(button); });
  }

  window.LatencyTest = { init: init, handle: handle };
})();
