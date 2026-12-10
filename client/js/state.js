// Pingo chat page: the shared state and how it is saved on this phone (Youssef Tarek).
//
// The page scripts (state, avatar, render, typing, history, messages, session, then chat.js)
// are plain <script> files that share one global scope, like js/transport.js shares ChatClient.
// This file only holds data and the small helpers every other file uses.

'use strict';

const STATUS_TEXT = { sending: '…', received: '✓', delivered: '✓✓', failed: 'not sent' };
const RANK = { sending: 0, received: 1, delivered: 2 };

const $ = id => document.getElementById(id);

let me = null;          // my username
let token = null;       // login token from the server (Shaza)
let chat = null;        // ChatClient
const pendingLeaves = {}; // request id -> groupId, until the server acks it
let groups = {};        // groupId -> { groupId, name, members } (from the server's group_info)
let contacts = [];      // usernames (or group ids) I can chat with
let logs = {};          // contact -> array of { id, from, text, time, status? }
let unread = {};        // contact -> unread count
let current = null;     // open chat
let hookedSocket = null;

// ---------- saving (so a reload keeps the history: lastSeq is saved by ChatClient) ----------
const key = what => 'pingo:' + what + ':' + me;
function save() {
  try {
    localStorage.setItem(key('groups'), JSON.stringify(groups));
    localStorage.setItem(key('logs'), JSON.stringify(logs));
    localStorage.setItem(key('contacts'), JSON.stringify(contacts));
  } catch (e) { /* storage full or blocked: the chat still works */ }
}
function load() {
  try { groups = JSON.parse(localStorage.getItem(key('groups'))) || {}; } catch (e) { groups = {}; }
  try { logs = JSON.parse(localStorage.getItem(key('logs'))) || {}; } catch (e) { logs = {}; }
  try { contacts = JSON.parse(localStorage.getItem(key('contacts'))) || []; } catch (e) { contacts = []; }
  // The page was closed while sending: those messages were never confirmed.
  Object.keys(logs).forEach(c => logs[c].forEach(m => { if (m.status === 'sending') m.status = 'failed'; }));
  contacts = contacts.filter(c => c !== me);
  contacts.forEach(c => { if (!logs[c]) logs[c] = []; unread[c] = 0; });
}

function addContact(name) {
  if (!name || name === me || contacts.indexOf(name) !== -1) return;
  contacts.push(name);
  if (!logs[name]) logs[name] = [];
  if (unread[name] === undefined) unread[name] = 0;
}

function findMessage(id) {
  for (const c of Object.keys(logs)) {
    const m = logs[c].find(x => x.id === id);
    if (m) return m;
  }
  return null;
}

const sentAt = {};
const speed = { received: [], delivered: [] };

function labelOf(c) { return groups[c] ? groups[c].name : c; }
