# picturethis

A Pictionary clone that runs across screens: a **main board** on a TV and
**one phone per player** used as both input (finger drawing) and private UI.
Players split into teams, take turns drawing, and shout out guesses — the
drawing mirrors onto the big screen in real time while a shared hourglass
counts down the team's turn.

Rules follow the published Pictionary game:

- Two teams. Alternate team turns.
- **60 seconds** per team turn (configurable).
- The team guesses the picture out loud. Anyone on the drawing team taps
  **Got it (+1)** to score and hand off to the next team.
- Timer runs out → no score, pen passes to the next team.
- **Pass pen** hands off to a **teammate only** (team clock keeps running).
  **End turn** gives the whole turn to the other team.
- No letters, numbers, gestures, or lip-sync while drawing.
- First team to the win target wins.

## Running

```
npm install
PORT=3000 npm start
```

Then open `http://localhost:3000/`, pick (or create) a room, open
`/board.html` on the TV, and scan a slot's QR code from each phone.

Or with Docker:

```
docker compose up --build
```

## Architecture notes

- **Server (`server.js`)** — Express + Socket.IO. One room per game, in
  memory. Any joined player can change settings (host-less by design).
- **Low-latency drawing** — normalized `[0,1]` coordinates, drawer batches
  pointer events into one `draw:points` emit per `requestAnimationFrame`,
  server relays via `socket.volatile.to(...)`. Reliable `draw:begin` /
  `draw:end` bracket the stroke.
- **Hourglass** — SVG + sand polygons in `public/js/hourglass.js`. Server
  is authoritative on timer state; clients compute the current remaining
  time from `endAt - Date.now()` to tick smoothly without high-frequency
  packets. Resets with a 2-second pre-roll at the start of each team turn.
- **Teams** — rotation alternates teams round-robin through each team's
  joined roster. Pass-pen is intra-team; Got-it / End-turn / timer-expiry
  are the only team-switch events.
