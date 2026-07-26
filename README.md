# 🌱 Garden Gauntlet

A local hotseat board game for **up to 4 players**. Roll the die, race your sprout
around a branching garden track, survive the surprises on each tile, and build a
network of **plant fortresses** to slow your rivals down. First player to finish
their laps wins.

Built as a self-contained static web app (React + htm loaded via CDN, no bundler),
published to Netlify from `public/`.

## How to play

1. **Setup** — pick a map (Small / Medium / Large), 2–4 players, and how many laps win.
2. **Roll & move** — roll the die, then move. Roads are **one-way** — follow the arrows.
   At a **fork** you choose your lane; both lanes of a split are **exactly the same
   length**, so the choice is *which gauntlet of enemy plants do I run*, not which is
   shorter. You may **reroll** if you hold a lucky clover.
3. **Laps need checkpoints** — crossing START only counts as a lap once you have
   visited every ⛳ checkpoint that lap (your card shows ⛳ 2/3). No cutting corners.
4. **Tiles** — you may land on a **gift** 🎁, a **hazard** ☣️, a **mixed** 🎭 tile
   (gift *and* hazard), a **shop** 🛒 (a support item), a **checkpoint** ⛳, or the
   **start** 🏁. Gifts and hazards are drawn from big, varied tables; gifts can hand
   you support items and hazards can steal them.
5. **Build** — spend gold to plant a fortress on any buildable cell near a road (not
   just roadside — long-range plants can sit further back). **Attack plants fire in a
   straight line** along the facing you choose; the line is previewed on the board.
   Each plant type then **recharges** for a few turns before you can plant it again.
6. **Snipe** — if you own a ready **Cactus Sniper**, target any opponent anywhere.
   Every sniper you already own makes the next one **25 gold dearer**.
7. **Support items** — at most **one per turn** (antidote, heal, swap, mine, rocket).
8. **Shovel** — buy it once (1000 gold) to dig up your **own** plants for a partial
   refund. It has 5 upgrades (500 → 1000 → 2000 → 4000 → 8000 gold), each adding +10%
   refund up to **50%** of a plant's cost (e.g. a 100-gold plant refunds 50 at max).
9. **Get hit** — enemy plants fire the moment you **cross** their line — you do not
   have to stop in it — dealing damage and effects (slow, root, poison, knockback…).
   Drop to 0 HP and you respawn at your last checkpoint — a setback, not elimination.
10. **Win** — first to the target number of laps takes the garden.

### Fortresses
| Plant | Cost | Recharge | Role |
|-------|------|----------|------|
| 🌱 Pea Turret | 20 | 1 | Straight line 3, solid damage |
| ❄️ Snow Sprout | 26 | 2 | Straight line 2, **slows** whoever crosses |
| 🎋 Cattail Catapult | 34 | 2 | Straight line 4, **knocks back** along their path |
| 🌵 Bramble Trap | 24 | 2 | Radius 1, **roots** (skips their move) |
| 🏹 Cactus Sniper | 46 **+25 each owned** | 4 | Global target, high damage, long cooldown |
| 🌻 Sunbud | 22 | 3 | No attack — generates 6 gold every turn |
| 🔥 Torchwood Booster | 30 | 3 | Buffs adjacent friendly attack plants |

### Support items
💊 Antidote (cleanse all debuffs) · 🍓 First-Aid Berry (+6 HP) · 🌀 Warp Whistle (swap
places) · 💣 Spore Mine (3-turn fuse, 3×3 blast, destroys fortresses) · 🚀 Seeker
Rocket (destroy one fortress). The in-game **📖 Almanac** documents everything.

## Custom maps

**In the app:** pick **🛠 Map maker** from the title screen to draw your own board — click cells
to lay one-way roads, drop a start and checkpoints, watch it validate live (tiles / plots /
checkpoints, or the exact error), then **save** it to your account, **▶️ Test play** it in local
hotseat, and optionally **🌍 share it publicly**. You can also **⬇ download** a map to a `.json`
file and **⬆ upload** one back. In an online lobby the host can pick any built-in, personal, or
community map, or **⬆ upload a map file** to use just for that room (no account save needed). Saved
and uploaded maps are validated server-side with the same builder the engine uses, so a shared map
is always playable.

**By hand:** maps are also plain JSON in **`public/maps/`** — edit them or add your own; no code
changes. List your files in `public/maps/index.json`, then each file looks like:

```jsonc
{
  "id": "small",
  "name": "Sprout Yard",
  "blurb": "shown on the setup card",
  "requireCheckpoints": true,      // a lap only counts once every checkpoint is visited
  "start": [1, 9],
  "checkpoints": [[1, 5], [17, 1], [17, 9]],
  "paths": [                       // roads are ONE-WAY, in waypoint order
    { "waypoints": [[1, 9], [1, 1], [5, 1]], "closed": false },
    { "waypoints": [[5, 1], [5, -1], [11, -1], [11, 1]], "closed": false },
    { "waypoints": [[5, 1], [5, 3], [11, 3], [11, 1]], "closed": false }
  ]
}
```

