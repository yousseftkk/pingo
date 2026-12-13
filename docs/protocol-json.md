# Pingo Protocol 1: JSON over WebSocket

Every message is one JSON object sent as one Socket.IO event named "message". Messages are
always built with JSON.stringify and read with JSON.parse (never string splitting), so
special characters (Arabic, quotes, braces, pipes, backslashes, newlines) arrive
exactly as typed.

## PDF section (about ¾ page: paste this into the team PDF)

### Protocol 1: JSON over WebSocket, and the latency metric (Youssef Tarek)

**Protocol 1: JSON over WebSocket**

- **Format:** one JSON object per Socket.IO event named `message`, built with `JSON.stringify` and read with `JSON.parse`, so Arabic, quotes, braces, pipes, backslashes and newlines arrive exactly as typed.

| Type | Fields and their meaning |
|---|---|
| `message` | `id` unique id made by the sender; `from`, `to` usernames; `text` body, not empty; `time` send time in ms; `seq` added by the server only: position in the receiver's mailbox |
| `ack` | `id` message confirmed; `status` received (server has it) or delivered (receiver has it); `seq` optional, the phone's new lastSeq |
| `error` | `id` of the rejected message; `reason` why |
| `create_group`, `join_group`, `leave_group` | `id`, `from`; `name` and `members` (create) or `groupId` (join, leave) |
| `group_info`, `group_message` | server sends `groupId`, `name`, `members`; a group message is a message with `groupId` instead of `to` |

- **Rules:** every valid message gets an `ack`, also a repeat. A missing field, wrong type, unknown type or empty text gets an `error` (never a silent drop). The sender re-sends with the same `id` until acked (waits up to 5 s for the ack, retries after 1.5 s); the server and the phone ignore ids they have seen.
- **Order and catch-up:** each user has a mailbox numbered 1, 2, 3 (`seq`). The phone accepts only `lastSeq + 1` and confirms cumulatively, so a phone back from airplane mode gets all missed messages, in order, with no refresh.
- **Receipts:** ✓ server has it, ✓✓ receiver has it (in a group: every member has it). A `typing` hint is a separate event (at most every 2 s, never stored, WebSocket only).
- **Server restart:** the server has an id kept in the database. It changes only if the database is new; then phones reset their counters, so chat continues without a refresh.

**Metric: latency, phone to server to phone**

- **Setup:** 1 phone on Wi-Fi, about one room away from the router, laptop server, WebSocket, 20 messages of about 16 characters, 700 ms apart, each sent to itself and timed with the phone's own clock (no clock sync). The path has the same two hops as phone A to phone B.

| Protocol | Received | Average | Fastest | Slowest |
|---|---|---|---|---|
| WebSocket | 20/20 | 72 ms | 13 ms | 348 ms |

- The fastest value is the network and server at their best; the slowest is a Wi-Fi retransmission, so delay depends on radio conditions as well as the protocol.

**Known limits**

- Messages are not encrypted (plain HTTP/WebSocket on the local network). Typing hints do not reach polling phones. The ✓✓ of a group message waits for every member, so a member who never returns keeps it at ✓.

## Message types

### 1. message (client -> server -> receiver)
```json
{ "type": "message", "id": "youssef-1733500000000-1", "from": "youssef",
  "to": "jana", "text": "hello", "time": 1733500000000 }
```
| Field | Type | Meaning |
|---|---|---|
| type | string | always "message" |
| id | string | unique ID made by the sender: username-timestamp-counter |
| from | string | sender username |
| to | string | receiver username |
| text | string | message body, any characters, kept exactly as typed, not empty |
| time | number | send time in milliseconds since 1970 |
| seq | number | optional, added by the server only (see below) |

### 2. ack
```json
{ "type": "ack", "id": "youssef-1733500000000-1", "status": "received" }
```
| Field | Type | Meaning |
|---|---|---|
| type | string | always "ack" |
| id | string | ID of the message being acknowledged |
| status | string | "received" (server has it) or "delivered" (receiver has it) |
| seq | number | optional, only on a "delivered" ack sent by a phone (see below) |

### 3. error
```json
{ "type": "error", "id": "youssef-1733500000000-1", "reason": "missing field: to" }
```

