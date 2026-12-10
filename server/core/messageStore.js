/**
 * messageStore.js — the ONE place where messages live on the server.
 *
 * Why it matters for Protocol 2 (polling):
 *   Both protocols (WebSocket and polling) read from and write to this store,
 *   so a phone on WebSocket can talk to a phone on polling, and a phone can
 *   switch protocol at any moment without losing or repeating a message.
 *
 * Design: one "mailbox" per user.
 *   - Every message delivered to a user gets the NEXT sequence number in that
 *     user's mailbox: 1, 2, 3, ...  (per user, not global).
 *   - A phone remembers the highest seq it has received ("lastSeq").
 *   - To get new messages it asks: "give me everything after lastSeq".
 *     -> No skip:   the server never deletes a message just because it sent it;
 *                   it only answers "after lastSeq", so if a reply is lost on
 *                   Wi-Fi the phone simply asks again with the same lastSeq.
 *     -> No repeat: the phone ignores any seq <= lastSeq.
 *
 * Sender retries: a phone re-sends a message if it got no ack. The store keeps
 * the ids it has already accepted and ignores the copy (no duplication).
 *
 * Persistence (Shaza): pass server/db.js to the constructor and every
 * mailbox is ALSO written to SQLite (write-through). The arrays below stay as a
 * fast cache; at start-up they are rebuilt from the database, so after a server
 * restart every user's seq numbers continue where they stopped (a phone with
 * lastSeq = 12 still gets message 13, not a new "1" that it would ignore).
 * Without a db (unit tests, tools) the store works purely in memory as before.
 */
const EventEmitter = require('events');

class MessageStore extends EventEmitter {
  /** @param {object} [db] server/db.js; if given, messages are saved to SQLite */
  constructor(db) {
    super();
    /** Changes every time the server starts. Phones compare it to know the server restarted
     *  (its message numbers start again at 1), and then reset their own saved numbers. */
    this.bootId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    /** user -> { seq: last seq given out, received: last seq the phone confirmed, items: [] } */
    this.mailboxes = new Map();
    /** message id -> result of the first add(), so a retried send is ignored */
    this.acceptedIds = new Map();
    /** group message id -> Map(user -> seq of that user's copy). Used so the sender gets
     *  ✓✓ only when EVERY member has the message (see markReceived). */
    this.groupCopies = new Map();
    this.db = db || null;
    if (this.db) {
      // Phones compare this "boot id" to know whether the seq numbers were reset.
      // With a database they are not reset by a restart, so the id stays the same.
      this.bootId = this.db.storeId();
      this.loadFromDb();
    }
  }

  /** Rebuild the in-memory mailboxes from SQLite (called once at start-up). */
  loadFromDb() {
    for (const row of this.db.loadMailbox()) {
      const box = this.box(row.user);
      const entry = { seq: row.seq, msg: row.msg, storedAt: row.storedAt, deliveredAt: row.storedAt };
      box.items.push(entry);
      box.seq = row.seq;
      this.trackGroupCopy(row.user, row.seq, row.msg);
    }
    for (const r of this.db.loadReceived()) {
      const box = this.box(r.user);
      box.received = Math.min(r.received, box.seq);
    }
    // Ids already stored: a phone retrying an old message after the restart is still ignored.
    for (const r of this.db.allMessageIds()) {
      this.acceptedIds.set(r.id, { storedAt: r.time });
    }
  }

  /** Remember which copy (user, seq) each member has of a group message. */
  trackGroupCopy(user, seq, msg) {
    if (!msg || msg.type !== 'group_message') return;
    if (!this.groupCopies.has(msg.id)) this.groupCopies.set(msg.id, new Map());
    this.groupCopies.get(msg.id).set(user, seq);
  }

  /** Get (or create) a user's mailbox. */
  box(user) {
    if (!this.mailboxes.has(user)) {
      this.mailboxes.set(user, { seq: 0, received: 0, items: [] });
    }
    return this.mailboxes.get(user);
  }

