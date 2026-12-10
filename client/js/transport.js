/**
 * transport.js — the phone side of BOTH protocols, behind one switch.
 *
 * The chat page only talks to ChatClient:
 *     const chat = new ChatClient('haya', { onMessage, onStatus, onAck });
 *     chat.setProtocol('polling');      // or 'websocket'
 *     chat.send('shaza', 'hello');
 *
 * Login (Shaza): pass { token } in the handlers object. The token is sent on
 * both protocols (Socket.IO auth / HTTP "Authorization" header) and the server
 * uses it to decide who the phone is. If the server says the token is no
 * longer valid, handlers.onAuthFail() is called (the page shows the login).
 *
 * ChatClient owns the rules that are the SAME for both protocols:
 *   - lastSeq: highest message number received (saved in localStorage), so a
 *     reload, a reconnect or a protocol switch continues exactly where it stopped.
 *   - receive(): accepts message seq = lastSeq + 1 only. Older = duplicate
 *     (ignored). A jump = something is missing, so ask the server again.
 *   - outbox: messages wait here until the server acks them; on failure they
 *     are re-sent with the SAME id (the server ignores the repeat).
 *
 * The two transport classes only know how to move bytes:
 *   WebSocketTransport  one open connection; server PUSHES messages.
 *   PollingTransport    no open connection; phone ASKS every second.
 */
