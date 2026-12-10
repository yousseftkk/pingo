// Validates Pingo Protocol 1 messages (see docs/protocol-json.md)

// Required fields and their types, for each message type
const SCHEMAS = {
  message:       { id: 'string', from: 'string', to: 'string', text: 'string', time: 'number' },
  ack:           { id: 'string', status: 'string' },
  error:         { id: 'string', reason: 'string' },
  create_group:  { id: 'string', from: 'string', name: 'string', members: 'array' },
  join_group:    { id: 'string', from: 'string', groupId: 'string' },
  leave_group:   { id: 'string', from: 'string', groupId: 'string' },
  group_info:    { groupId: 'string', name: 'string', members: 'array' },
  group_message: { id: 'string', from: 'string', groupId: 'string', text: 'string', time: 'number' },
};

// Optional fields: if present, they must have the right type.
// seq is added by the server on messages it sends out, and by a phone on a "delivered" ack.
const OPTIONAL = {
  message:       { seq: 'number' },
  group_message: { seq: 'number' },
  ack:           { seq: 'number' },
};

// Like typeof, but tells arrays apart from objects
function typeOf(v) {
  return Array.isArray(v) ? 'array' : typeof v;
}

// Takes a JSON string or an object.
// Returns { ok: true, msg } or { ok: false, reason }
function validate(raw) {
  let msg = raw;

  // If it is a string, parse it as JSON first
  if (typeof raw === 'string') {
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: 'invalid JSON' };
    }
  }

  // Must be a plain object
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, reason: 'message must be an object' };
  }

  // Must have a known type
  const schema = SCHEMAS[msg.type];
  if (!schema) {
    return { ok: false, reason: 'unknown type: ' + msg.type };
  }

  // Check every required field exists and has the right type
  for (const field of Object.keys(schema)) {
    if (msg[field] === undefined) {
      return { ok: false, reason: 'missing field: ' + field };
    }
    if (typeOf(msg[field]) !== schema[field]) {
      return { ok: false, reason: 'field ' + field + ' must be a ' + schema[field] };
    }
  }

  // Optional fields: if present, they must have the right type
  const optional = OPTIONAL[msg.type] || {};
  for (const field of Object.keys(optional)) {
    if (msg[field] !== undefined && typeOf(msg[field]) !== optional[field]) {
      return { ok: false, reason: 'field ' + field + ' must be a ' + optional[field] };
    }
  }

  // Text must not be empty
  if ((msg.type === 'message' || msg.type === 'group_message') && msg.text.length === 0) {
    return { ok: false, reason: 'text must not be empty' };
  }

  // Group members must all be strings
  if (msg.type === 'create_group' || msg.type === 'group_info') {
    if (!msg.members.every(function (m) { return typeof m === 'string'; })) {
      return { ok: false, reason: 'members must be strings' };
    }
  }

  return { ok: true, msg: msg };
}

module.exports = { validate };
