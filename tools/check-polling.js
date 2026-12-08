/**
 * check-polling.js — quick self-check of Protocol 2 against the rubric.
 *
 * Usage (server must be running):  node tools/check-polling.js [http://localhost:3000]
 *
 * Checks:
 *   1. Encapsulation: the TA's "nasty" message arrives byte-for-byte.
 *   2. No duplication: re-sending the same id is stored once.
 *   3. No loss while offline: messages sent while B is not polling all
 *      arrive, in order, on B's next poll.
 *   4. Polling again with the same `since` returns nothing new to B
 *      (B ignores seq <= lastSeq) — a lost response can be re-asked safely.
 *   5. Cross-protocol: a polling phone and a WebSocket phone talk both ways.
 *   6. Bad input gets a JSON error, not a crash.
 */
const http = require('http');
const { io } = require('socket.io-client');

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
let failures = 0;

function request(method, urlPath, body, rawBody) {
  return new Promise(function (resolve, reject) {
    const data = rawBody !== undefined ? rawBody : (body ? JSON.stringify(body) : null);
    const req = http.request(BASE + urlPath, {
      method: method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, function (res) {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  -> ' + detail));
  if (!ok) failures += 1;
}

const run = Date.now().toString(36);
const A = 'chkA-' + run;
const B = 'chkB-' + run;
let n = 0;
const msg = (from, to, text) => ({ type: 'message', id: from + '-' + Date.now() + '-' + (++n), from: from, to: to, text: text, time: Date.now() });
const poll = (user, since) => request('GET', '/poll/messages?user=' + encodeURIComponent(user) + '&since=' + since);

(async function main() {
  // 1. Encapsulation
  const nasty = 'مرحبا "quoted" \'single\' {braces} [x] | pipe \\ backslash \\n \\t literal\nline 2\n\ttabbed <b>tag</b> 😀';
  await request('POST', '/poll/send', msg(A, B, nasty));
  let r = await poll(B, 0);
  check('encapsulation: text arrives exactly as typed', r.body.messages.length === 1 && r.body.messages[0].text === nasty,
    JSON.stringify(r.body.messages[0] && r.body.messages[0].text));
  let since = r.body.messages.length ? r.body.messages[r.body.messages.length - 1].seq : 0;

  // 2. Duplicate send (same id twice, like a retry after a lost ack)
  const m = msg(A, B, 'retry me');
  const first = await request('POST', '/poll/send', m);
  const second = await request('POST', '/poll/send', m);
  r = await poll(B, since);
  check('no duplication: same id stored once', first.body.type === 'ack' && first.body.status === 'received' &&
    second.body.type === 'ack' && r.body.messages.length === 1, JSON.stringify(r.body.messages.map((x) => x.text)));
  since = r.body.lastSeq;

  // 3. B "offline" (not polling) while A sends 1..5 quickly
  for (let i = 1; i <= 5; i++) await request('POST', '/poll/send', msg(A, B, String(i)));
  r = await poll(B, since);
  const texts = r.body.messages.map((x) => x.text).join(',');
  const seqs = r.body.messages.map((x) => x.seq);
  const contiguous = seqs.every((s, i) => s === since + 1 + i);
  check('no loss: all 5 offline messages arrive in order', texts === '1,2,3,4,5' && contiguous, texts);

  // 4. Same poll again (response "lost") -> same messages again, client dedupes by seq
  const again = await poll(B, since);
  check('lost response is safe: re-poll returns the same seqs', JSON.stringify(again.body.messages.map((x) => x.seq)) === JSON.stringify(seqs));
  since = r.body.lastSeq;
  const after = await poll(B, since);
  check('nothing new after confirming', after.body.messages.length === 0);

  // 5. Cross-protocol: C on WebSocket <-> B on polling
  const C = 'chkC-' + run;
  const socket = io(BASE, { transports: ['websocket'], auth: { user: C } });
  await new Promise((res) => socket.on('connect', res));
  const gotOnWs = new Promise((res) => socket.on('message', res));
  await request('POST', '/poll/send', msg(B, C, 'polling -> websocket'));
  const wsMsg = await Promise.race([gotOnWs, new Promise((res) => setTimeout(() => res(null), 2000))]);
  check('cross-protocol: polling phone -> WebSocket phone', wsMsg && wsMsg.text === 'polling -> websocket');
  await new Promise((res) => socket.emit('message', msg(C, B, 'websocket -> polling'), res));
  r = await poll(B, since);
  check('cross-protocol: WebSocket phone -> polling phone', r.body.messages.length === 1 && r.body.messages[0].text === 'websocket -> polling');
  socket.disconnect();

  // 7. Delivered receipts (✓✓) for a sender on polling
  const D = 'chkD-' + run;
  const E = 'chkE-' + run;
  const pollD = (receipts) => request('GET', '/poll/messages?user=' + D + '&since=0&receipts=' + receipts);
  const d1 = msg(D, E, 'r1');
  const d2 = msg(D, E, 'r2');
  await request('POST', '/poll/send', d1);
  await request('POST', '/poll/send', d2);
  await poll(E, 0);                       // E gets both but has not confirmed yet
  r = await pollD(0);
  check('receipts: nothing delivered before the receiver confirms', r.body.delivered === undefined && r.body.lastReceipt === 0,
    JSON.stringify(r.body));
  await poll(E, 2);                       // E's next poll confirms 1..2
  r = await pollD(0);
  check('receipts: both ids delivered after the receiver confirms',
    JSON.stringify(r.body.delivered) === JSON.stringify([d1.id, d2.id]) && r.body.lastReceipt === 2, JSON.stringify(r.body));
  const lost = await pollD(0);            // response lost -> ask again with the old cursor
  check('receipts: a lost response can be re-asked', JSON.stringify(lost.body.delivered) === JSON.stringify([d1.id, d2.id]));
  r = await pollD(2);
  check('receipts: confirmed receipts are not sent again', r.body.delivered === undefined && r.body.lastReceipt === 2,
    JSON.stringify(r.body));
  const noParam = await poll(D, 0);
  check('receipts: old clients (no receipts param) get no extra fields',
    noParam.body.delivered === undefined && noParam.body.lastReceipt === undefined);

  // ...and when the receiver is on WebSocket
  const F = 'chkF-' + run;
  const wsF = io(BASE, { transports: ['websocket'], auth: { user: F } });
  await new Promise((res) => wsF.on('connect', res));
  const fGot = new Promise((res) => wsF.on('message', (m) => { if (m.seq) res(m); }));
  const d3 = msg(D, F, 'to websocket');
  await request('POST', '/poll/send', d3);
  const fm = await Promise.race([fGot, new Promise((res) => setTimeout(() => res(null), 2000))]);
  if (fm) wsF.emit('received', { seq: fm.seq });
  await new Promise((res) => setTimeout(res, 300));
  r = await pollD(2);
  check('receipts: WebSocket receiver confirming gives the polling sender ✓✓',
    JSON.stringify(r.body.delivered) === JSON.stringify([d3.id]) && r.body.lastReceipt === 3, JSON.stringify(r.body));
  wsF.disconnect();

  // 6. Bad input
  const bad1 = await request('POST', '/poll/send', null, '{not json');
  const bad2 = await request('POST', '/poll/send', { type: 'message', id: 'x-1-1', from: A });
  const bad3 = await request('GET', '/poll/messages');
  check('bad JSON -> 400 JSON error', bad1.status === 400 && bad1.body.type === 'error');
  check('missing field -> 400 {type:"error", id, reason}', bad2.status === 400 && bad2.body.type === 'error' &&
    bad2.body.id === 'x-1-1' && bad2.body.reason === 'missing field: to', JSON.stringify(bad2.body));
  check('missing user -> 400 JSON error', bad3.status === 400);

  // Stats see the polling phones
  const stats = (await request('GET', '/api/stats')).body;
  check('stats count active polling phones', stats.connections.users.some((u) => u.user === B && u.protocol === 'polling'));

  console.log(failures ? '\n' + failures + ' check(s) failed' : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch(function (err) {
  console.error('Check failed to run:', err.message);
  process.exit(1);
});
