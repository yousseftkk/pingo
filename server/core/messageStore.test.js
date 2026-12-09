// Tests for messageStore.js.  Run: node server/core/messageStore.test.js
const assert = require('assert');
const MessageStore = require('./messageStore');

const msg = (id, from, to, text) => ({ type: 'message', id: id, from: from, to: to, text: text, time: Date.now() });

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('PASS ' + name);
}

test('add gives each recipient the next seq', () => {
  const s = new MessageStore();
  s.add(msg('a-1-1', 'a', 'b', 'one'));
  s.add(msg('a-1-2', 'a', 'b', 'two'));
  assert.deepStrictEqual(s.getSince('b', 0).map((e) => e.seq), [1, 2]);
  assert.deepStrictEqual(s.getSince('b', 1).map((e) => e.msg.text), ['two']);
});

test('each store has its own boot id (changes at every server start)', () => {
  const a = new MessageStore(), b = new MessageStore();
  assert.ok(typeof a.bootId === 'string' && a.bootId.length > 0);
  assert.notStrictEqual(a.bootId, b.bootId);
});

test('same id twice is stored once', () => {
  const s = new MessageStore();
  assert.strictEqual(s.add(msg('a-1-1', 'a', 'b', 'x')).duplicate, false);
  assert.strictEqual(s.add(msg('a-1-1', 'a', 'b', 'x')).duplicate, true);
  assert.strictEqual(s.lastSeq('b'), 1);
});

test('group: one copy per member, each in its own seq order', () => {
  const s = new MessageStore();
  s.add(msg('c-1-1', 'c', 'b', 'private'));
  s.add({ type: 'group_message', id: 'a-1-1', from: 'a', groupId: 'g', text: 'hi all', time: 1 }, ['b', 'c']);
  assert.strictEqual(s.getSince('b', 0).length, 2);
  assert.strictEqual(s.getSince('b', 1)[0].seq, 2);
  assert.strictEqual(s.getSince('c', 0)[0].seq, 1);
});

test("markReceived emits 'received' with only the newly confirmed entries", () => {
  const s = new MessageStore();
  for (let i = 1; i <= 5; i++) s.add(msg('a-1-' + i, 'a', 'b', String(i)));
  const events = [];
  s.on('received', (user, entries) => events.push([user, entries.map((e) => e.msg.id)]));

  s.markReceived('b', 2);   // confirms 1, 2
  s.markReceived('b', 2);   // nothing new
  s.markReceived('b', 1);   // lower: nothing new
  s.markReceived('b', 4);   // confirms 3, 4
  s.markReceived('b', 99);  // higher than mailbox: capped at 5, confirms 5
  s.markReceived('b', 'x'); // bad value: nothing

  assert.deepStrictEqual(events, [
    ['b', ['a-1-1', 'a-1-2']],
    ['b', ['a-1-3', 'a-1-4']],
    ['b', ['a-1-5']],
  ]);
  assert.strictEqual(s.pendingCounts().b, 0);
});

test("'received' entries give the original sender and id (for the delivered ack)", () => {
  const s = new MessageStore();
  s.add(msg('a-1-1', 'a', 'b', 'from a'));
  s.add(msg('c-1-1', 'c', 'b', 'from c'));
  const acks = [];
  s.on('received', (user, entries) => {
    for (const e of entries) acks.push({ to: e.msg.from, ack: { type: 'ack', id: e.msg.id, status: 'delivered' } });
  });
  s.markReceived('b', 2);
  assert.deepStrictEqual(acks.map((x) => x.to + ':' + x.ack.id), ['a:a-1-1', 'c:c-1-1']);
});

console.log('\nAll ' + passed + ' store tests passed');
