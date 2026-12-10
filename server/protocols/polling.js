/**
 * polling.js — PROTOCOL 2: chat over plain HTTP polling.
 *
 * Idea: the phone never keeps a connection open. Instead it asks the server
 * once every second: "any new messages for me?" (short polling).
 *
 * Routes (all bodies are JSON, UTF-8):
 *
 *   GET  /poll/messages?user=<name>&since=<lastSeq>&receipts=<lastReceipt>
 *        -> 200 { type: "messages", messages: [ {...message, seq}, ... ], lastSeq: <n>,
 *                 delivered: ["<id>", ...], lastReceipt: <r> }
 *        Each message is the Protocol 1 message plus "seq" (its number in the
 *        recipient's mailbox).
 *        "since" = the highest seq this phone already has. It doubles as an ACK:
 *        by asking for "after 12" the phone tells the server it has 1..12.
 *        "receipts" works the same way for ✓✓: the server numbers the delivered
 *        notices for this phone's OWN sent messages (1, 2, 3...), returns the
 *        ids of those after <lastReceipt> in "delivered", and forgets the ones
 *        the phone has confirmed. "delivered" is left out when it is empty, and
 *        both fields are left out if the phone did not send "receipts".
 *
 *   POST /poll/send      body: { type:"message", id, from, to, text, time }
 *        -> 200 { type: "ack", id, status: "received" }
 *        -> 400 { type: "error", id, reason: "<why>" }
 *        The phone keeps re-sending the same message (same id) until it gets
 *        the ack. The store ignores a repeated id, so a retry never duplicates.
 *
 * Rules that give "no loss / no duplication":
 *   1. Server keeps every message in the recipient's mailbox; answering a poll
 *      does NOT remove it. Only the phone's next "since" says it arrived.
 *   2. Phone ignores any seq <= its lastSeq.
 *   3. Sender retries until ack; server de-duplicates by id.
 *
 * Offline sync comes for free: a phone back from airplane mode just polls
 * again with its old lastSeq and gets everything it missed in one response.
 */
const express = require('express');
const MessageStore = require('../core/messageStore');
const format = require('../core/format');
const { handleGroupRequest } = require('../groupHandler');
const { getGroupMembers } = require('../groups');
const { validate } = require('./schema');

const PROTOCOL = 'polling';

/**
 * Count the bytes of every HTTP request/response on these routes, including
 * HTTP headers — header overhead is exactly what makes polling expensive,
 * so it must be in the comparison.
 */
function countHttpBytes(metrics) {
  return function (req, res, next) {
    // Request: request line + headers + body.
    let reqBytes = Buffer.byteLength(req.method + ' ' + req.originalUrl + ' HTTP/1.1\r\n');
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      reqBytes += Buffer.byteLength(req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\r\n');
    }
    reqBytes += 2 + (Number(req.headers['content-length']) || 0);
    metrics.record(PROTOCOL, 'bytesIn', reqBytes);
    metrics.record(PROTOCOL, 'requests', 1);

    // Response: count body chunks as they are written, headers when finished.
    let bodyBytes = 0;
    const size = function (chunk, encoding) {
      return Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    };
    const write = res.write;
    const end = res.end;
    res.write = function (chunk, encoding) {
      if (chunk) bodyBytes += size(chunk, encoding);
      return write.apply(res, arguments);
    };
    res.end = function (chunk, encoding) {
      if (chunk && typeof chunk !== 'function') bodyBytes += size(chunk, encoding);
      return end.apply(res, arguments);
    };
    res.on('finish', function () {
      // res._header holds the exact status line + headers Node sent.
      const headerBytes = Buffer.byteLength(res._header || '');
      metrics.record(PROTOCOL, 'bytesOut', headerBytes + bodyBytes);
    });
    next();
  };
}

/** Read and check the `user` query parameter. */
function getUser(req) {
  const user = typeof req.query.user === 'string' ? req.query.user.trim() : '';
  return user && user.length <= 50 ? user : null;
}

/**
 * Build the Express router for Protocol 2.
 * @param {{store: MessageStore, metrics: object}} deps
 */
