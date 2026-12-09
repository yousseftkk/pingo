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
 */
const path = require('path');
const http = require('http');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');

const MessageStore = require('./core/messageStore');
const { getGroupMembers } = require('./groups');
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

const store = new MessageStore();
const metrics = new Metrics(store);

// Phone web pages (HTML/CSS/JS).
app.use(express.static(path.join(__dirname, '..', 'client')));
// Until the main chat page (client/index.html) exists, "/" opens the protocol test page.
app.get('/', function (req, res) { res.redirect('/protocols.html'); });

// Protocol 2: HTTP polling.
app.use('/poll', createPollingRouter({ store: store, metrics: metrics }));

// Protocol 1: WebSocket.
attachWebSocketProtocol(io, {
    store: store,
    metrics: metrics,
    getGroupMembers: getGroupMembers
});

// Live stats: push over Socket.IO "/stats" + JSON API.
attachStatsStream(io.of('/stats'), metrics);
app.use('/api', createStatsRouter(metrics));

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
});
