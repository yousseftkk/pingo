# Accounts, database and offline sync (Shaza)

Extra feature: **user registration + persistent database storage**, plus the
transport-layer requirement **instant synchronisation when a phone reconnects**.

| File | What it does |
|---|---|
| `server/db.js` | all SQLite code: tables, queries, migration |
| `server/auth.js` | register, login, logout, history routes; token checks for both protocols |
| `server/core/messageStore.js` | (shared store) now writes every message to SQLite and reloads it at start-up |
| `server/groups.js` | (group chat) `useDatabase(db)`: groups are saved and reloaded too |
| `server/nearfar.js` + `client/near-far.html` | near-vs-far Wi-Fi measurement |
| `client/index.html`, `client/chat.js` | login / register screen, history loading, log out |
| `client/js/transport.js` | sends the login token on both protocols |
| `server/db.test.js`, `tools/check-accounts-sync.js` | tests (`npm test`, `npm run check:sync`) |

## PDF section (about ¾ page: paste this into the team PDF)

### Accounts, database and offline sync (Shaza)

**Registration and login**

- Username + password; only a salted bcrypt hash is stored, never the password.
- Login gives the phone a random token, sent on both protocols. The server takes the username from the token, so nobody can send as someone else.

**Database (SQLite, one file `chat.db` on the laptop)**

- Tables for users, login sessions, messages (one row per message id, so no duplicates), each user's numbered mailbox, and groups. Messages keep Protocol 1's JSON format.
- A message is saved in one transaction **before** its ack is sent, so an acked message survives a laptop restart.
- History returns only what the user sent or received: a new phone shows everything after login.

**Offline sync**

- Each message to a user gets the next seq number in that user's mailbox; the phone remembers the last one it got.
- On reconnect it asks for "everything after lastSeq" and gets all missed messages at once, in order, with no refresh.
- No loss (kept until the phone confirms) and no duplicates (known ids and old seq numbers are ignored). After a restart the numbers continue from the database.

**Metric: delay near vs far from the router** (iPhone, home Wi-Fi, 50 pings phone → laptop → phone)

| | Avg | Max | Jitter | Lost |
|---|---|---|---|---|
| Near, WebSocket | 144 ms | 299 ms | 68 ms | 0 |
| Near, HTTP | 165 ms | 412 ms | 105 ms | 0 |
| Far, WebSocket | 208 ms | 1027 ms | 188 ms | 0 |
| Far, HTTP | 214 ms | 653 ms | 189 ms | 0 |

- Far away: average +30–45%, jitter up to ~3×, spikes up to 1 s, nothing lost. A weaker signal means more Wi-Fi re-sends.
- WebSocket beat HTTP near the router; far away the radio limited both.

**Known limits**

- **No encryption:** plain HTTP, so passwords and tokens cross the Wi-Fi unencrypted; `chat.db` is not encrypted either.
- **Simple accounts:** tokens never expire until logout; no login rate limit or password reset; 4-character minimum password. Unregistered names can still connect without a password (for the test tools).
- **One server, one file:** mailboxes also stay in memory and are never cleaned up (fine for a demo, not for thousands of users); deleting `chat.db` deletes everything.
- **History and receipts:** the login history holds the last 1000 messages, and left groups are hidden. Polling ✓✓ receipts not yet fetched are lost on a restart (never messages).
- **Metric:** one phone, one network, one 50-ping run per case, distances not measured; the high medians (~190 ms vs 6 ms minimum) are likely Wi-Fi power saving.

## Design details (longer version, useful for the oral defense)

### Registration and login
- Username + password; usernames are lower-case, 2–30 characters (`a-z 0-9 _ . -`), password at least 4 characters.
- Passwords are never stored: only a **bcrypt hash** (salted, 8 rounds) goes in the `users` table.
- `POST /login` returns a random **token** (UUID). The token is saved in the `sessions` table, so phones stay logged in after a server restart.
- The phone keeps the token in `localStorage` and sends it on **both protocols**:
  WebSocket → `io({ auth: { token } })`; polling → `Authorization: <token>` header.
