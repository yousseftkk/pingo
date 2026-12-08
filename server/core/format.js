/**
 * format.js — checks messages against the team's Protocol 1 format
 * (docs/protocol-json.md), so Protocol 2 carries exactly the same messages.
 *
 *   message: { type: "message", id: "<user>-<timestamp>-<counter>", from, to, text, time }
 *   ack:     { type: "ack",   id, status: "received" }
 *   error:   { type: "error", id, reason }
 *
 * The text is carried as a JSON string, so Arabic, quotes, braces, pipes,
 * backslashes, "\n" typed as characters and real new lines all survive:
 * JSON.stringify escapes them on the sender, JSON.parse restores them exactly.
 *
 * When the branches are merged, keep only one copy of this check.
 */

const MAX_TEXT = 5000; // characters

/**
 * @returns {string|null} the reason the message is invalid, or null if it is valid
 */
function validateMessage(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'message must be a JSON object';
  for (const field of ['type', 'id', 'from', 'to', 'text', 'time']) {
    if (m[field] === undefined || m[field] === null || m[field] === '') return 'missing field: ' + field;
  }
  if (m.type !== 'message') return 'type must be "message"';
  for (const field of ['id', 'from', 'to', 'text']) {
    if (typeof m[field] !== 'string') return field + ' must be a string';
  }
  if (m.id.length > 100 || m.from.length > 50 || m.to.length > 50) return 'id/from/to too long';
  if (m.text.length > MAX_TEXT) return 'text longer than ' + MAX_TEXT + ' characters';
  if (typeof m.time !== 'number' || !isFinite(m.time)) return 'time must be a number';
  return null;
}

/** Keep only the agreed fields (drops anything extra a client sent). */
function cleanMessage(m) {
  return { type: 'message', id: m.id, from: m.from, to: m.to, text: m.text, time: m.time };
}

function ack(id) {
  return { type: 'ack', id: id, status: 'received' };
}

function error(id, reason) {
  return { type: 'error', id: typeof id === 'string' ? id : null, reason: reason };
}

module.exports = { validateMessage, cleanMessage, ack, error, MAX_TEXT };
