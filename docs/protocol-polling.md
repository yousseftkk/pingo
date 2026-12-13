# Protocol 2: HTTP polling, plus live server stats

Owner: Youssef Ahmad. Uses the Protocol 1 message format in [protocol-json.md](protocol-json.md).

## PDF section (about ¾ page: paste this into the team PDF)

### Protocol 2: HTTP polling and live server stats (Youssef Ahmad)

**Protocol 2: HTTP short polling**

- The same JSON messages as Protocol 1 (`message`, `ack`, `error`), sent in HTTP bodies. The phone keeps no open connection: every 1 s it asks `GET /poll/messages?user=U&since=N&receipts=R`, meaning "anything after message N?". Sending is `POST /poll/send`, answered with an `ack` or a JSON `error`.
- Poll reply: `messages` (each with its `seq`), `lastSeq` (the newest seq in the mailbox), and `delivered` + `lastReceipt` for ✓✓ (below). `since` and `receipts` are the highest seq and receipt number the phone already has.
- Each user has one mailbox numbered 1, 2, 3 (`seq`), shared with Protocol 1, so polling and WebSocket phones can chat and a phone can switch protocol mid-chat.

**No loss, no duplication**

- Answering a poll deletes nothing: the next `since` is the confirmation, so a lost reply is simply asked for again.
- The phone accepts only `seq = lastSeq + 1`; older ones are duplicates, a gap makes it ask again.
- The sender resends every 1.5 s with the same id until the `ack`; the server stores each id once.
- ✓✓: confirmed messages become numbered receipts the sender's next poll collects (`delivered`), confirmed the same way.

**How it differs from Protocol 1 (WebSocket)**

| | Protocol 1: WebSocket | Protocol 2: HTTP polling |
|---|---|---|
| Connection | One TCP connection, kept open | A new HTTP request every 1 s |
| Delivery | Server **pushes** at once | Phone **pulls**; a message waits for the next poll |
| Overhead | Small frame header | Full HTTP headers (~300–400 B) on every request and reply |
| Idle cost | Pings only (~0.4 B/s) | One poll per second (~420 B/s per phone) |
| Phone left | Ping timeout (~9 s) | No poll for 3 s |
| Strength | Real-time, cheap | Works anywhere HTTP works, no per-connection state |

**Live server stats** (`/stats.html`, every 1 s): active connections per protocol, messages/s, data sent and received, HTTP requests/s, bytes per message.

**Metric: WebSocket vs polling.** Setup: 1 iPhone on home Wi-Fi, about 3 m from the router, sending to itself (phone → server → phone); 20 messages of ~17 characters per protocol, one every 700 ms. Laptop baseline: 2 clients, 30 messages of 100 characters.

| | WebSocket | Polling |
|---|---|---|
| Avg delay, iPhone | 12 ms | 527 ms |
| Min / max, iPhone | 8 / 61 ms | 38 / 1025 ms |
| Bytes per message, iPhone | 465 | 1,702 |
| Avg delay, laptop | 1 ms | 456 ms |
| Idle data per phone | 0.4 B/s | ~420 B/s |

- Polling adds the wait for the next poll (0–1 s, 0.5 s on average); WebSocket pushes at once. 700 ms is not a divisor of 1 s, so sends land across the whole poll cycle. 20/20 arrived on both.
- HTTP headers on every poll, even empty ones, make polling use 2.4× (laptop) to 3.7× (iPhone) the bytes. Polling faster cuts delay but raises data in proportion.

**Known limits**

- Up to 1 s delay is built in; long polling would remove it but holds a request open per phone.
- Bytes are counted at the HTTP / Socket.IO level, without TCP/IP headers. One phone, one run per protocol.
- Uncollected ✓✓ receipts are in memory only, so a restart loses them (never messages).

## Run it

```
npm install
npm start                          # prints the laptop's Wi-Fi address
```

- Phones open `http://<laptop-IP>:3000`. That loads the protocol test page, with the WebSocket / Polling switch at the top.
- The stats page is `http://<laptop-IP>:3000/stats.html`. Open it on the laptop screen during the demo.
- Self-check, with the server running: `node tools/check-polling.js`
- Protocol comparison, with the server running: `npm run compare` (optional arguments: `<server-url> <number-of-messages>`)

## Files