Rules of the format:
- Consecutive waypoints must **share a row or column**; the loader fills in every cell.
- The **order** of waypoints is the direction of travel. A cell must never be driven in
  two directions — build alternate lanes instead of reusing a road backwards.
- Two paths that **share a cell** join there: a cell with 2 outgoing roads is a **fork**,
  with 2 incoming roads a **merge**.
- Keep both lanes of a split the **same number of steps** so neither is a free shortcut
  (the example above: 2+6+2 = 10 each).
- `start` and every `checkpoint` must sit on a road. Buildable plots are generated
  automatically around the roads (`CONFIG.plotReach` in `game/data.js`).

## Run locally (Node in WSL)

```bash
npm start            # online server (static + WebSocket) at http://localhost:3000
npm run serve:static # static-only dev server (no WebSocket), same port
```

`npm start` runs `server/index.js` — one process serving the static client over HTTP **and**
the realtime game over WebSocket (`/ws`) on the same origin (see `ONLINE_PLAN.md`). Both
commands first sync `shared/` → `public/game/`. Use a server (or any static host) rather than
opening `public/index.html` from disk — map JSON is fetched over HTTP, which `file://` blocks.

### Play online

From the title screen pick **🌐 Online multiplayer**. One player **creates a room** (picks the
map & laps) and shares the 5-letter code — there's a **📋 Copy** button in the lobby and on the
in-game board; others **join** with it. The host can fill empty
seats with **AI** and tune the **full game settings** (everyone in the lobby can see them;
only the host edits). The host also chooses whether a **disconnected player is covered by AI**
(keeps the game moving) or the game **waits** for them. Then everyone readies up and the host starts. The server is authoritative:
it owns the dice/draws (seeded RNG), drives the token walk, and only accepts a move from the
player whose turn it is — so every tab stays perfectly in sync. If someone drops or refreshes,
they **rejoin the same seat** (their turn is played by the AI meanwhile, so the game never
stalls). The **“Ask to confirm my actions”** setting is per-player — each device decides for
itself. Anyone can also **👁 watch a game** read-only with its room code (the host can turn
spectators off in the lobby). **🛋️ Local hotseat** (pass one device around) still works exactly
as before.

**Accounts.** The app opens on a **login screen** — sign up or log in first, then choose Local
or Online. A dedicated **account page** (chip in the top-right of the menu) lets you edit your
**display name and avatar** (emoji or an uploaded photo), see your **match history**, and log
out. Your profile and history are saved server-side; config **presets** can be saved and loaded
by the host in the lobby. Auth and storage are self-contained (scrypt + signed tokens); the store runs on a **JSON file** by
default (no database to install) or on **Postgres** (set `GG_PG_URL` — e.g. a free Supabase/Neon
DB) so it can be deployed on a free host with no persistent disk. See [DEPLOY.md](DEPLOY.md). The server also **rate-limits** login/register (per IP) and gameplay intents (per
connection) and caps WebSocket frame size, to blunt brute-force and spam (tunable via the
`GG_RL_*` / `GG_WS_MAX` env vars).

## Build & deploy

```bash
npm run build      # verifies public/ is publishable
```

Netlify config (`netlify.toml`): build command `npm run build`, publish directory `public`.

## Project layout
The **rules code lives in `shared/`** — the single source of truth, shared verbatim by
the browser client and (later) an authoritative server. `npm run build` / `npm start`
copy `shared/*.js` into `public/game/` via `scripts/sync-shared.js`; those copies are
build artifacts (gitignored), so **edit `shared/`, never `public/game/`**.

- `shared/data.js` — fortress/item/gift/hazard tables and tuning (pure data).
- `shared/maps.js` — map JSON loader + graph builder.
- `shared/engine.js` — pure game logic (no DOM; also runnable under Node; deterministic from a seed).
- `shared/ai.js` — pure AI (`AI.decide` / `AI.apply`).
- `public/index.html` — entry; loads React + htm (CDN) and the game scripts from `/game/`.
- `public/game/*.js` — **generated** copies of `shared/*` (do not edit; `npm run sync` refreshes them).
- `public/maps/*.json` — the maps (edit these to make your own board).
- `public/app.js` — React UI (home menu, setup, pannable board, controls, online lobby, map maker).
- `public/net.js` — browser WebSocket client for online play (loaded before `app.js`).
- `public/styles.css` — all styling and plant animations.
- `server/` — online server: `index.js` (HTTP static + REST + WS), `rooms.js` (RoomManager +
  lobby + AI-takeover), `gameloop.js` (intent → engine), `protocol.js`, `maps-loader.js`,
  `db.js` (portable JSON store), `auth.js` (scrypt + signed tokens), `rest.js` (auth/me/matches/
  presets/maps), `maps-loader.js` (loads built-in maps + `validateMap` for user maps),
  `ratelimit.js` (auth/WS abuse guards), plus `test/` (headless).
- `server.js` — tiny static-only dev server (`npm run serve:static`).
- `scripts/build.js` — Netlify build (sync + verify). `scripts/sync-shared.js` — `/shared` → `public/game`.
