# Near vs far from the Wi-Fi router (Shaza)

How to measure (about 10 minutes):
1. Start the server on the laptop (`npm start`). Log in on your phone at `http://<laptop-IP>:3000`.
2. Open `http://<laptop-IP>:3000/near-far.html` on the same phone.
3. Stand **next to the router**, choose *near*, write the distance (e.g. "1 m, no walls"), press **Run** once with WebSocket and once with HTTP.
4. Repeat in the **next room** (*medium*) and at the **farthest point** (*far*, 2+ walls).
5. The table at the bottom of the page (also `GET /api/nearfar`) has the numbers: copy them here.

Router: ________  Laptop: ________ (Wi-Fi / cable)  Phone: ________  Date: ________

| Place | Distance / walls | Path | Received | Avg (ms) | Median (ms) | Min (ms) | Max (ms) | Jitter (ms) |
|---|---|---|---|---|---|---|---|---|
| near | | WebSocket | /50 | | | | | |
| near | | HTTP | /50 | | | | | |
| medium | | WebSocket | /50 | | | | | |
| medium | | HTTP | /50 | | | | | |
| far | | WebSocket | /50 | | | | | |
| far | | HTTP | /50 | | | | | |

Conclusion (fill in after measuring):
- Near → far: average delay went from ___ ms to ___ ms, jitter from ___ to ___ ms, lost ___ pings.
- HTTP is slower than WebSocket at every distance because each ping opens a new request with full headers.
