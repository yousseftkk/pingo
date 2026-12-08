const assert = require("node:assert/strict");

const {
    createGroup,
    joinGroup,
    getGroupMembers,
    getGroupInfo,
    isGroupMember
} = require("./groups");

const group = createGroup("jana", "Networks Team", ["youssef"]);

assert.ok(group.groupId);
assert.equal(group.type, "group_info");
assert.equal(group.name, "Networks Team");
assert.deepEqual(group.members, ["jana", "youssef"]);
console.log("PASS: Group creation");

joinGroup(group.groupId, "shaza");
assert.deepEqual(getGroupMembers(group.groupId), ["jana", "youssef", "shaza"]);
console.log("PASS: Group joining");

joinGroup(group.groupId, "shaza");
assert.equal(getGroupMembers(group.groupId).length, 3);
console.log("PASS: Duplicate member prevention");

assert.equal(isGroupMember(group.groupId, "jana"), true);
assert.equal(isGroupMember(group.groupId, "unknown"), false);
console.log("PASS: Membership checking");

assert.equal(joinGroup("invalid-id", "jana"), null);
assert.equal(getGroupInfo("invalid-id"), null);
assert.equal(getGroupMembers("invalid-id"), null);
console.log("PASS: Invalid group handling");

const secondGroup = createGroup("jana", "Second Group");
assert.notEqual(group.groupId, secondGroup.groupId);
console.log("PASS: Unique group IDs");

console.log("All group management tests passed!");
