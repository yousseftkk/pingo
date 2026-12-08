/**
 * compare-protocols.js — protocol comparison: WebSocket vs HTTP polling.
 *
 * Usage (server must be running):
 *     npm run compare                         # server on localhost:3000
 *     node tools/compare-protocols.js http://192.168.1.5:3000 30
 *
 * For each protocol it connects two simulated phones (sender + receiver),
 * then measures:
 *   1. Delay:     sender sends N messages (100 chars, one every 700 ms);
 *                 delay = time received − time sent. Both "phones" run in this
 *                 one process, so they share one clock (no sync error).
 *   2. Data used: server byte counters for the protocol during the test,
 *                 including HTTP headers for polling.
 *   3. Idle cost: bytes the protocol uses in 10 s while nobody types.
 *
 * Results are printed as a Markdown table and saved to docs/results/.
 * Real phone numbers come from the "Latency test" button on the protocol
 * test page; this script gives a repeatable baseline.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const N = Number(process.argv[3]) || 30;
const GAP_MS = 700; // not a divisor of the 1000 ms poll interval, so sends land at every point of the poll cycle
const IDLE_MS = 10000;
const POLL_MS = 1000;
const TEXT = 'x'.repeat(100);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal JSON-over-HTTP helper (Node 12 has no fetch). */
function request(method, urlPath, body) {
  return new Promise(function (resolve, reject) {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(BASE + urlPath, {
      method: method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      timeout: 5000,
    }, function (res) {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

let counter = 0;
function message(from, to) {
  counter += 1;
  return { type: 'message', id: from + '-' + Date.now() + '-' + counter, from: from, to: to, text: TEXT, time: Date.now() };
}

// ------------------------------------------------------------ fake phones
function pollingPhone(user, onMessage) {
  let since = 0;
  let running = true;
  (async function loop() {
    // start from the current end of the mailbox, ignore older test runs
    since = (await request('GET', '/poll/messages?user=' + user + '&since=999999999')).lastSeq;
    while (running) {
      try {
        const r = await request('GET', '/poll/messages?user=' + user + '&since=' + since);
        for (const m of r.messages) {
          if (m.seq === since + 1) { since = m.seq; onMessage(m); }
        }
      } catch (e) { /* retry next tick */ }
      await sleep(POLL_MS);
    }
  })();
  return {
    send: (msg) => request('POST', '/poll/send', msg),
    stop: () => { running = false; },
  };
}

function websocketPhone(user, onMessage) {
  const socket = io(BASE, { transports: ['websocket'], auth: { user: user } });
  socket.on('message', onMessage);
  return {
    ready: new Promise((r) => socket.on('connect', r)),
    send: (msg) => new Promise((resolve) => socket.emit('message', msg, resolve)),
    stop: () => socket.disconnect(),
  };
}

// -------------------------------------------------------------- one run
async function totals(protocol) {
  const s = await request('GET', '/api/stats');
  const t = s.totals[protocol];
  return { bytes: t.bytesIn + t.bytesOut, requests: t.requests };
}

async function runProtocol(protocol) {
  const tag = protocol + '-' + Date.now();
  const sender = 'cmpA-' + tag;
  const receiver = 'cmpB-' + tag;
  const sentAt = {};
  const delays = [];

  const onMessage = function (m) {
    if (sentAt[m.id] !== undefined) {
      delays.push(Date.now() - sentAt[m.id]);
      delete sentAt[m.id];
    }
  };
  const make = protocol === 'polling' ? pollingPhone : websocketPhone;
  const a = make(sender, function () {});
  const b = make(receiver, onMessage);
  if (a.ready) await Promise.all([a.ready, b.ready]);
  await sleep(1500); // let both settle

  // 1 + 2: delay and data while chatting
  const before = await totals(protocol);
  const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    const m = message(sender, receiver);
    sentAt[m.id] = Date.now();
    a.send(m);
    await sleep(GAP_MS);
  }
  const deadline = Date.now() + 3000;
  while (delays.length < N && Date.now() < deadline) await sleep(50);
  const after = await totals(protocol);
  const activeSec = (Date.now() - t0) / 1000;

  // 3: idle cost
  const idleBefore = await totals(protocol);
  await sleep(IDLE_MS);
  const idleAfter = await totals(protocol);

  a.stop();
  b.stop();

  const sorted = delays.slice().sort((x, y) => x - y);
  const avg = delays.reduce((x, y) => x + y, 0) / (delays.length || 1);
  return {
    protocol: protocol,
    sent: N,
    received: delays.length,
    avgMs: Math.round(avg),
    medianMs: sorted[Math.floor(sorted.length / 2)],
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    bytesDuringTest: after.bytes - before.bytes,
    bytesPerMessage: Math.round((after.bytes - before.bytes) / N),
    httpRequests: after.requests - before.requests,
    activeSec: Math.round(activeSec * 10) / 10,
    idleBytesPerSecPerPhone: Math.round((idleAfter.bytes - idleBefore.bytes) / (IDLE_MS / 1000) / 2 * 10) / 10,
  };
}

function table(results) {
  const rows = [
    ['Messages received', (r) => r.received + ' / ' + r.sent],
    ['Avg delay (ms)', (r) => r.avgMs],
    ['Median delay (ms)', (r) => r.medianMs],
    ['Min / max delay (ms)', (r) => r.minMs + ' / ' + r.maxMs],
    ['Bytes during test', (r) => r.bytesDuringTest],
    ['Bytes per message', (r) => r.bytesPerMessage],
    ['HTTP requests during test', (r) => r.httpRequests],
    ['Idle bytes/s per phone', (r) => r.idleBytesPerSecPerPhone],
  ];
  let out = '| Metric | WebSocket | Polling |\n|---|---|---|\n';
  for (const [name, f] of rows) out += '| ' + name + ' | ' + f(results[0]) + ' | ' + f(results[1]) + ' |\n';
  return out;
}

(async function main() {
  console.log('Server: ' + BASE + ' | ' + N + ' messages of ' + TEXT.length + ' chars, every ' + GAP_MS + ' ms, 2 phones per protocol\n');
  const results = [];
  for (const p of ['websocket', 'polling']) {
    process.stdout.write('Running ' + p + '... ');
    results.push(await runProtocol(p));
    console.log('done');
  }
  const md = table(results);
  console.log('\n' + md);

  const dir = path.join(__dirname, '..', 'docs', 'results');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(dir, 'compare-' + stamp + '.json'),
    JSON.stringify({ base: BASE, n: N, gapMs: GAP_MS, textChars: TEXT.length, results: results }, null, 2));
  fs.writeFileSync(path.join(dir, 'compare-' + stamp + '.md'), md);
  console.log('Saved to docs/results/compare-' + stamp + '.{json,md}');
  process.exit(0);
})().catch(function (err) {
  console.error('Comparison failed:', err.message, '\nIs the server running at ' + BASE + '?');
  process.exit(1);
});
