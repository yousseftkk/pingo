/**
 * check-accounts-sync.js — end-to-end check of Shaza's part.
 *
 *   npm run check:sync
 *
 * Starts its OWN server (port 3999, temporary database file, chat.db is not touched)
 * and checks, with real HTTP + Socket.IO clients:
 *   1. register / login / wrong password / duplicate username
 *   2. protected names: a registered name cannot connect without its token,
 *      and a token cannot send as somebody else
 *   3. offline sync: B is offline, A sends 3 messages, B connects and gets all 3
 *      at once in order (no refresh)
 *   4. SERVER RESTART: the server is killed and started again; B's old token still
 *      works, nothing is re-sent, and new messages continue at seq 4
 *   5. polling with a token gets the same mailbox
 *   6. history on a "new phone": sent + received messages come back
 *   7. a group created before the restart still works after it
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const { io } = require('socket.io-client');

const PORT = 3999;
const BASE = 'http://localhost:' + PORT;
const DB = path.join(os.tmpdir(), 'pingo-check-' + process.pid + '.db');
const SERVER = path.join(__dirname, '..', 'server', 'index.js');

let server = null;

function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [SERVER], {
      env: Object.assign({}, process.env, { PORT: String(PORT), PINGO_DB: DB }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => reject(new Error('server did not start')), 8000);
    server.stdout.on('data', d => { if (String(d).includes('Chat server running')) { clearTimeout(timer); resolve(); } });
    server.stderr.on('data', d => process.stderr.write('[server] ' + d));
  });
}
function stopServer() {
  return new Promise(resolve => { server.once('exit', resolve); server.kill(); });
}

async function post(url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = token;
  const res = await fetch(BASE + url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
async function get(url, token) {
  const res = await fetch(BASE + url, { headers: token ? { Authorization: token } : {} });
  return { status: res.status, body: await res.json() };
}

/** Connect a phone over WebSocket; resolves with the socket or rejects with the error. */
function connect(auth) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'], auth: auth, reconnection: false, forceNew: true });
    s.on('connect', () => resolve(s));
    s.on('connect_error', e => { s.close(); reject(e); });
  });
}
function sendMsg(socket, msg) {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit('message', msg, (err, reply) => err ? reject(err) : resolve(reply));
  });
}
function sync(socket, since) {
  return new Promise(resolve => socket.emit('sync', { since: since }, resolve));
}
const message = (id, from, to, text) => ({ type: 'message', id, from, to, text, time: Date.now() });

function pass(name) { console.log('PASS: ' + name); }

