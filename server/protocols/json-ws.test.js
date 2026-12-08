const assert = require('assert');
const { createHandler } = require('./json-ws');

function setup() {
  const sent = { youssef: [], jana: [], shaza: [] };
  const calls = [];            // every store.add call
  const copies = [];           // copies actually stored
  const marks = [];            // every store.markReceived call
  const ids = new Set();
  const store = {
    markReceived: function (user, seq) { marks.push({ user: user, seq: seq }); },
    add: function (msg, recipients) {
      calls.push({ msg: msg, recipients: recipients });
      if (ids.has(msg.id)) return { duplicate: true, storedAt: 0 };
      ids.add(msg.id);
      recipients.forEach(function (r) { copies.push({ id: msg.id, to: r }); });
      return { duplicate: false, storedAt: Date.now() };
    },
  };
  const h = createHandler({
    store: store,
    deliver: function (user, msg) { sent[user].push(msg); },
    getGroupMembers: function (id) { return id === 'g-1' ? ['jana', 'youssef', 'shaza'] : null; },
  });
  return { h: h, sent: sent, calls: calls, copies: copies, marks: marks };
}

// 1. Private message: saved for jana, sender gets "received"
{
  const { h, sent, calls, copies } = setup();
  const msg = { type: 'message', id: 'youssef-1-1', from: 'youssef', to: 'jana', text: 'hi', time: 1 };
  h.handle(JSON.stringify(msg), 'youssef');
  assert.deepStrictEqual(calls[0].recipients, ['jana']);
  assert.deepStrictEqual(sent.youssef[0], { type: 'ack', id: 'youssef-1-1', status: 'received' });
  console.log('1 private message + ack:         ok');

  // 2. Resend with the same id: only one stored copy, still acked
  h.handle(JSON.stringify(msg), 'youssef');
  assert.strictEqual(copies.length, 1);
  assert.strictEqual(sent.youssef.length, 2);
  assert.strictEqual(sent.youssef[1].status, 'received');
  console.log('2 duplicate: one copy, re-acked:  ok');

  // 3. Receiver confirms delivery: the sender is told
  h.handle({ type: 'ack', id: 'youssef-1-1', status: 'delivered' }, 'jana');
  assert.deepStrictEqual(sent.youssef[2], { type: 'ack', id: 'youssef-1-1', status: 'delivered' });
  console.log('3 delivered ack forwarded:       ok');
}

// 4. Invalid message: error, nothing stored
{
  const { h, sent, calls } = setup();
  h.handle({ type: 'message', id: 'youssef-2-1', from: 'youssef', text: 'hi', time: 1 }, 'youssef');
  assert.strictEqual(calls.length, 0);
  assert.deepStrictEqual(sent.youssef[0], { type: 'error', id: 'youssef-2-1', reason: 'missing field: to' });
  console.log('4 invalid message -> error:      ok');
}

// 5. Pretending to be someone else is rejected
{
  const { h, sent, calls } = setup();
  h.handle({ type: 'message', id: 'jana-1-1', from: 'jana', to: 'shaza', text: 'hi', time: 1 }, 'youssef');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(sent.youssef[0].type, 'error');
  console.log('5 fake "from" rejected:          ok');
}

// 6. Group message: recipients are the other members, one ack to the sender
{
  const { h, sent, calls } = setup();
  h.handle({ type: 'group_message', id: 'youssef-3-1', from: 'youssef', groupId: 'g-1', text: 'team', time: 1 }, 'youssef');
  assert.deepStrictEqual(calls[0].recipients, ['jana', 'shaza']);
  assert.strictEqual(sent.youssef.length, 1);
  assert.strictEqual(sent.youssef[0].type, 'ack');
  console.log('6 group message recipients:      ok');
}

// 7. A client-sent seq is removed before saving
{
  const { h, calls } = setup();
  h.handle({ type: 'message', id: 'youssef-4-1', from: 'youssef', to: 'jana', text: 'hi', time: 1, seq: 99 }, 'youssef');
  assert.strictEqual(calls[0].msg.seq, undefined);
  console.log('7 client seq stripped:           ok');
}

// 8. Delivered ack with seq calls markReceived and still tells the sender
{
  const { h, sent, marks } = setup();
  h.handle({ type: 'message', id: 'youssef-5-1', from: 'youssef', to: 'jana', text: 'hi', time: 1 }, 'youssef');
  h.handle({ type: 'ack', id: 'youssef-5-1', status: 'delivered', seq: 7 }, 'jana');
  assert.deepStrictEqual(marks, [{ user: 'jana', seq: 7 }]);
  assert.deepStrictEqual(sent.youssef[1], { type: 'ack', id: 'youssef-5-1', status: 'delivered' });
  console.log('8 delivered ack with seq:        ok');
}

// 9. Unknown group is rejected
{
  const { h, sent, calls } = setup();
  h.handle({ type: 'group_message', id: 'youssef-6-1', from: 'youssef', groupId: 'g-9', text: 'x', time: 1 }, 'youssef');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(sent.youssef[0].reason, 'unknown group: g-9');
  console.log('9 unknown group rejected:        ok');
}

// 10. Only group members may send to the group
{
  const { h, sent, calls } = setup();
  const outsider = { type: 'group_message', id: 'x-1-1', from: 'x', groupId: 'g-1', text: 'hi', time: 1 };
  sent.x = [];
  h.handle(outsider, 'x');
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(sent.x[0].type, 'error');
  assert.strictEqual(sent.x[0].reason, 'you are not a member of group g-1');
  console.log('10 non-member cannot send to group: ok');
}

// 11. With the real store, each receiver gets their own seq (1, 2, 3 per mailbox)
{
  const MessageStore = require('../core/messageStore');
  const store = new MessageStore();
  const h = createHandler({
    store: store,
    deliver: function () {},
    getGroupMembers: function (id) { return id === 'g-1' ? ['jana', 'youssef', 'shaza'] : null; },
  });
  h.handle({ type: 'message', id: 'jana-1-1', from: 'jana', to: 'shaza', text: 'private', time: 1 }, 'jana');
  h.handle({ type: 'group_message', id: 'youssef-9-1', from: 'youssef', groupId: 'g-1', text: 'one', time: 1 }, 'youssef');
  h.handle({ type: 'group_message', id: 'youssef-9-2', from: 'youssef', groupId: 'g-1', text: 'two', time: 1 }, 'youssef');
  const seqs = function (u) { return store.getSince(u, 0).map(function (e) { return e.seq; }); };
  assert.deepStrictEqual(seqs('shaza'), [1, 2, 3]);   // private + 2 group messages, own counter
  assert.deepStrictEqual(seqs('jana'), [1, 2]);       // only the 2 group messages
  assert.deepStrictEqual(seqs('youssef'), []);        // the sender gets no copy
  console.log('11 each receiver has own seq:       ok');
}

console.log('All tests passed');