| File | What it does |
|---|---|
| `server/protocols/polling.js` | The HTTP routes for Protocol 2 |
| `server/core/messageStore.js` | Per-user mailboxes with sequence numbers, shared by both protocols (tests: `node server/core/messageStore.test.js`) |
| `server/core/format.js` | Checks every message against the Protocol 1 format |
| `server/metrics/metrics.js` | Counts connections, messages and bytes, per protocol |
| `server/metrics/statsRoutes.js` | Pushes stats every 1 s on Socket.IO `/stats`, plus `/api/stats` |
| `client/js/transport.js` | Phone side of both protocols: lastSeq, outbox, retries |
| `client/js/protocol-switch.js` | The WebSocket / Polling toggle |
| `client/stats.html`, `client/js/stats-page.js` | The live stats page |
| `client/js/latency-test.js` | Delay and data test run from a real phone |
| `tools/compare-protocols.js`, `tools/check-polling.js` | Measurement script and self-check |

## Protocol 2 design

**Idea:** the phone keeps no open connection. Every **1 s** it sends one HTTP request that asks "any new messages for me?" (short polling).

**Message types:** the same JSON as Protocol 1 (`message`, `ack`, `error`), sent in HTTP bodies with `Content-Type: application/json` (UTF-8).

**The one extra field, `seq`:** a number the server adds to each message it gives back. It is the message's position in the receiver's mailbox (1, 2, 3, …), counted separately for each user.

### Routes

| Request | Body / query | Response |
|---|---|---|
| `POST /poll/send` | a `message` | `{type:"ack", id, status:"received"}`, or `400 {type:"error", id, reason}` |
| `GET /poll/messages?user=U&since=N&receipts=R` | `since` = the highest `seq` the phone already has; `receipts` = the highest delivered-receipt number it already has | `{type:"messages", messages:[{...message, seq}], lastSeq, delivered:["id", …], lastReceipt}` (`delivered` only when not empty) |

### Rules

- **The receiver remembers its position:** each phone stores `lastSeq` (in localStorage) and asks for "everything after `lastSeq`".
- **Asking is also confirming:** a poll with `since=12` tells the server the phone has messages 1–12. No separate receipt message is needed.
- **Answering does not delete:** the server keeps every message in the mailbox. If a response is lost on Wi-Fi, the phone simply asks again with the same `since` → **no loss**.
- **The phone drops what it already has:** it accepts only `seq = lastSeq + 1`.
  - A message with `seq ≤ lastSeq` is a duplicate and is ignored.
  - A jump means something is missing, so the phone asks again from `lastSeq`.
  - Result: **no duplication**, and messages are always shown in order.
- **The sender retries:** each message waits in an outbox until its `ack` arrives, and is re-sent every 1.5 s with the **same id**. The server remembers which ids it has accepted and stores a retry only once.
- **Delivered (✓✓) works on both protocols:**
  - Every confirmation goes through `store.markReceived(user, seq)`: the polling `since`, or the WebSocket delivered ack that carries the phone's new `lastSeq`.
  - The store then emits `received (user, entries)` with only the newly confirmed messages.
  - A sender on WebSocket gets `{type:"ack", id, status:"delivered"}` pushed at once. For a group message it is sent once, when every member has it.
  - A sender on polling has no open connection, so its receipts are numbered 1, 2, 3 and wait on the server. Each poll returns the ids after `receipts` in `delivered`. Asking with `receipts=R` confirms 1–R, so the server forgets those. This is the same "asking is confirming" rule as `since`.
  - On polling, ✓✓ takes up to 3 polls (~2–3 s): the receiver fetches the message, its next poll confirms it, and the sender's next poll brings the receipt.
- **Offline sync comes free:** a phone back from airplane mode just polls with its old `lastSeq` and gets every missed message in one response, with no refresh.
- **"Active" means polled recently:** there is no open connection to count, so a polling phone counts as active if it polled in the last 3 s.
- **Switching protocol mid-chat:**
  - WebSocket uses the same mailbox and `seq`. On (re)connect it sends `sync {since: lastSeq}`.
  - So the switch continues exactly where the phone stopped, and a WebSocket phone can chat with a polling phone.

### How it differs from Protocol 1 (WebSocket)