async function main() {
  await startServer();

  // ---- 1. accounts
  assert.equal((await post('/register', { username: 'Alice', password: 'pass1' })).status, 200);
  assert.equal((await post('/register', { username: 'bob', password: 'pass2' })).status, 200);
  assert.equal((await post('/register', { username: 'alice', password: 'other' })).status, 409);
  assert.equal((await post('/register', { username: 'x', password: 'pass' })).status, 400);
  assert.equal((await post('/login', { username: 'alice', password: 'wrong' })).status, 401);
  const a = (await post('/login', { username: 'ALICE ', password: 'pass1' })).body;
  const b = (await post('/login', { username: 'bob', password: 'pass2' })).body;
  assert.equal(a.username, 'alice');
  assert.equal((await get('/me', a.token)).body.username, 'alice');
  pass('register, login, wrong password, taken name, name rules');

  // ---- 2. protected names
  await assert.rejects(connect({ user: 'alice' }), /not logged in/);
  await assert.rejects(connect({ user: 'alice', token: 'fake' }), /not logged in/);
  const tester = await connect({ user: 'some-test-tool' });          // unregistered: allowed
  tester.close();
  const alice = await connect({ user: 'bob', token: a.token });     // claims bob, token says alice
  const spoof = await sendMsg(alice, message('alice-x-1', 'bob', 'alice', 'I am bob'));
  assert.equal(spoof.type, 'error');
  assert.equal((await get('/poll/messages?user=alice&since=0')).status, 401);
  assert.equal((await get('/poll/messages?user=bob&since=0', a.token)).status, 403);
  pass('registered names need their token; nobody can send as someone else');

  // ---- 3. offline sync: bob is offline while alice sends
  for (let i = 1; i <= 3; i++) {
    const r = await sendMsg(alice, message('alice-t-' + i, 'alice', 'bob', 'offline msg ' + i));
    assert.equal(r.type, 'ack');
  }
  let bob = await connect({ user: 'bob', token: b.token });
  let got = await sync(bob, 0);
  assert.deepEqual(got.map(m => m.seq), [1, 2, 3]);
  assert.deepEqual(got.map(m => m.text), ['offline msg 1', 'offline msg 2', 'offline msg 3']);
  bob.emit('received', { seq: 3 });
  pass('offline sync: 3 missed messages arrive in order on reconnect');

  // live push while online
  const live = new Promise(resolve => bob.once('message', resolve));
  await sendMsg(alice, message('alice-t-4', 'alice', 'bob', 'live'));
  assert.equal((await live).seq, 4);
  pass('live message pushed instantly with the next seq');
  // a group, created before the restart (checked in step 7)
  const created = await sendMsg(alice, { type: 'create_group', id: 'alice-g-1', from: 'alice', name: 'Team', members: ['bob'] });
  assert.equal(created.type, 'ack');
  const info = (await sync(bob, 4)).find(m => m.type === 'group_info');
  assert.ok(info && info.members.includes('bob'));
  bob.emit('received', { seq: 5 });
  alice.close(); bob.close();
  await new Promise(r => setTimeout(r, 200));

  // ---- 4. restart the server
  await stopServer();
  await startServer();
  bob = await connect({ user: 'bob', token: b.token });             // old token still valid
  got = await sync(bob, 5);
  assert.equal(got.length, 0);                                       // nothing re-sent
  const alice2 = await connect({ token: a.token });
  const dup = await sendMsg(alice2, message('alice-t-4', 'alice', 'bob', 'live'));
  assert.equal(dup.type, 'ack');                                     // retry after restart: acked...
  assert.equal((await sync(bob, 5)).length, 0);                      // ...but not stored twice
  const after = new Promise(resolve => bob.once('message', resolve));
  await sendMsg(alice2, message('alice-t-5', 'alice', 'bob', 'after restart'));
  assert.equal((await after).seq, 6);
  pass('server restart: tokens, history, seq numbers and duplicate check survive');

  // ---- 5. polling with a token reads the same mailbox
  const poll = await get('/poll/messages?since=3', b.token);
  assert.equal(poll.status, 200);
  assert.deepEqual(poll.body.messages.map(m => m.seq), [4, 5, 6]);
  const sent = await post('/poll/send', message('bob-p-1', 'bob', 'alice', 'via polling'), b.token);
  assert.equal(sent.body.type, 'ack');
  pass('polling with a token: same mailbox, can send');

  // ---- 6. history on a new phone
  const hist = (await get('/history/alice', b.token)).body;
  assert.deepEqual(hist.map(m => m.text),
    ['offline msg 1', 'offline msg 2', 'offline msg 3', 'live', 'after restart', 'via polling']);
  assert.equal((await get('/history', b.token)).body.length, 7);    // 6 messages + the group_info
  assert.equal((await get('/history/alice')).status, 401);
  pass('history: full conversation (sent + received) for a logged-in user only');

  // ---- 7. group from before the restart still works
  const gWait = new Promise(resolve => bob.once('message', m => m.type === 'group_message' && resolve(m)));
  const gAck = await sendMsg(alice2, { type: 'group_message', id: 'alice-g-2', from: 'alice', groupId: info.groupId, text: 'team!', time: Date.now() });
  assert.equal(gAck.type, 'ack', JSON.stringify(gAck));
  assert.equal((await gWait).text, 'team!');
  pass('group created before the restart still works after it');

  // logout ends the token
  await post('/logout', {}, b.token);
  assert.equal((await get('/me', b.token)).status, 401);
  pass('logout invalidates the token');

  alice2.close(); bob.close();
  console.log('All accounts / database / offline-sync checks passed!');
}

main()
  .catch(err => { console.error('FAIL:', err); process.exitCode = 1; })
  .finally(async () => {
    if (server && server.exitCode === null) await stopServer();
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } }
  });
