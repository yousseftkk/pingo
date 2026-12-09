const { test } = require("node:test");
const assert = require("node:assert/strict");
const MessageStore = require("./core/messageStore");
const { handleGroupRequest } = require("./groupHandler");
const { getGroupMembers } = require("./groups");
const { createHandler } = require("./protocols/json-ws");

function setup() {
    const store = new MessageStore();
    const replies = [];

    const deliver = (user, msg) => {
        replies.push({ user, msg });
    };

    return { store, replies, deliver };
}

function create(ctx, id) {
    const request = {
        type: "create_group",
        id,
        from: "jana",
        name: "Reliability Test",
        members: ["youssef", "youssefahmad", "shaza"]
    };

    handleGroupRequest(request, "jana", ctx.deliver, ctx.store);

    const group = ctx.store.getSince("jana", 0)[0].msg;

    return { request, group };
}

test("Duplicate creation does not create another group", () => {
    const ctx = setup();
    const { request, group } = create(ctx, "duplicate-create");

    handleGroupRequest(request, "jana", ctx.deliver, ctx.store);

    assert.equal(ctx.replies.length, 2);
    assert.ok(ctx.replies.every(r => r.msg.status === "received"));

    for (const member of group.members) {
        const entries = ctx.store.getSince(member, 0);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].msg.groupId, group.groupId);
    }
});

test("Duplicate joining does not repeat membership updates", () => {
    const ctx = setup();
    const { group } = create(ctx, "duplicate-join-create");

    const request = {
        type: "join_group",
        id: "duplicate-join",
        from: "newmember",
        groupId: group.groupId
    };

    handleGroupRequest(request, "newmember", ctx.deliver, ctx.store);
    handleGroupRequest(request, "newmember", ctx.deliver, ctx.store);

    const members = getGroupMembers(group.groupId);

    assert.equal(members.filter(m => m === "newmember").length, 1);
    assert.equal(ctx.store.getSince("newmember", 0).length, 1);
    assert.equal(ctx.store.getSince("jana", 0).length, 2);

    assert.equal(ctx.replies[1].msg.status, "received");
    assert.equal(ctx.replies[2].msg.status, "received");
});

test("Offline group members retrieve messages once and in order", () => {
    const ctx = setup();
    const { group } = create(ctx, "offline-create");

    const handler = createHandler({
        store: ctx.store,
        deliver: ctx.deliver,
        getGroupMembers
    });

    for (let i = 1; i <= 5; i++) {
        const message = {
            type: "group_message",
            id: "offline-message-" + i,
            from: "jana",
            groupId: group.groupId,
            text: "Message " + i,
            time: Date.now()
        };

        handler.handle(message, "jana");
        handler.handle({ ...message }, "jana");
    }

    for (const user of ["youssef", "youssefahmad", "shaza"]) {
        const entries = ctx.store.getSince(user, 1);

        assert.equal(entries.length, 5);

        assert.deepEqual(
            entries.map(e => e.msg.text),
            ["Message 1", "Message 2", "Message 3",
             "Message 4", "Message 5"]
        );

        assert.deepEqual(
            entries.map(e => e.seq),
            [2, 3, 4, 5, 6]
        );

        ctx.store.markReceived(user, 6);

        assert.equal(ctx.store.getSince(user, 6).length, 0);
    }

    assert.equal(ctx.store.getSince("jana", 1).length, 0);
});
