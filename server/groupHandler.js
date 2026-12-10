const {
    createGroup,
    joinGroup,
    leaveGroup,
    getGroupInfo
} = require("./groups");

const groupRequests = new Map();

function handleGroupRequest(msg, username, deliver, store) {
    if (!msg || (
        msg.type !== "create_group" &&
        msg.type !== "join_group" &&
        msg.type !== "leave_group"
    )) {
        return false;
    }

    function reject(reason) {
        deliver(username, {
            type: "error",
            id: typeof msg.id === "string" ? msg.id : "",
            reason
        });

        return true;
    }

    if (typeof msg.id !== "string" || !msg.id.trim() || msg.id.length > 100) {
        return reject("invalid message id");
    }

    if (typeof username !== "string" ||
        !username.trim() ||
        username.length > 50 ||
        username !== username.trim()) {
        return reject("invalid username");
    }

    if (msg.from !== username) {
        return reject("from does not match your username");
    }

    if (msg.type === "create_group") {
        if (typeof msg.name !== "string" || !msg.name.trim() || msg.name.trim().length > 100) {
            return reject("invalid group name");
        }

        if (!Array.isArray(msg.members) ||
            !msg.members.every(m =>
                typeof m === "string" &&
                m.trim() &&
                m.trim().length <= 50
            )) {
            return reject("invalid members");
        }
    }

    if ((msg.type === "join_group" || msg.type === "leave_group") &&
        (typeof msg.groupId !== "string" ||
        !msg.groupId.trim())) {
        return reject("invalid groupId");
    }

    const key = JSON.stringify([username, msg.id]);

    function acknowledge() {
        deliver(username, {
            type: "ack",
            id: msg.id,
            status: "received"
        });
    }
    if (groupRequests.has(key)) {
        acknowledge();
        return true;
    }

    let group;

    if (msg.type === "create_group") {
        group = createGroup(
            username,
            msg.name.trim(),
            msg.members.map(m => m.trim())
        );
    } else if (msg.type === "leave_group") {
        // The new member list goes to the members who stay and to the leaver (see recipients below).
        group = leaveGroup(msg.groupId.trim(), username);

        if (!group) {
            return reject("you are not a member of that group");
        }
    } else {
        group = joinGroup(msg.groupId.trim(), username);

        if (!group) {
            return reject("unknown group: " + msg.groupId);
        }
    }

    groupRequests.set(key, group.groupId);

    acknowledge();
    // On leave, the leaver gets the final member list too: it no longer lists them, which tells
    // every device of theirs (also one that logs in later and replays its mailbox) to drop the group.
    const recipients = msg.type === "leave_group" ? [...group.members, username] : group.members;

    store.add({
        ...group,
        id: "group-info:" + JSON.stringify([username, msg.id])
    }, recipients);
    console.log("Group updated:", group);

    return true;
}

module.exports = { handleGroupRequest };