| | Protocol 1: WebSocket | Protocol 2: HTTP polling |
|---|---|---|
| Connection | One TCP connection, kept open | A new HTTP request every second (keep-alive may reuse the TCP connection) |
| Who starts a delivery | The server **pushes** at once | The phone **pulls**; a message waits until the next poll |
| Delay | About one network trip | Network trip plus 0–1 s wait (0.5 s on average) |
| Overhead per exchange | A few bytes of frame header | Full HTTP headers (~300–400 B) on every request and response |
| Idle cost | Pings only (~0.4 B/s) | One poll per second even with no messages (~420 B/s per phone) |
| Noticing a phone left | Ping timeout (~9 s) | No poll for 3 s |
| Strengths | Real-time, cheap | Works through anything that allows HTTP, no state per connection, simple to debug with a browser |

## Live server stats

- **Shown:**
  - active connections (total, per protocol, and who is connected)
  - messages/s
  - data sent and received per second, plus totals
  - HTTP requests/s
  - bytes per message
  - average wait on the server
  - messages waiting in mailboxes
  - a 60 s chart
- **How it updates:** the server pushes a snapshot every 1 s over the Socket.IO namespace `/stats`, so the page never reloads. The stats page is not counted as a chat connection.
- **How it measures:**
  - Rates are averaged over a 5 s sliding window.
  - Polling bytes include the HTTP request line and headers. WebSocket bytes are Socket.IO packets.
  - A WebSocket phone counts as gone when its socket disconnects (ping every 5 s, timeout 4 s, so within ~9 s). A polling phone counts as gone after 3 s without a poll.

## Metric: protocol comparison (WebSocket vs polling)

**Setup:**
- 2 clients per protocol (one sender, one receiver).
- 30 messages of 100 characters, one every 700 ms. 700 ms is not a multiple of the 1 s poll, so the sends land at every point in the poll cycle.
- Delay = time received − time sent, measured on one clock.
- Bytes = the server's per-protocol counters.
- Run with `npm run compare`. Raw results are in `docs/results/`.

**Results.** Baseline on the laptop itself (localhost, Node 26, with ✓✓ receipts on every poll), 2026-12-10:

| Metric | WebSocket | Polling |
|---|---|---|
| Messages received | 30 / 30 | 30 / 30 |
| Avg delay (ms) | 1 | 456 |
| Median delay (ms) | 1 | 504 |
| Min / max delay (ms) | 0 / 3 | 2 / 913 |
| Bytes per message (all traffic ÷ messages) | 683 | 1614 |
| HTTP requests during the 21 s test | 0 | 72 |
| Idle bytes/s per phone | 0.4 | 423 |

**Phone over Wi-Fi** (iPhone, home Wi-Fi, 2026-12-13). Latency test button on each protocol: 20 messages to itself, one every 700 ms, no other phones connected. Delay is the round trip phone → server → phone.

| Phone | Protocol | Avg delay (ms) | Min / max | Bytes for 20 msgs |
|---|---|---|---|---|
| iPhone | WebSocket | 12 | 8 / 61 | 9,296 (465 B/msg) |
| iPhone | Polling | 527 | 38 / 1025 | 34,036 (1,702 B/msg) |

On a real phone, polling is ~515 ms slower and uses ~3.7× the bytes. The WebSocket delay rises from 1 ms to 12 ms because of the Wi-Fi trip. The polling bytes also include the empty polls made during the ~19 s test, which is why the ratio is higher than on localhost.

**Explanation:**
- **Delay:** polling adds the wait until the next poll, which is spread evenly from 0 to 1 s, so it averages ~0.5 s and reaches up to ~1 s. WebSocket pushes at once, so its delay is only the network trip.
- **Data:** each poll carries full HTTP headers, even when it returns nothing. That makes polling use ~2.4× the bytes per message here, plus ~420 B/s per idle phone. (Before ✓✓ receipts it was 1535 B/msg and 390 B/s: the extra `receipts` parameter and `lastReceipt` field add ~33 bytes to every poll.) WebSocket pays its handshake once, and after that only small frames and pings.
- **Trade-off:** polling the server more often lowers the delay but raises the request rate and the data used in proportion.

## Known limits

- **Memory:** mailboxes and accepted ids are saved in SQLite by Shaza's part (server/db.js), so they survive a restart. Unconfirmed receipts are kept in memory only.
- **Authentication:** a logged-in phone sends `Authorization: <token>`; the server then takes the user from the token (server/auth.js, `pollAuth`). Without a token only non-registered names work (test tools).
- **Delay is built in:** messages wait up to 1 s. Long polling (holding the request open until a message arrives) would remove that wait, but costs open requests on the server.
- **Byte counts are approximate:** they are taken at the HTTP / Socket.IO level, so TCP/IP headers and the WebSocket frame header are not included.
