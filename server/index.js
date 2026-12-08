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
            <p id="status">Connecting...</p>
            <script src="/socket.io/socket.io.js"></script>
            <script>
                const socket = io({ transports: ["websocket"] });

                socket.on("connect", () => {
                    document.getElementById("status").textContent =
                        "Connected! ID: " + socket.id;
                });

                socket.on("disconnect", () => {
                    document.getElementById("status").textContent =
                        "Disconnected. Reconnecting...";
                });
            </script>
        </body>
        </html>
    `);
});

const io = new Server(server, {
    pingInterval: 3000,
    pingTimeout: 5000
});

io.on("connection", (socket) => {
    console.log("Client connected:", socket.id);
    console.log("Active clients:", io.of("/").sockets.size);

    socket.on("disconnect", (reason) => {
        console.log("Client disconnected:", socket.id);
        console.log("Reason:", reason);
        console.log("Active clients:", io.of("/").sockets.size);
    });
});

server.listen(3000, "0.0.0.0", () => {
    console.log("Pingo server running on port 3000");
});
