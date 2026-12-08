/**
 * websocket.js — PROTOCOL 1: JSON messages over a WebSocket (Socket.IO).
 *
 * >>> PLACEHOLDER. Protocol 1 is Adam's part. <<<
 * This minimal version exists only so Protocol 2 can be tested end to end
 * (a WebSocket phone chatting with a polling phone). When merging, replace
 * it with Adam's handler. For the protocol switch and the metrics to keep
 * working, his handler only needs to:
 *   - save each accepted message with  store.add(msg)
 *   - push to the recipient on         store.on('stored', ...)
 *   - call metrics.wsOpened / wsClosed / record(...)  (see below)
 *
 * Events (client <-> server), all payloads JSON:
 *   client -> "message"  {type:"message",id,from,to,text,time} reply: {type:"ack",id,status:"received"}
 *   server -> "message"  {...message, seq}                      pushed instantly
 *   client -> "sync"     {since}                                reply: [ {...message, seq}, ... ]
 *   client -> "received" {seq}                                  phone confirms it has 1..seq
 */
const MessageStore = require('../core/messageStore');
const format = require('../core/format');

const PROTOCOL = 'websocket';

/** Size of one Engine.IO packet as it goes on the wire (type char + data). */
function packetBytes(packet) {
  if (typeof packet.data === 'string') return 1 + Buffer.byteLength(packet.data);
  if (packet.data && packet.data.length) return 1 + packet.data.length;
  return 1; // ping / pong
}

function attachWebSocketProtocol(io, deps) {
  const store = deps.store;
  const metrics = deps.metrics;

  // Push every newly stored message to the recipient's room right away.
  store.on('stored', function (user, entry) {
    const room = 'user:' + user;
    const sockets = io.sockets.adapter.rooms.get(room);
    if (!sockets || sockets.size === 0) return; // offline or on polling: it waits in the mailbox
    entry.deliveredAt = entry.deliveredAt || Date.now();
    metrics.recordDelivery(PROTOCOL, entry.deliveredAt - entry.storedAt);
    metrics.record(PROTOCOL, 'messagesOut', 1);
    io.to(room).emit('message', MessageStore.toWire(entry));
  });

  io.on('connection', function (socket) {
    const user = socket.handshake.auth && typeof socket.handshake.auth.user === 'string'
      ? socket.handshake.auth.user.trim() : '';
    if (!user || user.length > 50) {
      socket.disconnect(true);
      return;
    }

    socket.join('user:' + user);
    metrics.wsOpened(socket.id, user);

    // Count bytes of every packet on this connection (for the protocol comparison).
    socket.conn.on('packet', function (p) { metrics.record(PROTOCOL, 'bytesIn', packetBytes(p)); });
    socket.conn.on('packetCreate', function (p) { metrics.record(PROTOCOL, 'bytesOut', packetBytes(p)); });

    socket.on('message', function (raw, reply) {
      if (typeof reply !== 'function') reply = function () {};
      const reason = format.validateMessage(raw);
      if (reason) return reply(format.error(raw && raw.id, reason));
      if (raw.from !== user) return reply(format.error(raw.id, 'from must be your own name'));

      const msg = format.cleanMessage(raw);
      const result = store.add(msg);
      if (!result.duplicate) metrics.record(PROTOCOL, 'messagesIn', 1);
      reply(format.ack(msg.id));
    });

    // Reconnect / protocol switch: send everything after the phone's lastSeq.
    socket.on('sync', function (data, reply) {
      if (typeof reply !== 'function') return;
      const since = data && Number(data.since) >= 0 ? Number(data.since) : 0;
      store.markReceived(user, since);
      const entries = store.getSince(user, since);
      const now = Date.now();
      for (const entry of entries) {
        if (entry.deliveredAt === null) {
          entry.deliveredAt = now;
          metrics.recordDelivery(PROTOCOL, now - entry.storedAt);
        }
      }
      metrics.record(PROTOCOL, 'messagesOut', entries.length);
      reply(entries.map(MessageStore.toWire));
    });

    socket.on('received', function (data) {
      if (data && typeof data.seq === 'number') store.markReceived(user, data.seq);
    });

    // A phone that closes the tab or loses Wi-Fi only removes ITS socket;
    // everyone else is untouched.
    socket.on('disconnect', function () {
      metrics.wsClosed(socket.id);
    });
  });
}

module.exports = { attachWebSocketProtocol };
