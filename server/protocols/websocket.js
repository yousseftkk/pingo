/**
 * websocket.js — PROTOCOL 1: JSON messages over a WebSocket (Socket.IO).
 *
 * The protocol rules (validate, no duplicates, acks, groups, seq) live in
 * protocols/json-ws.js (Youssef Tarek). This file only connects that handler to
 * Socket.IO and to the shared message store:
 *
 *   phone --"message"--> handler.handle(raw, user) --> store.add(msg, recipients)
 *   store emits "stored" --> pushed to the recipient's room "user:<name>" at once
 *
 * Events (client <-> server), all payloads JSON:
 *   client -> "message"  any protocol message (message, group_message, or ack "delivered").
 *                        The sender's own ack/error comes back in the callback if the
 *                        phone passed one, otherwise as a "message" event.
 *   server -> "message"  {...message, seq}  pushed instantly; also acks for the sender
 *   client -> "sync"     {since}            reply: [ {...message, seq}, ... ]  (reconnect catch-up)
 *   client -> "received" {seq}              phone confirms it has 1..seq (cumulative)
 *
 * The phone connects with  io({ auth: { user: "<name>" } }).
 */
const MessageStore = require('../core/messageStore');
const { createHandler } = require('./json-ws');
const { handleGroupRequest } = require('../groupHandler');
const { getGroupMembers } = require('../groups');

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
  // Group chat (Jana) plugs in here: groupId -> array of usernames, or null if unknown.
  const getGroupMembers = deps.getGroupMembers || function () { return null; };

  // The handler runs synchronously, so for the duration of one call we know who
  // is talking and which callback (if any) the phone gave us for its answer.
  let currentUser = null;
  let currentReply = null;

  /** Send a protocol message to a user: callback for the caller's own ack/error, otherwise their room. */
  function deliver(user, msg) {
    const ownAnswer = currentReply && user === currentUser &&
      (msg.type === 'error' || (msg.type === 'ack' && msg.status === 'received'));
    if (ownAnswer) {
      const reply = currentReply;
      currentReply = null;      // one answer per call
      reply(msg);
      return;
    }
    io.to('user:' + user).emit('message', msg);
  }

  // The handler saves through this wrapper so new (non-duplicate) messages are counted.
  const countingStore = {
    add: function (msg, recipients) {
      const result = store.add(msg, recipients);
      if (!result.duplicate) metrics.record(PROTOCOL, 'messagesIn', 1);
      return result;
    },
    markReceived: function (user, seq) { store.markReceived(user, seq); },
  };

  const handler = createHandler({ store: countingStore, deliver: deliver, getGroupMembers: getGroupMembers });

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

  // A phone confirmed messages (WebSocket "delivered" ack/"received" event, or a poll's "since"):
  // tell each original sender, whichever protocol the receiver uses. In a group this is
  // one ack per member, so the sender's screen only moves a message forward and ignores repeats.
  store.on('received', function (user, entries) {
    entries.forEach(function (e) {
      io.to('user:' + e.msg.from).emit('message', { type: 'ack', id: e.msg.id, status: 'delivered' });
    });
  });

  io.on('connection', function (socket) {
    const auth = socket.handshake.auth || {};
    const name = typeof auth.user === 'string' ? auth.user : auth.username;
    const user = typeof name === 'string' ? name.trim() : '';
    if (!user || user.length > 50) {
      socket.disconnect(true);
      return;
    }
    socket.data.username = user;

    socket.join('user:' + user);
    // Tell the phone which server run this is BEFORE it syncs (see transport.js checkBoot).
    socket.emit('hello', { boot: store.bootId });
    metrics.wsOpened(socket.id, user);

    // Count bytes of every packet on this connection (for the protocol comparison).
    socket.conn.on('packet', function (p) { metrics.record(PROTOCOL, 'bytesIn', packetBytes(p)); });
    socket.conn.on('packetCreate', function (p) { metrics.record(PROTOCOL, 'bytesOut', packetBytes(p)); });

    // Every protocol message goes through the handler.
       socket.on('message', function (raw, reply) {
      currentUser = user;
      currentReply = typeof reply === 'function' ? reply : null;

      try {
        let msg;

        try {
          msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
          handler.handle(raw, user);
          return;
        }

        if (!handleGroupRequest(msg, user, deliver, countingStore)) {
          handler.handle(raw, user);
        }
      } finally {
        currentUser = null;
        currentReply = null;
      }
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

    // "typing…" hint: not a stored message, has no seq, never touches the store or the counters.
    // Fire-and-forget: if the other phone is offline it is simply dropped.
    socket.on('typing', function (data) {
      const to = data && typeof data.to === 'string' ? data.to.trim() : '';
      if (!to || to.length > 50 || to === user) return;
      const members = getGroupMembers(to);                 // null when `to` is not a group
      if (members) {
        // group: tell every OTHER member, but only if the sender is a member
        if (!members.includes(user)) return;
        members.forEach(function (m) { if (m !== user) io.to('user:' + m).emit('typing', { from: user, group: to }); });
      } else {
        io.to('user:' + to).emit('typing', { from: user });
      }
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
