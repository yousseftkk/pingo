# Pingo

A real-time chat app for phones on the same Wi-Fi. One **laptop runs the server**, and each **phone is a client**: it opens the chat as a web page, with nothing to install.

CSEN 503 (Computer Networks) project, Winter 2026.

**Report (PDF):** [Pingo-Report.pdf](Pingo-Report.pdf): the two protocols, the two extra features and the three performance metrics, in 3 pages.

## Features

- **One-to-one chat:** each person has a separate chat log.
- **Two application-layer protocols, switchable on the phone:**
  - **Protocol 1:** our own JSON messages over a WebSocket. The server pushes each message instantly.
  - **Protocol 2:** HTTP polling. The phone asks the server for new messages every second.
- **No loss, no duplicates:**
  - Every message has a unique id.
  - The server numbers each user's messages 1, 2, 3 (`seq`), and the phone remembers the last one it has.
  - Senders retry until the server acknowledges.
- **Offline sync:** a phone back from airplane mode gets every missed message by itself, with no refresh.
- **Receipts:**
  - ✓ = the server has the message
  - ✓✓ = the receiver has it

  Both work on either protocol.
- **Group chat:** create a group, join one by its ID, send to every member, and leave a group.
  - The chat shows who created, joined or left.
  - A group message gets ✓✓ only when **every** member has it.
- **Typing indicator:** "name is typing…" shows in the chat header, as a dots bubble, and in the chat list. In groups it names who is typing. It is a WebSocket hint only (no seq, never stored), so the polling protocol does not show it.
- **Survives a server restart:** the server has an id that changes on every start. Phones notice the change and reset their message counter, so chat keeps working without a refresh.
- **Chat list order:** the most recent chat is on top.
- **Accounts and saved history:**
  - register and log in
  - messages and groups are saved in SQLite, so they survive a server restart
  - full history is shown on any device

  Details: [docs/accounts-db-sync.md](docs/accounts-db-sync.md)
- **Live server stats page:** active connections, messages per second, data sent and received, and WebSocket vs polling, all updating every second.

## Requirements

- **Node.js 18 or newer** on the laptop (tested on Node 26 LTS). Older versions cannot create groups.
- The laptop and all phones on **the same Wi-Fi or phone hotspot**. Some hotspots block devices from reaching each other ("client isolation"): if a phone cannot open the page, try another hotspot.

## Install and run

```
git clone https://github.com/yousseftkk/pingo.git
cd pingo
npm install
npm start
```

- **No compiler needed:** the repo's `.npmrc` sets `ignore-scripts=true`, so `npm install` uses the ready-made `better-sqlite3` binary instead of trying to build it (which fails on Windows without Visual Studio C++ tools).
- **`npm start` prints the addresses to use**, for example:

  ```
  Chat server running. Open one of these on the phones:
    http://172.20.10.7:3000   (Wi-Fi)
  Stats page: http://localhost:3000/stats.html
  ```

- **On each phone:** open `http://<laptop-IP>:3000` (type the `http://`) and enter a name.
- **On the laptop:** open `http://localhost:3000/stats.html` to watch the live stats.
- **If phones cannot connect:**
  - allow Node.js through the Windows firewall for private networks
  - turn off any VPN on the laptop and the phones

## Using it