### 4. create_group (client -> server)
```json
{ "type": "create_group", "id": "jana-1733500000000-1", "from": "jana",
  "name": "Networks team", "members": ["youssef", "shaza"] }
```
The server makes the group (the server creates the groupId, e.g. "g-1"), adds the creator
and the members, replies with an ack and sends group_info to every member.

### 5. join_group (client -> server)
```json
{ "type": "join_group", "id": "shaza-1733500000000-2", "from": "shaza", "groupId": "g-1" }
```
Reply: ack, then group_info. If the group does not exist: error.

### 5b. leave_group (client -> server)
```json
{ "type": "leave_group", "id": "shaza-1733500000000-4", "from": "shaza", "groupId": "g-1" }
```
Reply: ack. The server removes the member and sends group_info (the new member list) to the members
who stay, so they can show "shaza left the group", and also to the leaver: a group_info that no longer
lists the leaver tells all their devices to drop the group (also a device that logs in later and
replays its mailbox). The leaver gets no more group messages, and the group is no longer part of
their history. If the group does not exist
or the user is not a member: error. Joining again later (join_group) works.

### 6. group_info (server -> member)
```json
{ "type": "group_info", "groupId": "g-1", "name": "Networks team",
  "members": ["jana", "youssef", "shaza"] }
```

### 7. group_message (client -> server -> every other member)
```json
{ "type": "group_message", "id": "youssef-1733500000000-3", "from": "youssef",
  "groupId": "g-1", "text": "hello team", "time": 1733500000000 }
```
Same fields as message, but groupId replaces to. seq is optional, server only.

## seq (added by the server, never by a client on a message)
- seq is the position of a message in the receiver's mailbox (1, 2, 3...).
- It appears only on message and group_message sent from the server to a client.
- Clients never send it on a message or group_message. If one does, the server removes it.
- Each receiver has its own counter, so a group message gets a separate seq per member.
- Polling asks for everything after seq N, so nothing is lost or repeated.
- id is the duplicate check across resends. seq is the order and the catch-up position.

## Delivered ack with seq
- A phone confirms received messages with
  `{ "type": "ack", "id": "...", "status": "delivered", "seq": 12 }`.
- seq on an ack is optional. It is the phone's new lastSeq, and it is cumulative: it means
  "I have every message in my mailbox up to seq 12", so a lost ack is covered by the next one.
- The phone only accepts the next seq (lastSeq + 1). An id cannot replace this, because in a
  group the same message id has a different seq in each member's mailbox.
- The server records it (markReceived). The message store then tells each original sender
  `{ "type": "ack", "id": "<message id>", "status": "delivered" }`, one per newly confirmed
  message. For a group message this is sent once, when the LAST member has confirmed, so ✓✓ on the sender's
  screen means every member has it. A bad or repeated seq confirms nothing new, so nothing is sent.
- A phone using HTTP polling sends no ack: the `since` of its next poll is the same confirmation,
  so the sender is told "delivered" the same way.

## Typing hint (WebSocket only)
- While a user types, the phone sends the Socket.IO event `typing` with
  `{ "to": "<username or group id>" }`, at most once every 2 seconds.
- One-to-one: the server forwards `typing` with `{ "from": "<username>" }` to the other user only.
- Group: the server forwards `{ "from": "<username>", "group": "<group id>" }` to every other
  member, and ignores it if the sender is not a member. The receiver shows "ann is typing...",
  "ann and bob are typing..." or "3 people are typing...".
- It is not a protocol message: it has no id and no seq, it is never stored, acked or counted,
  and it is dropped if the other phone is offline. The receiver shows "typing..." for 3 seconds
  after the last hint, or until that user's message arrives.
- HTTP polling does not carry it (it would arrive up to a second late and add requests).

## Rules
1. The server replies to every valid message with an ack ("received"), even for a repeat.
2. The sender resends the same message (same id) if no ack arrives (it waits up to 5 seconds for the ack, then retries after 1.5 seconds).
3. The server and every client remember the IDs they have seen and ignore repeats.
4. The server rejects any message with a missing field, wrong field type, unknown
   type or empty text, and replies with an error (no silent drops).

## Group acknowledgements
- The sender gets one ack ("received") when the server accepts the group message.
- Each member's client sends back an ack ("delivered") with the same id. The server
  tracks delivery per (message id, member).
- A member who was offline gets the missed group messages on reconnect, and the
  server stops resending once that member has acked each one.
- Group messages are filed by groupId, so they never appear in one-to-one chats.
