/**
 * index.js — starts the chat server on the laptop.
 *
 * Phones on the same Wi-Fi open  http://<laptop-IP>:3000
 * The stats screen is at         http://<laptop-IP>:3000/stats.html
 *
 * Wiring (who owns what):
 *   core/messageStore.js     shared mailbox store used by both protocols
 *   protocols/websocket.js   Protocol 1, JSON over WebSocket (Youssef Tarek: protocols/json-ws.js)
 *   protocols/polling.js     Protocol 2, HTTP polling            (Youssef Ahmad)
 *   metrics/                 live server stats                   (Youssef Ahmad)
 *   db.js, auth.js           accounts, SQLite, offline sync       (Shaza)
 *   nearfar.js               near-vs-far Wi-Fi test               (Shaza)
 */
const path = require('path');
const http = require('http');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');

const MessageStore = require('./core/messageStore');
const db = require('./db');
const { createAuthRouter, socketAuth, pollAuth, pollSendGuard } = require('./auth');
const { attachNearFar } = require('./nearfar');
const { getGroupMembers, useDatabase: loadGroupsFromDb } = require('./groups');
const Metrics = require('./metrics/metrics');
const { createPollingRouter } = require('./protocols/polling');
const { attachWebSocketProtocol } = require('./protocols/websocket');
const { attachStatsStream, createStatsRouter } = require('./metrics/statsRoutes');

const PORT = Number(process.env.PORT) || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  // Notice a phone that vanished (airplane mode) within ~9 s:
  // ping every 5 s, give up if no pong within 4 s.
  pingInterval: 5000,
  pingTimeout: 4000,
  maxHttpBufferSize: 100 * 1024,
});

// Shaza: the store writes every message to SQLite and reloads it at start-up,
// so history and each user's seq numbers survive a server restart.
const store = new MessageStore(db);
loadGroupsFromDb(db);   // group chats survive a restart too
const metrics = new Metrics(store);

// Phone web pages (HTML/CSS/JS).
app.use(express.static(path.join(__dirname, '..', 'client')));
// Until the main chat page (client/index.html) exists, "/" opens the protocol test page.
app.get('/', function (req, res) { res.redirect('/protocols.html'); });

// Accounts (Shaza): /register, /login, /logout, /me, /history.
app.use(createAuthRouter());

// Protocol 2: HTTP polling. pollAuth checks the login token first (if the phone sent one).
app.use('/poll', pollAuth);
app.post('/poll/send', express.json({ limit: '64kb' }), pollSendGuard, function (err, req, res, next) {
  // Broken JSON: same clear error the polling router gives.
  res.status(400).json({ type: 'error', id: null, reason: 'body is not valid JSON' });
});
app.use('/poll', createPollingRouter({ store: store, metrics: metrics }));

// Shaza: if a phone sends a login token, the token decides who it is,
// so nobody can pretend to be someone else (rules in auth.js -> socketAuth).
io.use(socketAuth);
// Protocol 1: WebSocket.
attachWebSocketProtocol(io, {
    store: store,
    metrics: metrics,
    getGroupMembers: getGroupMembers
});

// Live stats: push over Socket.IO "/stats" + JSON API.
attachStatsStream(io.of('/stats'), metrics);
app.use('/api', createStatsRouter(metrics));

// Near-vs-far Wi-Fi test (Shaza): ping events + results API.
attachNearFar(io, app);

// One broken request must never take the server down.
process.on('uncaughtException', function (err) {
  console.error('[server] unexpected error (server keeps running):', err);
});

server.listen(PORT, '0.0.0.0', function () {
  console.log('Chat server running. Open one of these on the phones:');
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        console.log('  http://' + net.address + ':' + PORT + '   (' + name + ')');
      }
    }
  }
  console.log('Stats page: http://localhost:' + PORT + '/stats.html');
  console.log('Database:   ' + db.file);
});
