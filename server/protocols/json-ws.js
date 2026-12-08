// Pingo Protocol 1 server logic: validate, ack, ignore duplicates, forward.
// It does not open any sockets itself. The server (Jana's) gives it two functions:
//   deliver(username, msg)  sends msg to that user if they are online
//   store.add(msg, to)      saves msg for that receiver (Youssef Ahmad's shared store)

const { validate } = require('./schema');

function createHandler({ store, deliver, getGroupMembers }) {
  const seen = new Set();      // ids already accepted (duplicate check)
  const origin = new Map();    // message id -> username of the sender

  function reject(user, raw, reason) {
    let id = '';
    try {
      const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (o && typeof o.id === 'string') id = o.id;
    } catch (e) { /* no id available */ }
    deliver(user, { type: 'error', id: id, reason: reason });
  }

  // raw = what the client sent, user = the username of that client's connection
  function handle(raw, user) {
    const result = validate(raw);
    if (!result.ok) { reject(user, raw, result.reason); return; }
    const msg = result.msg;
set seq

    // A receiver confirming delivery: pass it on to the original sender    if (msg.type === 'ack') {
      if (msg.status === 'delivered') {
        // cumulative: "this phone has everything up to msg.seq" (Youssef Ahmad's store)
        if (typeof msg.seq === 'number') store.markReceived(user, msg.seq);
        const sender = origin.get(msg.id);
        if (sender) deliver(sender, { type: 'ack', id: msg.id, status: 'delivered' });
      }
      return;
    }

    if (msg.type !== 'message' && msg.type !== 'group_message') {
      return;   // group create/join are handled by Jana's code
    }

    if (msg.from !== user) { reject(user, raw, 'from does not match your username'); return; }
  delete msg.seq;  

    // Duplicate (the sender resent it): ack again, but do not save or forward twice
    if (seen.has(msg.id)) {
      deliver(user, { type: 'ack', id: msg.id, status: 'received' });
      return;
    }

    // Work out who receives it
    let receivers;
    if (msg.type === 'message') {
      receivers = [msg.to];
    } else {
      const members = getGroupMembers(msg.groupId);
      if (!members) { reject(user, raw, 'unknown group: ' + msg.groupId); return; }
      receivers = members.filter(function (m) { return m !== msg.from; });
    }

    seen.add(msg.id);
    origin.set(msg.id, msg.from);

    receivers.forEach(function (r) {
      store.add(msg, r);       // save first, so it survives even if r is offline
      deliver(r, msg);         // then send it if r is online
    });

    deliver(user, { type: 'ack', id: msg.id, status: 'received' });
  }

  return { handle };
}

module.exports = { createHandler };