- The server takes the username **from the token**, never from what the phone claims, so nobody can send as someone else (`from` must match the login, otherwise an `error`).
- Wrong user and wrong password give the same answer, so the server does not reveal which names exist.
- Test tools without a login still work, but only with names that are not registered accounts.

### Database (SQLite, one file `chat.db` on the laptop)
- `users(username, password_hash)` · `sessions(token, username)`
- `messages(id PRIMARY KEY, type, sender, receiver, text, time, json)`: one row per message id → a resent message can never be stored twice.
- `mailbox(user, seq, msg_id)`: each recipient's numbered inbox (seq 1, 2, 3 … per user). A group message is one `messages` row + one `mailbox` row per member.
- `mailbox_state(user, received)`: how far each phone has confirmed (for the stats page).
- `groups(group_id, name, members)`: group chats, saved on every create/join, so groups still work after a restart.
- **Write-through:** the message and all its mailbox rows are saved in **one transaction before the ack is sent**. If saving fails, no ack → the phone retries → no loss.
- At start-up the in-memory mailboxes are rebuilt from the database, so **seq numbers continue** after a restart (a phone with lastSeq = 12 gets 13, not a new "1" it would ignore).
- **History** (`GET /history`, `GET /history/:contact`): only messages the user **sent or received**; loaded on login and whenever a chat opens, so a new phone sees the full history.

### Offline sync (no refresh needed)
- Every message delivered to a user gets the next **seq** in that user's mailbox; the phone remembers the highest seq it has (`lastSeq`).
- On every (re)connect the phone asks "everything after lastSeq" (`sync` event on WebSocket, the next poll on HTTP) and gets all missed messages in one reply, in order.
- No loss: the server never deletes a message when it sends it; only the phone's confirmation moves forward.
- No duplication: the phone ignores seq ≤ lastSeq; the server ignores a message id it already has (also after a restart, ids are reloaded).
- Socket.IO reconnects by itself (ping every 5 s), so coming back from airplane mode triggers the sync automatically.
- **Server restart:** seq numbers continue from the database, so a phone only syncs what it missed. The server's "boot id" is stored in the database too (table `meta`), so it only changes when `chat.db` is new; then phones start again from seq 0.

### Performance metric: near vs far from the router
- Page `/near-far.html`: 50 pings phone → laptop → phone, one every 200 ms, timed with the phone's own clock (no clock sync needed). Lost = no answer within 2 s.
- Reported: received/sent, average, median, min, max and **jitter** (average change between two consecutive pings).
- Run at **near** (same room), **medium** (next room) and **far** (2+ walls), on WebSocket and HTTP. Results are saved in the `nearfar` table → `docs/results/near-far.md`.
- Result (iPhone, home Wi-Fi, 50 pings each, details in `docs/results/near-far.md`):

  | | Avg | Max | Jitter | Lost |
  |---|---|---|---|---|
  | Near, WebSocket | 144 ms | 299 ms | 68 ms | 0 |
  | Near, HTTP | 165 ms | 412 ms | 105 ms | 0 |
  | Far, WebSocket | 208 ms | 1027 ms | 188 ms | 0 |
  | Far, HTTP | 214 ms | 653 ms | 189 ms | 0 |
- Far from the router: average delay +30–45% and jitter up to ~3×, with spikes up to 1 s; the median barely changed. Weaker signal → more Wi-Fi retransmissions → occasional long delays, but no lost messages.
- WebSocket was faster and steadier than HTTP near the router; far away both were limited by the radio.

## How to explain it in the oral defense (1 minute)
1. "Accounts: bcrypt hash, token after login; the server trusts the token, not the name the phone sends."
2. "Every message is saved in SQLite inside one transaction **before** the ack, so an acked message is never lost, even if the laptop restarts."
3. "Each user has a numbered mailbox. A reconnecting phone asks for everything after its last number: that is the offline sync. Duplicates are blocked by the message-id primary key and by the phone ignoring old seq numbers."
4. "History only returns what you sent or received; it is loaded on login, so a new phone shows old messages."

## Run the checks
```
npm test               # unit tests (database, groups, protocol)
npm run check:sync     # starts its own server on port 3999 with a temporary DB
```
