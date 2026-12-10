/**
 * db.js — ALL SQLite code lives here (Shaza's part: accounts + database + offline sync).
 *
 * The database is one file on the laptop (chat.db in the project folder), so
 * accounts, login sessions and every message survive a server restart.
 *
 * Tables
 *   users          one row per account; only a bcrypt HASH of the password is kept
 *   sessions       login tokens (token -> username), so phones stay logged in
 *                  even after the server restarts
 *   messages       one row per message id (private, group or group_info), the
 *                  whole message kept as JSON. PRIMARY KEY(id) = no duplicates.
 *   mailbox        one row per (recipient, seq): the recipient's numbered inbox.
 *                  Offline sync = "give me every row with seq > lastSeq".
 *   mailbox_state  how far each user's phone has confirmed (for the stats page)
 *   groups         group chats (id, name, members), so groups survive a restart
 *   nearfar        results of the near-vs-far Wi-Fi test (for the PDF)
 *   meta           small settings, e.g. this database's id (see storeId below)
 *
 * Set PINGO_DB=<file> to use another file (the tests use a temporary one).
 */
const path = require('path');
const Database = require('better-sqlite3');

const DB_FILE = process.env.PINGO_DB || path.join(__dirname, '..', 'chat.db');
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');   // faster writes, readers never block the writer

// ---------------------------------------------------------------- migration
// Early test versions of chat.db had a different messages/mailbox layout.
// If an old table is found, it is renamed (kept, not deleted) and rebuilt.
function columns(table) {
  return db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name);
}
function renameIfOld(table, mustHave) {
  const cols = columns(table);
  if (cols.length && !cols.includes(mustHave)) {
    db.exec('ALTER TABLE ' + table + ' RENAME TO ' + table + '_old_' + Date.now());
  }
}
renameIfOld('messages', 'json');
renameIfOld('mailbox', 'msg_id');

