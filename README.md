# Family Chess Club ♟

A beginner-friendly chess website for playing with family — big buttons, plain
words, no accounts, no passwords. Tap a piece to see where it can move, tap a
square to preview the move, then tap **Confirm Move**. Nothing counts until
you confirm.

## Game modes

- **Play a Friend** — 1v1 online in a named room. 5-minute,
  10-minute, or no timer; pick your color; optional Chess960 (shuffled back
  rank) and clock handicap ("give them more time").
- **King of the Hill** — everyone joins the room and lines up. Winner
  stays on (streak counter), loser goes to the back of the line, next
  challenger steps up. Everyone else watches the live board.
- **Tournament** — 4-player single elimination (3 works too, one player gets
  a bye). Semifinals at the same time, winners meet in the final, bracket
  view, champion screen.
- **Round Robin League** — 3–6 players, everyone plays everyone once,
  standings table (win = 1 point, draw = ½).
- **Play the Computer** — Easy / Medium / Hard, works with no server.
- **Pass & Play** — two humans, one device, board flips each turn (optional).
- **Puzzle Rush** — mate-in-1 and mate-in-2 puzzles against a 3-minute clock.
- **How to Play** — how every piece moves, in plain words with diagrams.

## How family joins

1. One person opens the site, types their name, picks a mode, and makes a
   room (named after them, e.g. "Jaylen's King of the Hill").
2. Everyone else opens the same site, types their name, and sees the room
   under **Rooms** on the home screen — game mode, who has joined, and how
   many seats are taken. **Join game** takes a seat; **Watch** only watches
   and never puts you in the game. That's it — no codes, no sign-ups ever.
3. If someone's connection drops, the site reconnects them to their seat
   automatically. After 2 minutes disconnected, the opponent can claim the win.

> **First game of the day:** the free server falls asleep when nobody's
> playing. The site shows "Waking up the clubhouse…" and connects on its own —
> it can take up to a minute the first time. After that it's instant.

## Deploying

The site is two pieces: a static website (GitHub Pages) and a small
WebSocket server (Render free tier). Both come from this one repo.

### 1. Server on Render

1. Push this repo to GitHub.
2. On [Render](https://render.com): **New → Web Service**, connect the repo.
3. Settings:
   - **Root Directory:** `server`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Deploy. Render gives you a URL like
   `https://family-chess-server.onrender.com`. Visiting it should show `ok`.

### 2. Point the site at the server

Edit `config.js` and set the server URL to your Render URL with `wss://`:

```js
window.CHESS_SERVER_URL = "wss://family-chess-server.onrender.com";
```

(Use your actual Render hostname.) Commit and push.

### 3. Website on GitHub Pages

1. In the GitHub repo: **Settings → Pages**.
2. **Source:** Deploy from a branch → **Branch:** `main`, folder **`/ (root)`**.
3. Save. After a minute the site is live at
   `https://<username>.github.io/<repo>/` — that's the link to share with family.

## Running locally

```bash
# terminal 1 — server (port 10000)
cd server && npm install && npm start

# terminal 2 — website
python3 -m http.server 8000
# open http://localhost:8000  (client auto-uses ws://localhost:10000)
```

You can also point any copy of the site at a different server with
`?server=wss://example.com` in the URL.

## Tests

```bash
node tests/engine.test.js   # move generation, perft, castling, en passant,
                            # promotion, mate/stalemate, Chess960, puzzles
node tests/server.test.js   # full multiplayer flows with real WebSocket
                            # clients: duel, king of the hill, tournament,
                            # round robin, reconnect, forfeit, handicap
```

## How it's built

- Vanilla HTML/CSS/JS, no build step, no external assets or fonts. Chess
  pieces are Unicode glyphs.
- `chess.js` is the shared rules engine (legal moves, check/checkmate,
  castling, en passant, promotion, Chess960). `server/chess.js` is an
  identical copy so the server folder is self-contained — a test checks the
  two copies match. **If you edit one, copy it over the other.**
- `server/server.js` is the authoritative multiplayer server (only dependency:
  `ws`). It validates every move and owns the clocks, so nobody can cheat by
  tampering with their browser. Rooms live in memory; if the server restarts,
  in-progress games are lost (just start a new room).
- `puzzles.js` holds the Puzzle Rush positions; every puzzle's mate is
  verified by the engine tests.

## Credits

Chess piece artwork: the Staunton set by [Cburnett](https://commons.wikimedia.org/wiki/User:Cburnett)
via Wikimedia Commons (`Chess_*t45.svg`), licensed
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
