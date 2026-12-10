const { randomUUID } = require("crypto");

const groups = new Map();

// Persistence (Shaza): index.js calls useDatabase(db) at start-up. Existing groups
// are loaded from SQLite, and every create/join is saved, so groups survive a
// server restart. Without it (unit tests) groups live only in memory.
let database = null;

function useDatabase(db) {
    database = db;
    for (const g of db.loadGroups()) {
        groups.set(g.groupId, { groupId: g.groupId, name: g.name, members: new Set(g.members) });
    }
}

function persist(group) {
    if (database) database.saveGroup(group.groupId, group.name, [...group.members]);
}

function createGroup(creator, name, members = []) {
    const groupId = randomUUID();

    const group = {
        groupId,
        name,
        members: new Set([creator, ...members])
    };

    groups.set(groupId, group);
    persist(group);

    return getGroupInfo(groupId);
}

function joinGroup(groupId, username) {
    const group = groups.get(groupId);

    if (!group) {
        return null;
    }

    group.members.add(username);
    persist(group);

    return getGroupInfo(groupId);
}

/** Remove a member. Returns the group's new info, or null if the group or the membership does not exist. */
function leaveGroup(groupId, username) {
    const group = groups.get(groupId);

    if (!group || !group.members.has(username)) {
        return null;
    }

    group.members.delete(username);
    persist(group);

    return getGroupInfo(groupId);
}

function getGroupMembers(groupId) {
    const group = groups.get(groupId);

    return group ? [...group.members] : null;
}

function getGroupInfo(groupId) {
    const group = groups.get(groupId);

    if (!group) {
        return null;
    }

    return {
        type: "group_info",
        groupId: group.groupId,
        name: group.name,
        members: [...group.members]
    };
}

function isGroupMember(groupId, username) {
    const group = groups.get(groupId);

    return group ? group.members.has(username) : false;
}

module.exports = {
    createGroup,
    joinGroup,
    leaveGroup,
    getGroupMembers,
    getGroupInfo,
    isGroupMember,
    useDatabase
};