// ------------------------------------------------------------------- schema
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions(
  token      TEXT PRIMARY KEY,
  username   TEXT NOT NULL REFERENCES users(username),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages(
  id        TEXT PRIMARY KEY,          -- message id: a resent copy is ignored
  type      TEXT NOT NULL,             -- message | group_message | group_info
  sender    TEXT,                      -- "from" (NULL for group_info)
  receiver  TEXT,                      -- "to" username, or the groupId
  text      TEXT,
  time      INTEGER NOT NULL,
  json      TEXT NOT NULL              -- the whole message exactly as sent
);
CREATE INDEX IF NOT EXISTS messages_sender   ON messages(sender);
CREATE INDEX IF NOT EXISTS messages_receiver ON messages(receiver);
CREATE TABLE IF NOT EXISTS mailbox(
  user      TEXT NOT NULL,
  seq       INTEGER NOT NULL,          -- 1, 2, 3 ... per user
  msg_id    TEXT NOT NULL REFERENCES messages(id),
  stored_at INTEGER NOT NULL,
  PRIMARY KEY (user, seq)
);
CREATE INDEX IF NOT EXISTS mailbox_msg ON mailbox(user, msg_id);
CREATE TABLE IF NOT EXISTS mailbox_state(
  user     TEXT PRIMARY KEY,
  received INTEGER NOT NULL            -- phone confirmed seq 1..received
);
CREATE TABLE IF NOT EXISTS groups(
  group_id TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  members  TEXT NOT NULL               -- JSON array of usernames
);
CREATE TABLE IF NOT EXISTS meta(
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nearfar(
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  time      INTEGER NOT NULL,
  device    TEXT, place TEXT, distance TEXT, protocol TEXT,
  sent INTEGER, received INTEGER,
  avg_ms REAL, median_ms REAL, min_ms REAL, max_ms REAL, jitter_ms REAL
);`);

// The first users table had no created_at column: add it (existing accounts are kept).
if (!columns('users').includes('created_at')) {
  db.exec('ALTER TABLE users ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
}

// ------------------------------------------------------- prepared statements
const q = {
  addUser:      db.prepare('INSERT INTO users(username,password_hash,created_at) VALUES(?,?,?)'),
  getUser:      db.prepare('SELECT * FROM users WHERE username=?'),
  addSession:   db.prepare('INSERT INTO sessions(token,username,created_at) VALUES(?,?,?)'),
  getSession:   db.prepare('SELECT username FROM sessions WHERE token=?'),
  delSession:   db.prepare('DELETE FROM sessions WHERE token=?'),
  saveMessage:  db.prepare(`INSERT OR IGNORE INTO messages(id,type,sender,receiver,text,time,json)
                            VALUES(@id,@type,@sender,@receiver,@text,@time,@json)`),
  saveMailbox:  db.prepare('INSERT OR IGNORE INTO mailbox(user,seq,msg_id,stored_at) VALUES(?,?,?,?)'),
  setReceived:  db.prepare(`INSERT INTO mailbox_state(user,received) VALUES(?,?)
                            ON CONFLICT(user) DO UPDATE SET received=excluded.received`),
  loadMailbox:  db.prepare(`SELECT b.user, b.seq, b.stored_at, m.json FROM mailbox b
                            JOIN messages m ON m.id = b.msg_id ORDER BY b.user, b.seq`),
  loadState:    db.prepare('SELECT user, received FROM mailbox_state'),
  allIds:       db.prepare('SELECT id, time FROM messages'),
  saveNearFar:  db.prepare(`INSERT INTO nearfar(time,device,place,distance,protocol,sent,received,
                              avg_ms,median_ms,min_ms,max_ms,jitter_ms)
                            VALUES(@time,@device,@place,@distance,@protocol,@sent,@received,
                              @avgMs,@medianMs,@minMs,@maxMs,@jitterMs)`),
  listNearFar:  db.prepare('SELECT * FROM nearfar ORDER BY id DESC LIMIT 50'),
  getMeta:      db.prepare('SELECT value FROM meta WHERE key=?'),
  setMeta:      db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)'),
  saveGroup:    db.prepare(`INSERT INTO groups(group_id,name,members) VALUES(?,?,?)
                            ON CONFLICT(group_id) DO UPDATE SET name=excluded.name, members=excluded.members`),
  loadGroups:   db.prepare('SELECT * FROM groups'),
};

// History rule: a user may only see messages they SENT or that were put in
// THEIR mailbox (received). So nobody can read other people's chats.
const MINE = `(m.sender = @me OR EXISTS
                 (SELECT 1 FROM mailbox b WHERE b.user = @me AND b.msg_id = m.id))`;
q.historyWith = db.prepare(`
  SELECT m.json FROM messages m
  WHERE ${MINE}
    AND ((m.type = 'message' AND (m.receiver = @other OR m.sender = @other))
      OR (m.type = 'group_message' AND m.receiver = @other))
  ORDER BY m.time, m.id`);
q.historyAll = db.prepare(`
  SELECT * FROM (
    SELECT m.json, m.time, m.id FROM messages m
    WHERE ${MINE} AND m.type IN ('message','group_message','group_info')
    ORDER BY m.time DESC LIMIT @limit)
  ORDER BY time, id`);

/** Store one message and its mailbox entries in ONE transaction (all or nothing). */
const saveWithEntries = db.transaction(function (msg, entries) {
  q.saveMessage.run({
    id: msg.id,
    type: msg.type,
    sender: msg.from || null,
    receiver: msg.type === 'message' ? msg.to : (msg.groupId || null),
    text: typeof msg.text === 'string' ? msg.text : null,
    time: typeof msg.time === 'number' ? msg.time : Date.now(),
    json: JSON.stringify(msg),
  });
  for (const e of entries) q.saveMailbox.run(e.user, e.seq, msg.id, e.storedAt);
});

const parse = rows => rows.map(r => JSON.parse(r.json));

module.exports = {
  file: DB_FILE,
  raw: db,

  // ---- accounts
  addUser: (username, hash) => q.addUser.run(username, hash, Date.now()),
  getUser: username => q.getUser.get(username),

  // ---- login sessions
  addSession: (token, username) => q.addSession.run(token, username, Date.now()),
  getSessionUser: token => { const r = q.getSession.get(token); return r ? r.username : null; },
  deleteSession: token => q.delSession.run(token),

  // ---- messages (used by core/messageStore.js)
  saveWithEntries: saveWithEntries,
  setReceived: (user, seq) => q.setReceived.run(user, seq),
  /** Every mailbox row, oldest first per user: used to rebuild memory after a restart. */
  loadMailbox: () => q.loadMailbox.all().map(r => ({
    user: r.user, seq: r.seq, storedAt: r.stored_at, msg: JSON.parse(r.json),
  })),
  loadReceived: () => q.loadState.all(),
  allMessageIds: () => q.allIds.all(),

  // ---- history (any device, after login)
  historyWith: (me, other) => parse(q.historyWith.all({ me: me, other: other })),
  historyAll: (me, limit) => parse(q.historyAll.all({ me: me, limit: limit || 1000 })),

  // ---- group chats (used by groups.js)
  saveGroup: (groupId, name, members) => q.saveGroup.run(groupId, name, JSON.stringify(members)),
  loadGroups: () => q.loadGroups.all().map(r => ({ groupId: r.group_id, name: r.name, members: JSON.parse(r.members) })),

  /**
   * A random id made once per database file and then kept. Phones remember it: if it
   * changes, the mailboxes (and their seq numbers) are new, so the phone starts again
   * from seq 0. A normal server restart keeps the same id, because the seq numbers
   * continue from the database: phones then sync only what they missed.
   */
  storeId: () => {
    q.setMeta.run('store_id', Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
    return q.getMeta.get('store_id').value;
  },

  // ---- near vs far test results
  saveNearFar: r => q.saveNearFar.run(r),
  listNearFar: () => q.listNearFar.all(),
};