function createPollingRouter(deps) {
  const store = deps.store;
  const metrics = deps.metrics;
  const router = express.Router();

  router.use(countHttpBytes(metrics));
  router.use(express.json({ limit: '64kb' }));

  // A phone must never get a cached (old) answer to "any new messages?".
  router.use(function (req, res, next) {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // ------------------------------------------------------ delivered receipts
  // A WebSocket sender gets its "delivered" ack pushed at once. A polling
  // sender has no open connection, so its receipts wait here and ride along
  // with its next poll.  sender -> { n: last receipt number, items: [{ n, id }] }
  const receipts = new Map();

  // The store tells us whenever any phone (either protocol) confirms messages.
  store.on('received', function (user, entries) {
    for (const e of entries) {
      const sender = e.msg.from;
      if (!receipts.has(sender)) receipts.set(sender, { n: 0, items: [] });
      const r = receipts.get(sender);
      r.n += 1;
      r.items.push({ n: r.n, id: e.msg.id }); // a group message gives one per member
    }
  });

  /** Receipts for `user` after `after`; the ones up to `after` are confirmed and dropped. */
  function takeReceipts(user, after) {
    const r = receipts.get(user);
    if (!r) return { delivered: [], lastReceipt: 0 };
    // After a server restart these numbers start again from 1 while the phone
    // still has its old, higher cursor: move the waiting receipts above it so
    // they are not mistaken for already-confirmed ones (Shaza).
    if (after > r.n) {
      for (const x of r.items) x.n += after;
      r.n += after;
    }
    r.items = r.items.filter(function (x) { return x.n > after; });
    return { delivered: r.items.map(function (x) { return x.id; }), lastReceipt: r.n };
  }

  // Which server run is this? (changes at every restart; the phone resets its numbers if it differs)
  router.get('/boot', function (req, res) { res.json({ boot: store.bootId }); });

  // ---------------------------------------------------------------- receive
  router.get('/messages', function (req, res) {
    const user = getUser(req);
    if (!user) return res.status(400).json(format.error(null, 'missing field: user'));

    const since = Math.max(0, parseInt(req.query.since, 10) || 0);

    // This poll proves the phone is alive (polling has no open connection
    // to count, so "active" = polled in the last few seconds).
    metrics.pollerSeen(user);
    // ...and proves it already holds everything up to `since`.
    store.markReceived(user, since);

    const entries = store.getSince(user, since);
    const now = Date.now();
    for (const entry of entries) {
      // First time this entry leaves the server: record how long it waited.
      if (entry.deliveredAt === null) {
        entry.deliveredAt = now;
        metrics.recordDelivery(PROTOCOL, now - entry.storedAt);
      }
    }
    metrics.record(PROTOCOL, 'messagesOut', entries.length);

    const body = {
      type: 'messages',
      messages: entries.map(MessageStore.toWire),
      lastSeq: store.lastSeq(user),
      boot: store.bootId,
    };

    // ✓✓ for this phone's own messages (only for phones that ask for receipts).
    if (req.query.receipts !== undefined) {
      const after = Math.max(0, parseInt(req.query.receipts, 10) || 0);
      const r = takeReceipts(user, after);
      if (r.delivered.length > 0) body.delivered = r.delivered;
      body.lastReceipt = r.lastReceipt;
    }

    res.json(body);
  });

  // ------------------------------------------------------------------- send
  router.post('/send', function (req, res) {
    const body = req.body;

    if (body && ['create_group', 'join_group', 'leave_group', 'group_message'].includes(body.type)) {
      const checked = validate(body);

      if (!checked.ok) {
        return res.status(400).json(format.error(body.id, checked.reason));
      }

      const user = body.from;

      if (!user.trim() || user.length > 50 || user !== user.trim()) {
        return res.status(400).json(format.error(body.id, 'invalid username'));
      }

      metrics.pollerSeen(user);

      if (body.type === 'create_group' || body.type === 'join_group' || body.type === 'leave_group') {
        let response;

        handleGroupRequest(body, user, function (recipient, msg) {
          response = msg;
        }, {
          add: function (msg, recipients) {
            const result = store.add(msg, recipients);
            if (!result.duplicate) metrics.record(PROTOCOL, 'messagesIn', 1);
            return result;
          }
        });

        return res.status(response.type === 'error' ? 400 : 200).json(response);
      }

      const members = getGroupMembers(body.groupId);

      if (!members) {
        return res.status(400).json(format.error(body.id, 'unknown group'));
      }

      if (!members.includes(user)) {
        return res.status(400).json(format.error(body.id, 'not a group member'));
      }

      if (!body.id.trim() || body.id.length > 100 ||
          body.text.length > format.MAX_TEXT || !Number.isFinite(body.time)) {
        return res.status(400).json(format.error(body.id, 'invalid group message'));
      }

      const msg = {
        type: 'group_message',
        id: body.id,
        from: user,
        groupId: body.groupId,
        text: body.text,
        time: body.time
      };

      const result = store.add(msg, members.filter(m => m !== user));

      if (!result.duplicate) metrics.record(PROTOCOL, 'messagesIn', 1);

      return res.json(format.ack(msg.id));
    }

    const reason = format.validateMessage(req.body);
    if (reason) return res.status(400).json(format.error(req.body && req.body.id, reason));

    const msg = format.cleanMessage(req.body);
    metrics.pollerSeen(msg.from);

    const result = store.add(msg);
    if (!result.duplicate) metrics.record(PROTOCOL, 'messagesIn', 1);

    // Same ack for a first send and for a retry: either way the server has it.
    res.json(format.ack(msg.id));
  });

  // Bad JSON body (e.g. broken encapsulation) -> clear JSON error, server keeps running.
  router.use(function (err, req, res, next) {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json(format.error(null, 'body is not valid JSON'));
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json(format.error(null, 'message too large'));
    }
    next(err);
  });

  return router;
}

module.exports = { createPollingRouter };