  /**
   * Store a message for its recipient(s).
   * @param {object} msg         message in the team format {type:"message",id,from,to,text,time}
   * @param {string[]} [recipients] who gets a copy. Default: [msg.to].
   *                              (Group chat passes the member list here: one copy per member.)
   * @returns {{duplicate:boolean, storedAt:number}}
   */
  add(msg, recipients) {
    // Same id seen before -> this is a retry of a message we already accepted.
    if (this.acceptedIds.has(msg.id)) {
      return Object.assign({ duplicate: true }, this.acceptedIds.get(msg.id));
    }

    const storedAt = Date.now();
    const targets = Array.from(new Set(recipients || [msg.to]));   // one copy per person

    // 1. Number the copies (seq = next number in each recipient's mailbox).
    const entries = targets.map(user => ({
      user: user,
      entry: { seq: this.box(user).seq + 1, msg: msg, storedAt: storedAt, deliveredAt: null },
    }));

    // 2. Save to disk FIRST, in one transaction. If this throws, nothing is
    //    stored, no ack is sent, and the phone simply retries: no loss.
    if (this.db) {
      this.db.saveWithEntries(msg, entries.map(e => ({ user: e.user, seq: e.entry.seq, storedAt: storedAt })));
    }

    // 3. Only now put them in memory and tell the protocols.
    for (const { user, entry } of entries) {
      const box = this.box(user);
      box.seq = entry.seq;
      box.items.push(entry);
      this.trackGroupCopy(user, entry.seq, msg);
      // Tell anyone listening (the WebSocket layer pushes it instantly;
      // polling phones will pick it up on their next poll).
      this.emit('stored', user, entry);
    }

    const result = { storedAt: storedAt };
    this.acceptedIds.set(msg.id, result);
    return Object.assign({ duplicate: false }, result);
  }

  /** All entries for `user` with seq > since, oldest first. */
  getSince(user, since) {
    const box = this.box(user);
    // items are already in seq order, so we can start from the right index:
    // seq n is stored at index n-1.
    const start = Math.max(0, Math.min(Number(since) || 0, box.items.length));
    return box.items.slice(start);
  }

  /** Highest seq in a user's mailbox. */
  lastSeq(user) {
    return this.box(user).seq;
  }

  /**
   * A phone confirmed it has everything up to `seq` (cumulative).
   * (Polling: the `since` value of each poll is this confirmation.
   *  WebSocket: the phone's delivered ack carries its new lastSeq.)
   *
   * Emits  'received' (user, entries)  with ONLY the newly confirmed entries,
   * so the server can tell each original sender "delivered" (✓✓) no matter
   * which protocol the receiver uses. A seq that is lower than what we already
   * have, or higher than the mailbox, confirms nothing new and emits nothing.
   */
  markReceived(user, seq) {
    const box = this.box(user);
    const n = Math.min(Number(seq) || 0, box.seq);
    if (n <= box.received) return;
    // seq k is stored at index k-1, so entries (received, n] are items[received .. n-1]
    const entries = box.items.slice(box.received, n);
    box.received = n;
    if (this.db) this.db.setReceived(user, n);   // Shaza: remembered across restarts
    // A group message counts as delivered (✓✓) only when EVERY member has confirmed
    // their copy, so the sender is told once, by the last member to confirm.
    const delivered = entries.filter(e => {
      const copies = e.msg && e.msg.type === 'group_message' ? this.groupCopies.get(e.msg.id) : null;
      if (!copies) return true;
      const all = Array.from(copies).every(([u, s]) => this.box(u).received >= s);
      if (all) this.groupCopies.delete(e.msg.id);
      return all;
    });
    if (delivered.length > 0) this.emit('received', user, delivered);
  }

  /** Messages stored but not yet confirmed by each user's phone (shown on the stats page). */
  pendingCounts() {
    const out = {};
    for (const [user, box] of this.mailboxes) {
      out[user] = box.seq - box.received;
    }
    return out;
  }

  /** Convert a stored entry to what goes on the wire: the message plus its seq. */
  static toWire(entry) {
    return Object.assign({}, entry.msg, { seq: entry.seq });
  }
}

module.exports = MessageStore;
