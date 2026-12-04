# Runo

**Runo** is a real-time online multiplayer UNO-style card game for 2–4 friends, built with zero npm dependencies using Node.js 22+ built-ins (HTTP + Server-Sent Events) and plain HTML, CSS, and JavaScript.

## Running Locally

Requires **Node.js 22+**.

```bash
npm start
```

Open `http://localhost:3000` in your browser (or set `PORT` to override the default port).

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port the HTTP server listens on. |
| `ALLOWED_ORIGINS` | `http://localhost:3000`, `http://127.0.0.1:3000` (plus active `PORT`) | Comma-separated list of origins allowed for cross-origin API requests. |
| `RENDER_EXTERNAL_URL` | *(unset)* | Automatically added to allowed origins when hosted on Render. |
| `RENDER_API_KEY` | *(unset)* | Required only when running `npm run deploy`. |

### Running Tests

```bash
npm test
```

Runs automated rule and HTTP/SSE integration tests via `node --test`.

### Deploying to Render (Free Tier)

```bash
RENDER_API_KEY=<your-key> npm run deploy
```

The deploy script is idempotent: it looks up the Render free-tier web service `runo-neon` (creating it if needed with `plan: "free"`), triggers a deploy, waits until live, verifies `GET /api/health` returns `200`, and prints the public URL.

## Game Rules

### Deck & Deal
- **108 cards:** 4 colors (`red`, `yellow`, `green`, `blue`), each with one `0`, two each of `1`–`9`, two `Skip`, two `Reverse`, and two `+2` (25 per color), plus 4 `Wild` and 4 `Wild +4`.
- Each player is dealt **7 cards**.
- The opening discard is the **first number card (0–9)** found in the remaining draw pile. A round never starts on an action or Wild card.
- A random player goes first. Direction starts clockwise (seat/join order).

### Taking a Turn
On your turn, do exactly one of:
- **Play** one legal card from your hand:
  - Matches the **active color**, OR
  - Matches the **number or symbol** of the top discard, OR
  - Is a **Wild** or **Wild +4** (always legal, even if you hold cards matching the active color; no +4 challenges). You must choose the new active color.
- **Draw** one card. **Drawing always ends your turn**, even if the drawn card is playable. You may draw even when holding a playable card.

When the draw pile runs out, all discards except the top card are reshuffled into a new draw pile. If no cards remain anywhere, drawing gives no card and still ends your turn.

### Action Cards
- **Skip:** Next player loses their turn.
- **Reverse:** Reverses direction. With **2 players**, Reverse acts as a Skip and you go again.
- **+2 / Wild +4:** Next player draws 2 / 4 cards and loses their turn. **No stacking.**
- In **2-player** games, Skip, Reverse, +2, and Wild +4 all give you another turn.
- No jump-ins and no 7–0 hand swapping.

### The RUNO! House Rule
- You call **RUNO!** **on your own turn, when you have exactly 1 card left**, before playing that last card.
- You cannot call RUNO! with 2+ cards or out of turn.
- Calling RUNO! does **not** end your turn.
- Trying to play your final card without calling RUNO! first triggers a penalty: **the card stays in your hand, you draw 2 cards, and your turn ends.**
- Your call is cleared whenever you receive any card (draw, penalty, or +2/+4) or play a card. There is no catching other players.

### Winning & Rooms
- First player to empty their hand wins the round (+1 win count, carried across rounds). **A final action card still takes effect** (for example, winning with a `+2` still makes the next player draw 2).
- Rooms hold **2–4 players** with a 6-character hex code and invite link (`/?room=CODE`).
- Only the **host** can deal (requires at least 2 players and everyone connected) or remove other players.
- Leaving or removing a player mid-round cancels the round and returns everyone to the lobby.
- Disconnects are forgiving: players keep their seat, hand, and turn, and reconnect automatically on refresh/reopen. Rooms with no connected players expire after 2 hours.
