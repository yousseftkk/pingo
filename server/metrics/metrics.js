/**
 * metrics.js — live server statistics (active connections, messages per
 * second, data sent), split by protocol so WebSocket and polling can be
 * compared side by side.
 *
 * How each number is measured:
 *  - Active connections
 *      WebSocket: a socket counts from "connect" until "disconnect".
 *      Polling:   there is no open connection, so a polling phone counts as
 *                 active if it polled in the last POLLER_TIMEOUT_MS.
 *  - Rates (messages/s, bytes/s, requests/s): sum of events in the last
 *    WINDOW_MS, divided by the window length (a sliding window).
 *  - Bytes: WebSocket = Socket.IO packets in/out; polling = full HTTP
 *    request/response INCLUDING headers.
 *  - Server wait: time a message sat on the server between being stored and
 *    being handed to the recipient (WebSocket ~0 ms, polling up to 1 s).
 */

const WINDOW_MS = 5000;          // rates are averaged over the last 5 s
const POLLER_TIMEOUT_MS = 3000;  // 3 missed polls (1 s each) = gone
const LATENCY_SAMPLES = 200;     // keep the last 200 delivery times per protocol
const PROTOCOLS = ['websocket', 'polling'];

function emptyTotals() {
  return { messagesIn: 0, messagesOut: 0, bytesIn: 0, bytesOut: 0, requests: 0 };
}

class Metrics {
  constructor(store) {
    this.store = store;
    this.wsSockets = new Map(); // socket id -> user
    this.pollers = new Map();   // user -> time of last poll
    this.results = [];          // latency tests reported by phones
    this.reset();
  }

  /** Zero the counters (connections are kept: they are live state, not counters). */
  reset() {
    this.startedAt = Date.now();
    this.events = []; // { t, proto, field, amount } for the sliding window
    this.totals = {};
    this.latency = {};
    for (const p of PROTOCOLS) {
      this.totals[p] = emptyTotals();
      this.latency[p] = [];
    }
  }

  /** Add `amount` to a counter, e.g. record('polling', 'bytesOut', 312). */
  record(proto, field, amount) {
    if (!amount) return;
    this.totals[proto][field] += amount;
    this.events.push({ t: Date.now(), proto: proto, field: field, amount: amount });
  }

  // ------------------------------------------------------------ connections
  wsOpened(socketId, user) { this.wsSockets.set(socketId, user); }
  wsClosed(socketId) { this.wsSockets.delete(socketId); }
  pollerSeen(user) { this.pollers.set(user, Date.now()); }

  activePollers() {
    const now = Date.now();
    const users = [];
    for (const [user, last] of this.pollers) {
      if (now - last <= POLLER_TIMEOUT_MS) users.push(user);
      else this.pollers.delete(user); // timed out -> forget
    }
    return users;
  }

  /** How long a message waited on the server before reaching the recipient. */
  recordDelivery(proto, ms) {
    const list = this.latency[proto];
    list.push(ms);
    if (list.length > LATENCY_SAMPLES) list.shift();
  }

  /** A phone ran the latency test and sent us its result. */
  addResult(result) {
    this.results.push(result);
    if (this.results.length > 50) this.results.shift();
  }

  // --------------------------------------------------------------- snapshot
  /** Everything the stats page shows, as one JSON object. */
  snapshot() {
    const now = Date.now();
    // Drop events that fell out of the sliding window.
    while (this.events.length && now - this.events[0].t > WINDOW_MS) this.events.shift();

    const perSecond = {};
    for (const p of PROTOCOLS) perSecond[p] = emptyTotals();
    for (const e of this.events) perSecond[e.proto][e.field] += e.amount;
    for (const p of PROTOCOLS) {
      for (const k of Object.keys(perSecond[p])) {
        perSecond[p][k] = Math.round((perSecond[p][k] / (WINDOW_MS / 1000)) * 10) / 10;
      }
    }

    const avgWait = {};
    for (const p of PROTOCOLS) {
      const l = this.latency[p];
      avgWait[p] = l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null;
    }

    const wsUsers = Array.from(new Set(this.wsSockets.values()));
    const pollUsers = this.activePollers();

    return {
      time: now,
      uptimeSec: Math.round((now - this.startedAt) / 1000),
      windowSec: WINDOW_MS / 1000,
      connections: {
        websocket: this.wsSockets.size,
        polling: pollUsers.length,
        total: this.wsSockets.size + pollUsers.length,
        users: wsUsers.map(u => ({ user: u, protocol: 'websocket' }))
          .concat(pollUsers.map(u => ({ user: u, protocol: 'polling' }))),
      },
      perSecond: perSecond,
      totals: this.totals,
      avgServerWaitMs: avgWait,
      pending: this.store.pendingCounts(),
      results: this.results.slice(-10),
    };
  }
}

module.exports = Metrics;
