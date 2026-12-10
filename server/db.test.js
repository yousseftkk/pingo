// db.test.js — Shaza's part: SQLite persistence of the message store.
// Run: node server/db.test.js   (uses a temporary database file, not chat.db)
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = path.join(os.tmpdir(), 'pingo-test-' + process.pid + '.db');
process.env.PINGO_DB = tmp;

// Start from a database made by the FIRST version of db.js (old layout, one account),
// to check that the upgrade keeps old accounts and adds what is missing.
{
  const Database = require('better-sqlite3');
  const old = new Database(tmp);
  old.exec(`CREATE TABLE users(username TEXT PRIMARY KEY, password_hash TEXT NOT NULL);
            CREATE TABLE messages(id TEXT PRIMARY KEY, sender TEXT NOT NULL, receiver TEXT NOT NULL,
                                  text TEXT NOT NULL, time INTEGER NOT NULL, delivered INTEGER DEFAULT 0);
            CREATE TABLE mailbox(user TEXT NOT NULL, seq INTEGER NOT NULL, json TEXT NOT NULL,
                                 stored_at INTEGER NOT NULL, PRIMARY KEY (user, seq));
            INSERT INTO users VALUES('olduser', 'oldhash');`);
  old.close();
}
const db = require('./db');
const MessageStore = require('./core/messageStore');

function msg(id, from, to, text) {
  return { type: 'message', id: id, from: from, to: to, text: text, time: Date.now() };
}

try {
  // ---- upgrade from the old database layout
  assert.equal(db.getUser('olduser').password_hash, 'oldhash');
  db.addUser('newuser', 'h');
  assert.ok(db.getUser('newuser').created_at > 0);
  console.log('PASS: old chat.db is upgraded, old accounts kept');

  // ---- accounts + sessions
  db.addUser('shaza', 'hash');
  assert.equal(db.getUser('shaza').password_hash, 'hash');
  assert.throws(() => db.addUser('shaza', 'x'));            // username is a PRIMARY KEY
  db.addSession('tok-1', 'shaza');
  assert.equal(db.getSessionUser('tok-1'), 'shaza');
  db.deleteSession('tok-1');
  assert.equal(db.getSessionUser('tok-1'), null);
  console.log('PASS: accounts and sessions');

  // ---- messages are written to disk
  const store1 = new MessageStore(db);
  store1.add(msg('a-1', 'jana', 'shaza', 'hi'));
  store1.add(msg('a-2', 'jana', 'shaza', 'are you there?'));
  assert.equal(store1.add(msg('a-2', 'jana', 'shaza', 'are you there?')).duplicate, true);
  store1.markReceived('shaza', 1);
  console.log('PASS: store writes through to SQLite, duplicate id ignored');

  // ---- "server restart": a brand-new store reads everything back
  const store2 = new MessageStore(db);
  assert.equal(store2.lastSeq('shaza'), 2);
  assert.deepEqual(store2.getSince('shaza', 0).map(e => e.msg.text), ['hi', 'are you there?']);
  assert.equal(store2.add(msg('a-2', 'jana', 'shaza', 'are you there?')).duplicate, true);
  assert.equal(store2.pendingCounts().shaza, 1);             // confirmed 1 of 2
  assert.ok(store1.bootId && store1.bootId === store2.bootId);   // same database -> same id
  console.log('PASS: restart keeps mailboxes, seq numbers, seen ids and the boot id');

  // ---- seq continues after the restart (a phone with lastSeq 2 gets 3, not 1)
  store2.add(msg('a-3', 'jana', 'shaza', 'after restart'));
  assert.deepEqual(store2.getSince('shaza', 2).map(e => e.seq), [3]);
  console.log('PASS: seq numbers continue after a restart');

  // ---- group message: one row, one mailbox copy per member
  const g = { type: 'group_message', id: 'g-1', from: 'jana', groupId: 'team', text: 'all', time: Date.now() };
  store2.add(g, ['shaza', 'youssef', 'shaza']);              // repeated member -> one copy
  assert.equal(store2.lastSeq('shaza'), 4);
  assert.equal(store2.lastSeq('youssef'), 1);
  console.log('PASS: group message stored once per member');

  // ---- history: only what I sent or received
  store2.add(msg('b-1', 'shaza', 'jana', 'yes!'));
  store2.add(msg('c-1', 'youssef', 'jana', 'private'));
  const withJana = db.historyWith('shaza', 'jana').map(m => m.id);
  assert.deepEqual(withJana, ['a-1', 'a-2', 'a-3', 'b-1']);
  assert.deepEqual(db.historyWith('shaza', 'team').map(m => m.id), ['g-1']);
  assert.ok(!db.historyAll('shaza').some(m => m.id === 'c-1')); // other people's chat hidden
  assert.equal(db.historyAll('shaza').length, 5);
  console.log('PASS: history shows only my own conversations');

  console.log('All database tests passed!');
} finally {
  db.raw.close();
  for (const f of [tmp, tmp + '-wal', tmp + '-shm']) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } }
}
