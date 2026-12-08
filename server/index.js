const http = require("http");
const { Server } = require("socket.io");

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
                        console.log("Received:", msg);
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
    io.to("user:" + username).emit("message", msg);
}

io.on("connection", (socket) => {
    const username = socket.data.username;

    socket.join("user:" + username);

    console.log("Client connected:", username);
    console.log("Socket ID:", socket.id);
    console.log("Active clients:", io.of("/").sockets.size);

    socket.on("message", (raw) => {
        console.log("Message from", username, raw);

        // Protocol handler will be integrated here.
        // handle(raw, socket.data.username);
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
