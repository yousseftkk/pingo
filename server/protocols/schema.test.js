const { validate } = require('./schema');

const good = {
  type: 'message',
  id: 'youssef-1-1',
  from: 'youssef',
  to: 'jana',
  text: 'مرحبا "hi" {x} | \\ \\n \\t',
  time: Date.now(),
};

// Copy of good without the "to" field
const noTo = { ...good };
delete noTo.to;

const groupMsg = {
  type: 'group_message',
  id: 'youssef-1-2',
  from: 'youssef',
  groupId: 'g-1',
  text: 'hello team',
  time: Date.now(),
};

console.log('1 valid object:       ', validate(good).ok);
console.log('2 valid JSON string:  ', validate(JSON.stringify(good)).ok);
console.log('3 missing field:      ', validate(noTo).reason);
console.log('4 wrong type:         ', validate({ ...good, time: 'now' }).reason);
console.log('5 bad JSON:           ', validate('not json').reason);
console.log('6 unknown type:       ', validate({ type: 'wat' }).reason);
console.log('7 empty text:         ', validate({ ...good, text: '' }).reason);
console.log('8 special chars kept: ', validate(JSON.stringify(good)).msg.text === good.text);
console.log('9 valid group message:', validate(groupMsg).ok);
console.log('10 create_group ok:   ', validate({ type: 'create_group', id: 'a-1', from: 'jana', name: 'Team', members: ['youssef'] }).ok);
console.log('11 members not array: ', validate({ type: 'create_group', id: 'a-1', from: 'jana', name: 'Team', members: 'youssef' }).reason);