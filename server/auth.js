/**
 * auth.js — registration, login, history and "who is this phone?" checks
 * (Shaza's part: accounts + database + offline sync).
 *
 * HTTP routes (JSON bodies):
 *   POST /register        {username, password}  -> {ok:true}            | 400 / 409 {error}
 *   POST /login           {username, password}  -> {token, username}    | 401 {error}
 *   POST /logout          header Authorization: <token> -> {ok:true}
 *   GET  /me              header Authorization: <token> -> {username}   | 401
 *   GET  /history         header Authorization: <token> -> [message, ...]  (all my chats)
 *   GET  /history/:other  header Authorization: <token> -> [message, ...]  (one chat or group)
 *
 * How a phone proves who it is after login:
 *   - WebSocket: io({ auth: { user, token } })        -> socketAuth() below
 *   - Polling:   header "Authorization: <token>"      -> pollAuth() below
 *   The token decides the username, so nobody can send as someone else.
 *
 * Test tools (tools/*.js, protocols.html) still work without a token, but only
 * with names that are NOT registered accounts: a registered name always needs
 * its password ("protected names").
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('./db');
const { isGroupMember } = require('./groups');

const USERNAME_RE = /^[a-z0-9_.-]{2,30}$/;   // lowercase, same as the chat page uses
const MIN_PASSWORD = 4;
const BCRYPT_ROUNDS = 8;                     // ~20 ms per hash on a laptop: fine for a demo

/** username for a token, or null */
function userFromToken(token) {
  return typeof token === 'string' && token ? db.getSessionUser(token) : null;
}

/** Normalise what a person typed: "  Shaza " -> "shaza". */
function cleanName(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

/** Express middleware: needs a valid token, sets req.user. */
function requireLogin(req, res, next) {
  const user = userFromToken(req.get('authorization'));
  if (!user) return res.status(401).json({ error: 'not logged in' });
  req.user = user;
  next();
}

function createAuthRouter() {
  const router = express.Router();
  // JSON parsing only on these routes: this router is mounted at "/", and must not
  // touch the bodies of other routes (e.g. /poll/send has its own rules).
  const json = express.json({ limit: '4kb' });

  // ---- create an account
  router.post('/register', json, function (req, res) {
    const username = cleanName(req.body && req.body.username);
    const password = req.body && req.body.password;
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'username: 2-30 characters, letters, digits, _ . -' });
    }
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: 'password: at least ' + MIN_PASSWORD + ' characters' });
    }
    if (db.getUser(username)) return res.status(409).json({ error: 'username taken' });
    db.addUser(username, bcrypt.hashSync(password, BCRYPT_ROUNDS)); // never store plain passwords
    res.json({ ok: true, username: username });
  });

  // ---- log in, receive a token (saved in SQLite, so it survives a server restart)
  router.post('/login', json, function (req, res) {
    const username = cleanName(req.body && req.body.username);
    const password = req.body && req.body.password;
    const u = username && db.getUser(username);
    // Same answer for "no such user" and "wrong password": does not reveal which names exist.
    if (!u || typeof password !== 'string' || !bcrypt.compareSync(password, u.password_hash)) {
      return res.status(401).json({ error: 'wrong username or password' });
    }
    const token = crypto.randomUUID();
    db.addSession(token, u.username);
    res.json({ token: token, username: u.username });
  });

  router.post('/logout', function (req, res) {
    const token = req.get('authorization');
    if (token) db.deleteSession(token);
    res.json({ ok: true });
  });

  router.get('/me', requireLogin, function (req, res) {
    res.json({ username: req.user });
  });

  // A group I left is not part of my history any more (e.g. when I log in on another device).
  function notLeft(user) {
    return function (m) {
      return !((m.type === 'group_info' || m.type === 'group_message') && !isGroupMember(m.groupId, user));
    };
  }

  // ---- history: only messages I sent or received (see db.js)
  router.get('/history', requireLogin, function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json(db.historyAll(req.user, 1000).filter(notLeft(req.user)));
  });

  router.get('/history/:other', requireLogin, function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json(db.historyWith(req.user, String(req.params.other).slice(0, 100)).filter(notLeft(req.user)));
  });

  router.use(function (err, req, res, next) {
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'body is not valid JSON' });
    next(err);
  });

  return router;
}

/**
 * Socket.IO middleware (Protocol 1). Runs before websocket.js sees the socket.
 *   token valid      -> auth.user is FORCED to the token's username
 *   token invalid    -> connection refused ("not logged in")
 *   no token         -> allowed only for names that are not registered (test tools)
 */
function socketAuth(socket, next) {
  const a = socket.handshake.auth || (socket.handshake.auth = {});
  if (a.token) {
    const name = userFromToken(a.token);
    if (!name) return next(new Error('not logged in'));
    a.user = name;
    delete a.username;
    return next();
  }
  const claimed = cleanName(a.user || a.username);
  if (claimed && db.getUser(claimed)) return next(new Error('not logged in'));
  next();
}

/**
 * Express middleware for /poll (Protocol 2), same rules as socketAuth.
 * With a token, the ?user= of a poll and the "from" of a sent message must be
 * the logged-in user.
 */
function pollAuth(req, res, next) {
  const token = req.get('authorization');
  const deny = (code, reason) => res.status(code).json({ type: 'error', id: null, reason: reason });

  if (token) {
    const user = userFromToken(token);
    if (!user) return deny(401, 'not logged in');
    if (req.method === 'GET' && req.query.user !== undefined && cleanName(req.query.user) !== user) {
      return deny(403, 'user does not match your login');
    }
    req.query.user = user;
    req.loggedInUser = user;
    return next();
  }
  // No token: a registered name may not be used.
  const claimed = cleanName(req.query.user);
  if (claimed && db.getUser(claimed)) return deny(401, 'not logged in');
  next();
}

/**
 * For POST /poll/send the body is parsed inside the polling router, so the
 * "from" check runs after it. Mounted from index.js as a second guard.
 */
function pollSendGuard(req, res, next) {
  const from = req.body && typeof req.body.from === 'string' ? cleanName(req.body.from) : '';
  if (req.loggedInUser) {
    if (from && from !== req.loggedInUser) {
      return res.status(403).json({ type: 'error', id: req.body.id || null, reason: 'from does not match your login' });
    }
  } else if (from && db.getUser(from)) {
    return res.status(401).json({ type: 'error', id: req.body.id || null, reason: 'not logged in' });
  }
  next();
}

module.exports = {
  createAuthRouter,
  socketAuth,
  pollAuth,
  pollSendGuard,
  userFromToken,
  USERNAME_RE,
};
