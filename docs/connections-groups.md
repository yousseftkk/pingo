# Connection and Group Management

## PDF section

### Connection management and group chat (Jana)

**Network and link layers**
- The laptop hosts the Node.js server on port 3000. Phones access it through its local IP address over Wi-Fi.
- Wi-Fi (IEEE 802.11) carries frames, IP identifies hosts, and TCP provides reliable transport for WebSocket and HTTP.

**Connection handling**
- Socket.IO supports simultaneous client connections and username-based rooms for targeted delivery.
- Heartbeat and disconnect events track connection status. Disconnecting one client does not interrupt other clients.

**Group chat and main design decision**
- Users can create groups with unique IDs, join existing groups, and exchange messages through separate group conversations.
- Main design decision: one stored copy per recipient. The server validates sender membership and stores a separate copy in each recipient's mailbox with that recipient's next sequence number.
- Offline members retrieve missed messages in order after reconnecting. Message IDs and sequence numbers support duplicate prevention.
- Both WebSocket and HTTP polling share the same group management and message storage.

**Testing**
- Automated tests cover group creation, joining, membership validation, duplicate requests, invalid inputs, offline retrieval, message ordering, and cross-protocol communication.

**Metric: Scalability**

Method: 50 WebSocket round-trip pings per configuration, with a 200 ms pause between pings and a 2-second timeout. Each JSON ping payload is 7-8 bytes (approximately 8 bytes), excluding protocol headers. The same phone, Wi-Fi network, and location (next room from the router) were maintained throughout.

| Connected clients | Avg (ms) | Median (ms) | Min (ms) | Max (ms) | Jitter (ms) | Lost |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 7.0 | 6 | 4 | 37 | 2.2 | 0/50 |
| 2 | 7.5 | 6 | 4 | 25 | 2.9 | 0/50 |
| 3 | 9.7 | 9 | 6 | 51 | 2.7 | 0/50 |
| 4 | 7.9 | 6 | 4 | 60 | 3.5 | 0/50 |

All 200 pings succeeded. Average RTT remained below 10 ms, increasing by only 0.9 ms between one and four clients. Idle clients generate little traffic apart from connection maintenance, and the server handles sockets independently. The temporary increase at three clients is consistent with normal Wi-Fi or scheduling variation, although its exact cause was not established.

Measurement limitation: one physical phone and up to three idle laptop browser clients were used. Pings use the separate /nearfar namespace, so the experiment measures server responsiveness rather than group-message delivery latency or four-device Wi-Fi contention.

**Known feature limitations**
- Anyone who knows a valid group ID can join; there is no invitation approval or administrator-based member removal.
- Separate mailbox copies increase storage and delivery work with group size.
- The group delivery indicator is completed only after all recipients acknowledge delivery.
- Typing notifications are supported through WebSocket only.



## Overview

This component manages client connections, username
identification, group creation, group joining, and group
messaging in Pingo.

It supports both WebSocket and HTTP polling using the
shared server message store.

## Connection Management

- Socket.IO manages real-time client connections.
- Each WebSocket client identifies itself using a username.
- Each client joins a room associated with its username.
- Multiple users can communicate simultaneously.
- Disconnected clients can retrieve missed messages.
- HTTP polling provides an alternative communication method.

## Group Management

Groups are identified using unique UUIDs.

Each group contains:

- Group ID
- Group name
- Set of member usernames

The creator is automatically included in the group.
Using a Set prevents duplicate members.

## Group Protocol

### Create Group

The create_group request contains:

- type
- id
- from
- name
- members

The server creates the group, acknowledges the request,
and distributes group_info to all members.

### Join Group

The join_group request contains:

- type
- id
- from
- groupId

The server checks that the group exists, adds the user,
and distributes the updated membership information.

### Leave Group

The leave_group request has the same fields as join_group (type, id, from, groupId).

The server checks that the group exists and that the user is a member, removes the user,
acknowledges the request and sends the updated membership information to the members who stay and to the
user who left (it no longer lists them, so all their devices drop the group). The user who left receives
no further group messages.

### Group Message

The group_message request contains:

- type
- id
- from
- groupId
- text
- time

Only group members can send messages to the group.
Messages are distributed to every member except the sender.

## Reliability

- Duplicate group requests are acknowledged without
  repeating their effects.
- Duplicate message IDs prevent repeated message storage.
- Each recipient has an independent sequence number.
- Offline members can retrieve missed messages in order.
- Both protocols use the same message store.
- Clients can communicate across different protocols.

## Validation

The server rejects invalid group names, malformed requests,
invalid usernames, unknown groups, and unauthorized
group messages.

Group names and request IDs are limited to 100 characters.
Usernames are limited to 50 characters.

## Implementation Files

- server/groups.js
- server/groupHandler.js
- server/protocols/websocket.js
- server/protocols/polling.js
- client/js/transport.js
- client/chat.js
- client/index.html

## Automated Testing

Run the group-specific tests:

    node --test server/groups.test.js server/groupHandler.test.js server/groupIntegration.test.js server/groupReliability.test.js

The tests cover:

- Group creation and joining
- Membership validation
- Duplicate requests
- Invalid input handling
- Offline message retrieval
- Cross-protocol group messaging
- Message ordering
- Non-member rejection

The integration test starts an isolated local server.
The main application does not need to be running.

## Manual Testing

1. Start the application using npm start.
2. Open localhost:3000 in two separate browser profiles.
3. Log in using different usernames.
4. Create a group containing both users.
5. Select WebSocket on one client.
6. Select HTTP polling on the other client.
7. Exchange group messages in both directions.
8. Copy the group ID and join using another username.
9. Disconnect and reconnect a member to test offline delivery.

## Current Limitations

- Anyone who knows a valid group ID can join. Invitation approval and administrator-based member removal are not supported.
- Group messages require a separate mailbox copy for each recipient, so storage and delivery work increase with group size.
- The group delivery indicator is completed only when all recipients acknowledge delivery.
- Typing notifications are supported through WebSocket only.
- The application uses a single server; large-scale performance has not been established.

Groups and messages are now persisted in SQLite through the integrated database implementation. Registered users authenticate using account credentials and session tokens. Offline retrieval is supported across server restarts through persistent mailboxes.

The scalability experiment used one physical phone and up to three idle browser clients on the server laptop. It does not establish performance under heavy simultaneous messaging or with four physical phones.

