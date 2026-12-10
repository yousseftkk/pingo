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

test("Reject invalid group request inputs", () => {
    const valid = {
        type: "create_group",
        id: "validation-test",
        from: "jana",
        name: "Valid Group",
        members: ["shaza"]
    };

    const invalid = [
        { id: "" },
        { id: " ".repeat(5) },
        { id: "x".repeat(101) },
        { name: "" },
        { name: " ".repeat(5) },
        { name: "x".repeat(101) },
        { members: "shaza" },
        { members: [""] },
        { members: [123] },
        { members: ["x".repeat(51)] }
    ];

    for (const fields of invalid) {
        const ctx = setup();

        handleGroupRequest(
            { ...valid, ...fields },
            "jana",
            ctx.deliver,
            ctx.store
        );

        assert.equal(ctx.replies.length, 1);
        assert.equal(ctx.replies[0].msg.type, "error");
        assert.equal(ctx.stored.length, 0);
    }
});

test("Reject invalid authenticated usernames", () => {
    for (const username of ["", " jana ", "x".repeat(51)]) {
        const ctx = setup();

        handleGroupRequest({
            type: "create_group",
            id: "invalid-user",
            from: username,
            name: "Test Group",
            members: []
        }, username, ctx.deliver, ctx.store);

        assert.equal(ctx.replies[0].msg.type, "error");
        assert.equal(ctx.stored.length, 0);
    }
});

test("Joining accepts surrounding whitespace in group ID", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "create_group",
        id: "trim-create",
        from: "jana",
        name: "Trim Test",
        members: []
    }, "jana", ctx.deliver, ctx.store);

    const groupId = ctx.stored[0].msg.groupId;

    handleGroupRequest({
        type: "join_group",
        id: "trim-join",
        from: "shaza",
        groupId: " " + groupId + " "
    }, "shaza", ctx.deliver, ctx.store);

    assert.equal(ctx.replies[1].msg.status, "received");
    assert.ok(getGroupMembers(groupId).includes("shaza"));
});


test("Leave group: remaining members and the leaver get the new member list", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "create_group", id: "leave-create", from: "jana", name: "Leave Test",
        members: ["youssef", "shaza"]
    }, "jana", ctx.deliver, ctx.store);
    const groupId = ctx.stored[0].msg.groupId;

    const handled = handleGroupRequest({
        type: "leave_group", id: "leave-1", from: "shaza", groupId
    }, "shaza", ctx.deliver, ctx.store);

    assert.equal(handled, true);
    assert.equal(ctx.replies[1].user, "shaza");
    assert.equal(ctx.replies[1].msg.status, "received");
    assert.deepEqual(getGroupMembers(groupId), ["jana", "youssef"]);
    assert.equal(ctx.stored[1].msg.type, "group_info");
    assert.deepEqual(ctx.stored[1].msg.members, ["jana", "youssef"]);
    assert.deepEqual(ctx.stored[1].recipients, ["jana", "youssef", "shaza"]);   // shaza gets it too, so her devices drop the group
});

test("Leave group: a repeated request is acked once more and changes nothing", () => {
    const ctx = setup();

    handleGroupRequest({
        type: "create_group", id: "leave-create-2", from: "jana", name: "Leave Test 2", members: ["shaza"]
    }, "jana", ctx.deliver, ctx.store);
    const groupId = ctx.stored[0].msg.groupId;
    const leave = { type: "leave_group", id: "leave-2", from: "shaza", groupId };

    handleGroupRequest(leave, "shaza", ctx.deliver, ctx.store);
    handleGroupRequest(leave, "shaza", ctx.deliver, ctx.store);

    assert.equal(ctx.replies[2].msg.status, "received");
    assert.equal(ctx.stored.length, 2);
});

test("Leave group: rejects an unknown group or a non-member", () => {
    const ctx = setup();

    handleGroupRequest({ type: "leave_group", id: "leave-3", from: "jana", groupId: "unknown-group" },
        "jana", ctx.deliver, ctx.store);
    assert.equal(ctx.replies[0].msg.type, "error");

    handleGroupRequest({
        type: "create_group", id: "leave-create-4", from: "jana", name: "Leave Test 4", members: []
    }, "jana", ctx.deliver, ctx.store);
    const groupId = ctx.stored[0].msg.groupId;

    handleGroupRequest({ type: "leave_group", id: "leave-4", from: "youssef", groupId },
        "youssef", ctx.deliver, ctx.store);
    assert.equal(ctx.replies[ctx.replies.length - 1].msg.type, "error");
    assert.equal(ctx.stored.length, 1);
});
