const { randomUUID } = require("crypto");

const groups = new Map();

function createGroup(creator, name, members = []) {
    const groupId = randomUUID();

    const group = {
        groupId,
        name,
        members: new Set([creator, ...members])
    };

    groups.set(groupId, group);

    return getGroupInfo(groupId);
}

function joinGroup(groupId, username) {
    const group = groups.get(groupId);

    if (!group) {
        return null;
    }

    group.members.add(username);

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
    getGroupMembers,
    getGroupInfo,
    isGroupMember
};
