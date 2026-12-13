# Near vs far from the Wi-Fi router (Shaza)

Measured with `client/near-far.html`: 50 pings phone → laptop → phone, one every 200 ms,
timed with the phone's own clock. Lost = no answer within 2 s. Jitter = average change
between two consecutive pings. Results saved by the server in SQLite (table `nearfar`).

Setup: laptop running the server on home Wi-Fi (192.168.1.36), iPhone (Safari) on the same
Wi-Fi. Date: 10 Dec 2026. "Near" = next to the router, "far" = farthest point with Wi-Fi.

| Place | Path | Received | Avg (ms) | Median (ms) | Min (ms) | Max (ms) | Jitter (ms) |
|---|---|---|---|---|---|---|---|
| near | WebSocket | 50/50 | 143.7 | 191.5 | 6 | 299 | 67.8 |
| near | HTTP | 50/50 | 165.3 | 204.0 | 12 | 412 | 104.9 |
| far | WebSocket | 50/50 | 207.7 | 198.0 | 11 | 1027 | 187.6 |
| far | HTTP | 50/50 | 213.8 | 162.0 | 14 | 653 | 189.4 |

## What it shows

- **Far is slower on average:** WebSocket 144 → 208 ms (+45%), HTTP 165 → 214 ms (+29%).
- **The typical ping hardly changed** (median about 160–200 ms in all four runs). What grows far
  away are the **spikes**: the worst WebSocket ping went from 0.3 s to 1.0 s and the jitter almost
  tripled (68 → 188 ms). A weaker signal means more Wi-Fi frames have to be re-sent, so some
  pings take much longer while most are unaffected.
- **No pings were lost**, even far away: Wi-Fi re-sends lost frames itself, and the app's acks and
  offline sync cover anything that still goes missing.
- **WebSocket beat HTTP near the router** (144 vs 165 ms avg, 68 vs 105 ms jitter): an open
  connection skips the new request and headers each time. Far away the two were almost equal,
  because the radio, not the protocol, was then the slow part.
- **The minimum stayed low (6–14 ms)**, so the network itself can be fast; the high medians are
  most likely the phone's Wi-Fi power saving, which lets the radio doze between pings.