| To | Do |
|---|---|
| Start a chat | **+ Chat**, then type the other person's name |
| Create a group | **+ Group**: give it a name and list the members (comma-separated) |
| Join a group | **Join**, then paste the group ID (shown in the group's details) |
| Leave a group | Open the group's details (the info button in the chat header), then **Leave group** |
| Log out | The log out button in the bar at the bottom of the chat list |
| Switch protocol | Use the small **WebSocket / Polling** menu in the bottom bar, next to Log out. Chats continue where they were |
| See server stats | `/stats.html` |
| Measure the protocols | `/protocols.html`: type a name that is **not** a registered account, press **Start**, open **Latency test** and press **Run test** (20 messages on the current protocol). **Change name** lets you use another name |
| Near vs far test | `/near-far.html` (log in on the main page first) |

## Project structure

```
server/
  index.js                 starts the server and wires all parts together
  core/messageStore.js     per-user mailboxes with seq numbers, shared by both protocols
  core/format.js           checks chat messages for Protocol 2
  protocols/
    schema.js              message format check for every message type        (Youssef Tarek)
    json-ws.js             Protocol 1 rules: acks, duplicates, groups          (Youssef Tarek)
    websocket.js           Protocol 1 over Socket.IO                           (Youssef Tarek)
    polling.js             Protocol 2: HTTP polling routes                     (Youssef Ahmad)
  metrics/                 live server stats                                   (Youssef Ahmad)
  groups.js, groupHandler.js   group create/join/membership                    (Jana)
  db.js, auth.js           SQLite, accounts, login tokens, history             (Shaza)
  nearfar.js               near vs far Wi-Fi test (server side)                (Shaza)
client/
  index.html, style.css    main chat page                                      (Youssef Tarek)
  chat.js                  starts the page and wires the buttons               (Youssef Tarek)
  js/state.js              shared data, saving to the phone
  js/avatar.js, render.js  drawing the chat list, messages and details panel
  js/typing.js             typing indicator
  js/history.js            loading saved history from the server
  js/messages.js           sending, receiving, group notices, opening a chat
  js/session.js            login, log out, connecting
  js/transport.js          phone side of both protocols: lastSeq, outbox, retries, receipts
  js/protocol-switch.js    WebSocket / polling toggle on the test page         (Youssef Ahmad)
  stats.html, js/stats-page.js     live stats page                             (Youssef Ahmad)
  protocols.html, js/latency-test.js   protocol test page + latency test       (Youssef Ahmad)
  near-far.html, js/near-far.js   near vs far Wi-Fi test page                  (Shaza)
docs/
  protocol-json.md         Protocol 1: message types, fields, rules
  protocol-polling.md      Protocol 2 design, stats, WebSocket vs polling results
  connections-groups.md    connections and group chat
  accounts-db-sync.md      accounts, database and offline sync
  results/                 raw measurement data
tools/
  check-polling.js         end-to-end check of Protocol 2 (server must be running)
  check-accounts-sync.js   end-to-end check of accounts, database and offline sync (starts its own server)
  compare-protocols.js     WebSocket vs polling measurement (server must be running)
```

## Documentation

| Topic | File |
|---|---|
| Protocol 1: JSON over WebSocket | [docs/protocol-json.md](docs/protocol-json.md) |
| Protocol 2: HTTP polling, live stats, protocol comparison | [docs/protocol-polling.md](docs/protocol-polling.md) |
| Connections and group chat | [docs/connections-groups.md](docs/connections-groups.md) |
| Accounts, database and offline sync | [docs/accounts-db-sync.md](docs/accounts-db-sync.md) |

## Tests

Unit tests (no server needed), all at once with `npm test`:

```
node server/db.test.js
node server/core/messageStore.test.js
node server/protocols/schema.test.js
node server/protocols/json-ws.test.js
node --test server/groups.test.js server/groupHandler.test.js server/groupIntegration.test.js server/groupReliability.test.js
```

End-to-end checks (run `npm start` first, in another terminal):

```
node tools/check-polling.js        # encapsulation, no loss/duplicates, cross-protocol, receipts
npm run check:sync                 # accounts, offline sync, server restart (needs no running server)
npm run compare                    # WebSocket vs polling: delay and data used
```

## Before the demo

- Hard-refresh every phone after updating the code (the browser may keep the old page).
- Do a full test run with the same laptop, phones and hotspot you will use on the day.
- Set every phone's **auto-lock to 10 minutes or more**. A phone that locks drops its connection.
- Start the server, open the stats page on the laptop, and connect every phone before the TA arrives.

## Team

| Member | Part |
|---|---|
| Jana | Connections and group chat |
| Youssef Tarek | Protocol 1 (JSON over WebSocket) and main chat UI |
| Youssef Ahmad | Protocol 2 (HTTP polling), live server stats, protocol comparison |
| Shaza | Accounts, database and offline sync |
