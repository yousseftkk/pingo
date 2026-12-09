/**
 * nearfar.js — Shaza's metric: "Network conditions: delay when the phone is
 * near vs far from the Wi-Fi router".
 *
 * The phone page (client/near-far.html) sends small pings and times the round
 * trip with its own clock (phone -> laptop -> phone, so no clock sync needed):
 *
 *   WebSocket: namespace "/nearfar", event "nf-ping" {n, t}  -> callback echoes it back
 *   HTTP:      GET /api/nearfar/ping?n=..                    -> {n}
 *
 * A separate namespace keeps the test out of the chat statistics and the
 * "active connections" count. Results are POSTed to /api/nearfar and saved
 * in SQLite (table nearfar), so they can be copied into the PDF later:
 *
 *   GET  /api/nearfar          -> last 50 results (newest first)
 *   POST /api/nearfar          -> save one result
 */
const express = require('express');
const db = require('./db');
const { userFromToken } = require('./auth');

function num(x) {
  return typeof x === 'number' && isFinite(x) ? Math.round(x * 10) / 10 : null;
}
function str(x, max) {
  return typeof x === 'string' ? x.trim().slice(0, max) : '';
}

function attachNearFar(io, app) {
  // ---- WebSocket ping: only logged-in phones may use it
  const ns = io.of('/nearfar');
  ns.use(function (socket, next) {
    const user = userFromToken((socket.handshake.auth || {}).token);
    if (!user) return next(new Error('not logged in'));
    socket.data.username = user;
    next();
  });
  ns.on('connection', function (socket) {
    socket.on('nf-ping', function (data, reply) {
      if (typeof reply === 'function') reply(data);   // echo straight back: pure network time
    });
  });

  // ---- HTTP ping + results
  const router = express.Router();
  router.use(express.json({ limit: '8kb' }));

  router.get('/ping', function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json({ n: Number(req.query.n) || 0 });
  });

  router.get('/', function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json(db.listNearFar());
  });

  router.post('/', function (req, res) {
    const user = userFromToken(req.get('authorization'));
    if (!user) return res.status(401).json({ error: 'not logged in' });
    const b = req.body || {};
    const protocol = b.protocol === 'http' ? 'http' : 'websocket';
    const place = str(b.place, 40);
    if (!place) return res.status(400).json({ error: 'place is required (e.g. near / far)' });
    db.saveNearFar({
      time: Date.now(),
      device: user,
      place: place,
      distance: str(b.distance, 80),
      protocol: protocol,
      sent: num(b.sent),
      received: num(b.received),
      avgMs: num(b.avgMs),
      medianMs: num(b.medianMs),
      minMs: num(b.minMs),
      maxMs: num(b.maxMs),
      jitterMs: num(b.jitterMs),
    });
    res.json({ ok: true });
  });

  app.use('/api/nearfar', router);
}

module.exports = { attachNearFar };
