const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");

const MessageStore = require("./core/messageStore");
const { getGroupMembers } = require("./groups");
const { createPollingRouter } = require("./protocols/polling");
const { attachWebSocketProtocol } = require("./protocols/websocket");

test("Group messaging across both protocols", { timeout: 15000 }, async () => {
    const app = express();
    const server = http.createServer(app);
    const io = new Server(server);
    const store = new MessageStore();

    const metrics = {
        record() {},
        recordDelivery() {},
        pollerSeen() {},
        wsOpened() {},
        wsClosed() {}
    };

    app.use("/poll", createPollingRouter({ store, metrics }));
    attachWebSocketProtocol(io, { store, metrics, getGroupMembers });

    let socket;

    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const base = "http://127.0.0.1:" + server.address().port;

        async function post(msg) {
            const response = await fetch(base + "/poll/send", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(msg),
                signal: AbortSignal.timeout(3000)
            });

            return {
                status: response.status,
                body: await response.json()
            };
        }

        async function poll(user, since = 0) {
            const response = await fetch(
                base + "/poll/messages?user=" + user + "&since=" + since,
                { signal: AbortSignal.timeout(3000) }
            );
            assert.equal(response.status, 200);
            return response.json();
        }

        socket = connect(base, {
            transports: ["websocket"],
            auth: { user: "shaza" },
            reconnection: false,
            timeout: 3000
        });

        await new Promise((resolve, reject) => {
            socket.once("connect", resolve);
            socket.once("connect_error", reject);
        });

        assert.equal(socket.io.engine.transport.name, "websocket");

        function waitForMessage(predicate) {
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    socket.off("message", listener);
                    reject(new Error("Expected WebSocket message not received"));
                }, 3000);

                function listener(msg) {
                    if (!predicate(msg)) return;
                    clearTimeout(timer);
                    socket.off("message", listener);
                    resolve(msg);
                }

                socket.on("message", listener);
            });
        }

        const groupEvent = waitForMessage(m => m.type === "group_info");

        const created = await post({
            type: "create_group",
            id: "integration-create",
            from: "jana",
            name: "Pingo Integration",
            members: ["shaza", "youssef", "youssefahmad"]
        });

        const group = await groupEvent;

        assert.equal(created.status, 200);
        assert.equal(created.body.status, "received");
        assert.deepEqual(group.members, [
            "jana", "shaza", "youssef", "youssefahmad"
        ]);

        console.log("PASS: Polling group creation reaches WebSocket members");

        const janaMailbox = await poll("jana");
        assert.equal(janaMailbox.messages[0].groupId, group.groupId);

        const incoming = waitForMessage(m => m.id === "poll-group-1");

        const sent = await post({
            type: "group_message",
            id: "poll-group-1",
            from: "jana",
            groupId: group.groupId,
            text: "Hello from polling",
            time: Date.now()
        });

        const received = await incoming;

        assert.equal(sent.body.status, "received");
        assert.equal(received.text, "Hello from polling");
        assert.equal(received.from, "jana");
        assert.equal(received.groupId, group.groupId);

        console.log("PASS: Polling to WebSocket group messaging");

        const ack = await socket.timeout(3000).emitWithAck("message", {
            type: "group_message",
            id: "ws-group-1",
            from: "shaza",
            groupId: group.groupId,
            text: "Hello from WebSocket",
            time: Date.now()
        });

        assert.equal(ack.status, "received");

        const reply = await poll("jana", janaMailbox.lastSeq);

        assert.equal(reply.messages.length, 1);
        assert.equal(reply.messages[0].text, "Hello from WebSocket");
        assert.equal(reply.messages[0].from, "shaza");

        console.log("PASS: WebSocket to polling group messaging");

        const rejected = await post({
            type: "group_message",
            id: "outsider-message",
            from: "outsider",
            groupId: group.groupId,
            text: "Unauthorized message",
            time: Date.now()
        });

        assert.equal(rejected.status, 400);
        assert.equal(rejected.body.type, "error");

        const after = await poll("jana", reply.lastSeq);
        assert.equal(after.messages.length, 0);

        console.log("PASS: Non-member group message rejected");

    } finally {
        if (socket) socket.disconnect();
        await new Promise(resolve => io.close(resolve));
    }
});
