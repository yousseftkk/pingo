/**
 * statsRoutes.js — how the stats reach the screen.
 *
 *  1. Live push: the stats page connects to the Socket.IO namespace "/stats"
 *     and receives a fresh snapshot every second (no page reload needed).
 *     A separate namespace means the stats page itself is NOT counted as a
 *     chat connection.
 *  2. HTTP API (used by the comparison script and the phone latency test):
 *       GET  /api/stats          -> current snapshot (JSON)
 *       POST /api/stats/reset    -> zero the counters before a measurement
 *       POST /api/results        -> a phone reports its latency-test result
 */
const express = require('express');

const PUSH_INTERVAL_MS = 1000;

function attachStatsStream(statsNamespace, metrics) {
  statsNamespace.on('connection', function (socket) {
    socket.emit('stats', metrics.snapshot()); // show numbers right away
  });
  setInterval(function () {
    if (statsNamespace.sockets.size > 0) statsNamespace.emit('stats', metrics.snapshot());
  }, PUSH_INTERVAL_MS);
}

function createStatsRouter(metrics) {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));

  router.get('/stats', function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json(metrics.snapshot());
  });

  router.post('/stats/reset', function (req, res) {
    metrics.reset();
    res.json({ ok: true });
  });

  router.post('/results', function (req, res) {
    const b = req.body || {};
    if (b.protocol !== 'websocket' && b.protocol !== 'polling') {
      return res.status(400).json({ error: 'protocol must be websocket or polling' });
    }
    const num = function (x) { return typeof x === 'number' && isFinite(x) ? Math.round(x) : null; };
    metrics.addResult({
      time: Date.now(),
      device: String(b.device || '?').slice(0, 50),
      protocol: b.protocol,
      samples: num(b.samples),
      avgMs: num(b.avgMs),
      minMs: num(b.minMs),
      maxMs: num(b.maxMs),
      bytes: num(b.bytes),
    });
    res.json({ ok: true });
  });

  return router;
}

module.exports = { attachStatsStream, createStatsRouter };
