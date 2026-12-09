// server/db.js: ALL SQLite code lives here (Malak's part)
const Database = require('better-sqlite3');
const db = new Database('chat.db');   // a file on disk, so history survives a restart

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages(
  id        TEXT PRIMARY KEY,      -- message ID: PRIMARY KEY blocks duplicates
  sender    TEXT NOT NULL,
  receiver  TEXT NOT NULL,         -- a username (or a group name)
  text      TEXT NOT NULL,
  time      INTEGER NOT NULL,
  delivered INTEGER DEFAULT 0      -- 0 = receiver has not confirmed it yet
);`);

module.exports = {
  addUser: (u, hash) => db.prepare('INSERT INTO users VALUES(?,?)').run(u, hash),
  getUser: u => db.prepare('SELECT * FROM users WHERE username=?').get(u),

  // INSERT OR IGNORE: a resent message with the same ID is silently skipped (no duplication)
  saveMsg: m => db.prepare(
    'INSERT OR IGNORE INTO messages(id,sender,receiver,text,time) VALUES(?,?,?,?,?)'
  ).run(m.id, m.from, m.to, m.text, m.time),

  markDelivered: id => db.prepare('UPDATE messages SET delivered=1 WHERE id=?').run(id),

  // everything a user missed while offline, oldest first
  getMissed: u => db.prepare(
    'SELECT * FROM messages WHERE receiver=? AND delivered=0 ORDER BY time').all(u),

  // full conversation between two users, for any device after login
  getHistory: (a, b) => db.prepare(
    `SELECT * FROM messages
     WHERE (sender=? AND receiver=?) OR (sender=? AND receiver=?)
     ORDER BY time`).all(a, b, b, a),
};