(function () {
  'use strict';

  const POLL_INTERVAL_MS = 1000;
  const REQUEST_TIMEOUT_MS = 5000;
  const RETRY_DELAY_MS = 1500;

  /** Unique message id in the team format: username-timestamp-counter. */
  let idCounter = 0;
  function newId(user) {
    idCounter += 1;
    return user + '-' + Date.now() + '-' + idCounter;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /** fetch() that gives up after `ms` (a phone in airplane mode never answers). */
  function fetchWithTimeout(url, options, ms) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, ms);
    const opts = Object.assign({}, options, { signal: controller.signal });
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }

  // ======================================================================
  // Protocol 2: HTTP polling
  // ======================================================================
  class PollingTransport {
    constructor(client) {
      this.client = client;
      this.running = false;
      this.timer = null;
    }

    start() {
      this.running = true;
      this.client.setStatus('connecting');
      this.begin();
    }

    /** First ask which server run this is (reset old numbers if it restarted), then poll. */
    async begin() {
      try {
        const res = await fetchWithTimeout('/poll/boot', { cache: 'no-store' }, REQUEST_TIMEOUT_MS);
        if (res.ok) this.client.checkBoot((await res.json()).boot);
      } catch (err) { /* offline: poll() below keeps retrying and checks the boot id again */ }
      this.poll();
    }

    stop() {
      this.running = false;
      clearTimeout(this.timer);
    }

    /** Last delivered-receipt number this phone has (the ✓✓ cursor, like lastSeq). */
    get lastReceipt() {
      return Number(localStorage.getItem('lastReceipt:' + this.client.user)) || 0;
    }

    set lastReceipt(n) {
      localStorage.setItem('lastReceipt:' + this.client.user, String(n));
    }

    /**
     * "Any new messages for me after lastSeq? Any ✓✓ for my messages after
     * lastReceipt?" — then wait 1 s and ask again.
     */
    async poll() {
      if (!this.running) return;
      const url = '/poll/messages?user=' + encodeURIComponent(this.client.user) +
        '&since=' + this.client.lastSeq + '&receipts=' + this.lastReceipt;
      try {
        const res = await fetchWithTimeout(url, { cache: 'no-store', headers: this.client.authHeaders() }, REQUEST_TIMEOUT_MS);
        if (res.status === 401) { this.running = false; this.client.authFailed(); return; }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (!this.running) return; // switched protocol while waiting
        if (this.client.checkBoot(data.boot)) {   // server restarted: numbers were reset, ask again from 0
          this.timer = setTimeout(() => this.poll(), 0);
          return;
        }
        this.client.setStatus('online');
        for (const m of data.messages) this.client.receive(m);

        // ✓✓: ids of my own messages the receiver now has. Move the cursor
        // first (the next poll confirms these), then tell the page. A repeat
        // is possible after a lost response; the page ignores repeats.
        if (typeof data.lastReceipt === 'number') this.lastReceipt = data.lastReceipt;
        if (Array.isArray(data.delivered) && data.delivered.length > 0 && this.client.handlers.onDelivered) {
          this.client.handlers.onDelivered(data.delivered);
        }
      } catch (err) {
        if (this.running) this.client.setStatus('offline');
      }
      if (this.running) this.timer = setTimeout(() => this.poll(), POLL_INTERVAL_MS);
    }

    /** POST one message; resolves when the server acks it. */
    async sendOne(msg) {
      const res = await fetchWithTimeout('/poll/send', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, this.client.authHeaders()),
        body: JSON.stringify(msg),
      }, REQUEST_TIMEOUT_MS);
      if (res.status === 401) { this.client.authFailed(); throw new Error('not logged in'); }
      const reply = await res.json();
      if (reply.type === 'error') throw new PermanentError(reply.reason);
      if (reply.type !== 'ack' || reply.id !== msg.id) throw new Error('no ack');
      return reply;
    }

    /** Polling needs no extra ack: the next poll's `since` is the ack. */
    confirm() {}

    /** "typing…" is WebSocket only (polling would show it up to 1 s late and add traffic). */
    typing() {}

    /** Polling re-fetches everything after lastSeq on the next poll anyway. */
    resync() {}
  }

  // ======================================================================
  // Protocol 1: JSON over WebSocket (minimal client; Adam's part)
  // ======================================================================
  class WebSocketTransport {
    constructor(client) {
      this.client = client;
      this.socket = null;
    }

    start() {
      this.client.setStatus('connecting');
      // transports: ['websocket'] — never let Socket.IO fall back to its own
      // HTTP long-polling, or the "WebSocket" numbers would really be polling.
      // token (if logged in): the server takes the username from it, not from "user".
      const auth = { user: this.client.user };
      if (this.client.token) auth.token = this.client.token;
      this.socket = io({ transports: ['websocket'], auth: auth });
      this.socket.on('connect', () => {
        this.client.setStatus('online');
        this.client.flush();
      });
      // The server says which run it is first; then we catch up from our (possibly reset) lastSeq.
      this.socket.on('hello', (h) => {
        this.client.checkBoot(h && h.boot);
        this.resync(); // get anything missed while offline / on the other protocol
      });
      this.socket.on('disconnect', () => this.client.setStatus('offline'));
      this.socket.on('connect_error', (err) => {
        this.client.setStatus('offline');
        if (err && err.message === 'not logged in') { this.stop(); this.client.authFailed(); }
      });
      this.socket.on('message', (m) => this.client.receive(m));
      this.socket.on('typing', (t) => {
        if (t && typeof t.from === 'string' && this.client.handlers.onTyping) this.client.handlers.onTyping(t.from, typeof t.group === 'string' ? t.group : null);
      });
    }

    /** Tell `to` that this user is typing. volatile = dropped, not queued, if the connection is down. */
    typing(to) {
      if (this.socket && this.socket.connected) this.socket.volatile.emit('typing', { to: to });
    }

    stop() {
      if (this.socket) this.socket.disconnect();
      this.socket = null;
    }

    sendOne(msg) {
      return new Promise((resolve, reject) => {
        if (!this.socket || !this.socket.connected) return reject(new Error('offline'));
        this.socket.timeout(REQUEST_TIMEOUT_MS).emit('message', msg, (err, reply) => {
          if (err) return reject(err);
          if (reply && reply.type === 'error') return reject(new PermanentError(reply.reason));
          if (!reply || reply.type !== 'ack' || reply.id !== msg.id) return reject(new Error('no ack'));
          resolve(reply);
        });
      });
    }

    confirm(seq) {
      if (this.socket && this.socket.connected) this.socket.emit('received', { seq: seq });
    }

    resync() {
      if (!this.socket || !this.socket.connected) return;
      this.socket.emit('sync', { since: this.client.lastSeq }, (list) => {
        for (const m of list) this.client.receive(m);
      });
    }
  }

  /** The server rejected the message itself (bad format): retrying will not help. */
  class PermanentError extends Error {}

  // ======================================================================
  // ChatClient: shared rules + the switch
  // ======================================================================
  class ChatClient {
    constructor(user, handlers) {
      this.user = user;
      this.handlers = handlers || {};
      this.token = this.handlers.token || null;   // login token (Shaza), optional
      this.seqKey = 'lastSeq:' + user;
      this.lastSeq = Number(localStorage.getItem(this.seqKey)) || 0;
      this.outbox = [];
      this.flushing = false;
      this.protocol = null;
      this.transport = null;
      this.status = 'offline';
    }

    /** The WebSocket / Polling switch. Safe to call at any time. */
    setProtocol(protocol) {
      if (this.transport) this.transport.stop();
      this.protocol = protocol === 'polling' ? 'polling' : 'websocket';
      this.transport = this.protocol === 'polling'
        ? new PollingTransport(this)
        : new WebSocketTransport(this);
      this.transport.start();
      this.flush();
    }

    /** Extra HTTP headers for polling: the login token, if there is one. */
    authHeaders() {
      return this.token ? { Authorization: this.token } : {};
    }

    /** The server no longer accepts our token (e.g. logged out elsewhere). */
    authFailed() {
      if (this.authFailedOnce) return;
      this.authFailedOnce = true;
      if (this.handlers.onAuthFail) this.handlers.onAuthFail();
    }

    /** Stop everything (used on logout). */
    close() {
      if (this.transport) this.transport.stop();
      this.transport = null;
      this.outbox = [];
    }

    setStatus(status) {
      if (status === this.status) return;
      this.status = status;
      if (this.handlers.onStatus) this.handlers.onStatus(status, this.protocol);
      if (status === 'online') this.flush();
    }

    /**
     * The server sends a "boot id" that changes at every restart. A restart makes it number
     * messages from 1 again, so if the id differs from the one saved on this phone we forget
     * our saved numbers (chat history stays). Returns true when it reset.
     */
    checkBoot(boot) {
      if (typeof boot !== 'string' || !boot) return false;
      const key = 'boot:' + this.user;
      const old = localStorage.getItem(key);
      localStorage.setItem(key, boot);
      if (old === null || old === boot) return false;
      this.lastSeq = 0;
      localStorage.setItem(this.seqKey, '0');
      localStorage.setItem('lastReceipt:' + this.user, '0');
      return true;
    }

    /** Every incoming message from either protocol comes through here. */
    receive(m) {
      if (typeof m.seq !== 'number') return;
      if (m.seq <= this.lastSeq) return;          // already have it -> no duplicate
      if (m.seq > this.lastSeq + 1) {             // gap -> a message is missing
        this.transport.resync();                  // ask again from lastSeq (no loss)
        return;
      }
      this.lastSeq = m.seq;
      localStorage.setItem(this.seqKey, String(this.lastSeq));
      this.transport.confirm(m.seq);
      if (this.handlers.onMessage) this.handlers.onMessage(m);
    }

    /** Tell the other user we are typing (WebSocket only; polling ignores it). */
    typing(to) {
      if (this.transport && this.transport.typing) this.transport.typing(to);
    }

    /** Queue a message; it is sent (and re-sent) until the server acks it. */
    send(to, text) {
      const msg = { type: 'message', id: newId(this.user), from: this.user, to: to, text: text, time: Date.now() };
      this.outbox.push(msg);
      this.flush();
      return msg;
    }

    /** Send the outbox one message at a time, in order. */
    createGroup(name, members) {
      return this.queueGroup({
        type: 'create_group',
        name: name,
        members: members
      });
    }

    joinGroup(groupId) {
      return this.queueGroup({
        type: 'join_group',
        groupId: groupId
      });
    }

    /** Ask the server to remove this user from the group (the server side is Jana's: see docs/protocol-json.md). */
    leaveGroup(groupId) {
      return this.queueGroup({
        type: 'leave_group',
        groupId: groupId
      });
    }

    sendGroup(groupId, text) {
      return this.queueGroup({
        type: 'group_message',
        groupId: groupId,
        text: text,
        time: Date.now()
      });
    }

    queueGroup(fields) {
      const msg = Object.assign({
        id: newId(this.user),
        from: this.user
      }, fields);

      this.outbox.push(msg);
      this.flush();
      return msg;
    }

    async flush() {
      if (this.flushing) return;
      this.flushing = true;
      while (this.outbox.length > 0) {
        const msg = this.outbox[0];
        try {
          await this.transport.sendOne(msg);
          this.outbox.shift();
          if (this.handlers.onAck) this.handlers.onAck(msg);
        } catch (err) {
          if (err instanceof PermanentError) {
            this.outbox.shift();
            if (this.handlers.onReject) this.handlers.onReject(msg, err.message);
          } else {
            await sleep(RETRY_DELAY_MS); // offline: try again with the same id
          }
        }
      }
      this.flushing = false;
    }
  }

  window.ChatClient = ChatClient;
})();
