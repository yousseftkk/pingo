const http = require("http");
const { Server } = require("socket.io");
const { createGroup, joinGroup, getGroupInfo } = require("./groups");

const groupRequests = new Map();

const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Pingo</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
        </head>
        <body>
            <h1>Pingo Connection Test</h1>
            <input id="username" placeholder="Enter username">
            <button onclick="connect()">Connect</button>
            <p id="status">Not connected</p>

            <script src="/socket.io/socket.io.js"></script>
            <script>
                let socket;

                function connect() {
                    const username = document.getElementById("username").value.trim();

                    if (!username) {
                        alert("Enter a username");
                        return;
                    }

                    if (socket) socket.disconnect();

                    socket = io({
                        transports: ["websocket"],
                        auth: { username }
                    });

                    socket.on("connect", () => {
                        document.getElementById("status").textContent =
                            "Connected as: " + username;
                    });

                    socket.on("disconnect", () => {
                        document.getElementById("status").textContent =
                            "Disconnected. Reconnecting...";
                    });

                    socket.on("connect_error", (error) => {
                        document.getElementById("status").textContent =
                            error.message;
                    });

                    socket.on("message", (msg) => {
                        console.log("Received:", typeof msg === "string" ? JSON.parse(msg) : msg);
                    });
                }
            </script>
        </body>
        </html>
    `);
});

const io = new Server(server, {
    pingInterval: 3000,
    pingTimeout: 5000
});

// Identify each connection
io.use((socket, next) => {
    const username = socket.handshake.auth.username;

    if (typeof username !== "string" || !username.trim()) {
        return next(new Error("Username is required"));
    }

    socket.data.username = username.trim();
    next();
});

// Deliver a protocol message to a user
function deliver(username, msg) {
    io.to("user:" + username).emit("message", JSON.stringify(msg));
}

io.on("connection", (socket) => {
    const username = socket.data.username;

    socket.join("user:" + username);

    console.log("Client connected:", username);
    console.log("Socket ID:", socket.id);
    console.log("Active clients:", io.of("/").sockets.size);

    socket.on("message", (raw) => {
        console.log("Message from", username, raw);

        let msg;

        try {
            msg = typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch {
            deliver(username, {
                type: "error",
                id: "",
                reason: "invalid JSON"
            });
            return;
        }

        function reject(reason) {
            deliver(username, {
                type: "error",
                id: typeof msg?.id === "string" ? msg.id : "",
                reason
            });
        }

        if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
            return reject("invalid message");
        }

        if (msg.type !== "create_group" && msg.type !== "join_group") {
            return reject("message type not integrated yet");
        }

        if (typeof msg.id !== "string" || !msg.id.trim()) {
            return reject("invalid message id");
        }

        if (msg.from !== username) {
            return reject("from does not match your username");
        }

        if (msg.type === "create_group") {
            if (typeof msg.name !== "string" || !msg.name.trim()) {
                return reject("invalid group name");
            }

            if (!Array.isArray(msg.members) ||
                !msg.members.every(m => typeof m === "string" && m.trim())) {
                return reject("invalid members");
            }
        }

        if (msg.type === "join_group" &&
            typeof msg.groupId !== "string") {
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
            deliver(username, getGroupInfo(groupRequests.get(key)));
            return;
        }

        let group;

        if (msg.type === "create_group") {
            group = createGroup(username, msg.name, msg.members);
        } else {
            group = joinGroup(msg.groupId, username);

            if (!group) {
                return reject("unknown group: " + msg.groupId);
            }
        }

        groupRequests.set(key, group.groupId);

        acknowledge();

        for (const member of group.members) {
            deliver(member, group);
        }

        console.log("Group updated:", group);
        
    });

    socket.on("disconnect", (reason) => {
        console.log("Client disconnected:", username);
        console.log("Reason:", reason);
        console.log("Active clients:", io.of("/").sockets.size);
    });
});

server.listen(3000, "0.0.0.0", () => {
    console.log("Pingo server running on port 3000");
});

