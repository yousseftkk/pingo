const { test } = require("node:test");
const assert = require("node:assert/strict");
const { handleGroupRequest } = require("./groupHandler");
const { getGroupMembers } = require("./groups");

function setup() {
    const replies = [];
    const stored = [];

    const deliver = (user, msg) => {
        replies.push({ user, msg });
    };

    const store = {
        add(msg, recipients) {
            stored.push({ msg, recipients });
        }
    };

    return { replies, stored, deliver, store };
}

test("Create group and notify all members", () => {
    const ctx = setup();

    const handled = handleGroupRequest({
        type: "create_group",
        id: "create-test-1",
        from: "jana",
        name: "Networks Team",
        members: ["youssef", "youssefahmad", "shaza"]
    }, "jana", ctx.deliver, ctx.store);

    assert.equal(handled, true);
    assert.equal(ctx.replies[0].msg.status, "received");
    assert.equal(ctx.stored.length, 1);
    assert.equal(ctx.stored[0].msg.type, "group_info");
    assert.equal(ctx.stored[0].msg.name, "Networks Team");

    assert.deepEqual(ctx.stored[0].recipients, [
        "jana", "youssef", "youssefahmad", "shaza"
    ]);
});

test("Join group and notify updated membership", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "create_group",
        id: "create-test-2",
        from: "jana",
        name: "Join Test",
        members: ["youssef"]
    }, "jana", ctx.deliver, ctx.store);

    const groupId = ctx.stored[0].msg.groupId;

    handleGroupRequest({
        type: "join_group",
        id: "join-test-1",
        from: "shaza",
        groupId
    }, "shaza", ctx.deliver, ctx.store);

    assert.equal(ctx.replies[1].msg.status, "received");
    assert.equal(ctx.stored.length, 2);

    assert.deepEqual(getGroupMembers(groupId), [
        "jana", "youssef", "shaza"
    ]);

    assert.deepEqual(ctx.stored[1].recipients, [
        "jana", "youssef", "shaza"
    ]);
});

test("Reject joining an unknown group", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "join_group",
        id: "join-test-2",
        from: "jana",
        groupId: "unknown-group"
    }, "jana", ctx.deliver, ctx.store);

    assert.equal(ctx.replies[0].msg.type, "error");
    assert.equal(ctx.stored.length, 0);
});

test("Reject spoofed group creator", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "create_group",
        id: "create-test-3",
        from: "youssef",
        name: "Invalid Group",
        members: []
    }, "jana", ctx.deliver, ctx.store);

    assert.equal(ctx.replies[0].msg.type, "error");
    assert.equal(ctx.stored.length, 0);
});

test("Ignore unrelated message types", () => {
    const ctx = setup();

    const handled = handleGroupRequest({
        type: "message"
    }, "jana", ctx.deliver, ctx.store);

    assert.equal(handled, false);
    assert.equal(ctx.replies.length, 0);
    assert.equal(ctx.stored.length, 0);
});
