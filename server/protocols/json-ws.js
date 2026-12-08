// Pingo Protocol 1 server logic: validate, save through the shared store, ack.
// Server code gives this module:
//   store.add(msg, recipients)  -> { duplicate, storedAt }   (server/core/messageStore.js)
//   store.markReceived(user, seq)  records what a phone has confirmed (cumulative)
//   deliver(username, msg)      sends an ack or error to a user's socket
//   getGroupMembers(groupId)    -> array of usernames, or null if the group is unknown
// Online delivery of the message itself is done by the server from store.on('stored', ...)

const { validate } = require('./schema');

function createHandler({ store, deliver, getGroupMembers }) {
  const origin = new Map();    // message id -> username of the sender (for "delivered" acks)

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

    // A phone confirming delivery
    if (msg.type === 'ack') {
      if (msg.status === 'delivered') {
        // cumulative: "this phone has everything up to msg.seq"
        if (typeof msg.seq === 'number') store.markReceived(user, msg.seq);
        const sender = origin.get(msg.id);
        if (sender) deliver(sender, { type: 'ack', id: msg.id, status: 'delivered' });
      }
      return;
    }

    if (msg.type !== 'message' && msg.type !== 'group_message') {
      return;   // create_group / join_group are handled by Jana's code
    }

    if (msg.from !== user) { reject(user, raw, 'from does not match your username'); return; }

    delete msg.seq;                       // clients never set seq on messages

    // Work out who receives it
    let receivers;
    if (msg.type === 'message') {
      receivers = [msg.to];
    } else {
      const members = getGroupMembers(msg.groupId);
      if (!members) { reject(user, raw, 'unknown group: ' + msg.groupId); return; }
      // Only members may send to a group
      if (members.indexOf(msg.from) === -1) { reject(user, raw, 'you are not a member of group ' + msg.groupId); return; }
      receivers = members.filter(function (m) { return m !== msg.from; });
    }

    // Keep only the agreed fields (drops anything extra a client sent)
    const clean = msg.type === 'message'
      ? { type: 'message', id: msg.id, from: msg.from, to: msg.to, text: msg.text, time: msg.time }
      : { type: 'group_message', id: msg.id, from: msg.from, groupId: msg.groupId, text: msg.text, time: msg.time };

    origin.set(msg.id, msg.from);
    store.add(clean, receivers);   // if the id was already stored, the store adds nothing
    // Always send the normal ack, even when it was a duplicate (the sender resent it)
    deliver(user, { type: 'ack', id: msg.id, status: 'received' });
  }

  return { handle };
}

module.exports = { createHandler };
