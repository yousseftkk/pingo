# Connection and Group Management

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

Group membership and message storage are maintained
in memory and are not persistent across server restarts
in this implementation.

Username identification is not password-based authentication.
HTTP polling relies on the username supplied by the client.

Offline delivery applies while the server remains running.
