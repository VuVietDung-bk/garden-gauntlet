# Garden Gauntlet

A turn-based strategy board game for **2–4 players**, with local hotseat, online
multiplayer, and **Baby / Easy / Medium / Hard AI**. Race through a branching garden,
build an economy, and defend strategic routes with plant formations.

The browser uses React + htm without a bundler. A Node server serves the client,
account API, and authoritative WebSocket games. The server serves pinned React and htm assets;
fonts, board artwork, and original SVG plant/item/bot illustrations are included in `public/`.

## Run locally

Use **Node.js 22** (see `.node-version`) and npm.

```bash
npm ci
npm run build
npm start
```

Open **http://localhost:3000**. Choose **Local hotseat** to share a device or play
against bots without signing in. Sign in for **Online multiplayer**, **Campaign**
and saving maps. Use **Use a room code** to join an Online room or watch a live
match. Special bots unlocked through Campaign are available when you sign in.

**Campaign** offers five Race stages against Baby, Easy, Medium, Hard and Eris. Select
up to four challenges to earn **1–5 stars** on a win. Play solo for blue stars,
or invite **2–3 human players** to face one boss for gold stars; one teammate
finishing wins for the whole group. Records keep the best result, with blue
replacing gold. Earning a star opens the next standard stage. Earn at least one
star in all four standard stages to host Eris on **Eris's map, two laps**.
Defeat Eris alone with all four challenges for **five blue stars** to unlock her
in Local and Online Race / 2v2. Co-op gold stars do not unlock the bot.
Refresh resumes your run. In co-op, a disconnected player is petrified and skips
turns while their plants keep working; the run ends if everyone disconnects.
After the result is saved, restart, change challenges or download the match JSON.
Edit each stage in [shared/campaign.json](shared/campaign.json); see the
[configuration guide](shared/campaign.md) for side overrides, authored maps and validation.

`npm start` generates SVG art and syncs `shared/` into `public/game/` before starting the server.
`PORT` overrides the default port. Environment files are **not loaded
automatically**. To load a `.env` file with Node.js 20.6+:

```bash
npm run build
node --env-file=.env server/index.js
```

`npm run serve:static` serves static files on the same default port. It does not
provide the account API or online games; use `npm start` for normal play. Opening
`public/index.html` directly also cannot provide the HTTP API and map requests.

## How to play

Choose a map, game mode, and players. Each seat can be Human, Baby, Easy, Medium, or
Hard, or an unlocked special bot. Built-in maps are **Acorn Patch (Tiny)**, **Clover Court (Mini)**,
**Sprout Yard (Small)**, **Twin Groves (Medium)**, and **Three Orchards (Large)**.

| Mode | Players | Win condition |
| --- | --- | --- |
| Race | 2–4 | First player to reach the lap goal |
| 2v2 | Exactly 4 | First finisher wins for their team; seats 1+4 face seats 2+3 |
| Survival | 2–4 | Last player alive; losing all HP eliminates you |

1. **Roll and move.** Follow the arrows on one-way roads and choose a route at
   forks. A lucky clover lets you reroll. Built-in split lanes have equal lengths,
   so route choices depend on tiles and enemy defenses.
2. **Visit checkpoints.** On maps requiring checkpoints, a lap counts only after
   visiting every checkpoint before crossing Start. Race and 2v2 default to two laps.
3. **Resolve tiles.** Gifts, hazards, mixed tiles, item tiles, and global events
   can change your resources, HP, items, and effects.
4. **Build during the action phase.** Spend **sun** on empty plots. Directional
   plants preview their firing line; other plants provide economy, protection,
   area effects, or special abilities. Planting recharge and firing cooldown are
   separate limits. You can build multiple plants when funds, plots, and recharge allow.
5. **Use items and abilities.** Fire ready Banana Launchers, manage your items,
   or unlock the Item Shop for **500 sun**. Shop stock replenishes over your own
   turns; item tiles can award items without unlocking the shop.
6. **Survive enemy coverage.** Many plants trigger as you cross their area;
   some activate only when you stop. In Race and 2v2, reaching zero HP returns you
   to your last checkpoint, restores HP, and raises maximum HP by 25 by default.
   Survival eliminates you instead.
7. **Rebuild with the shovel.** Unlock it for **25 sun** to remove your own plants.
   Five upgrades cost **10 / 20 / 40 / 80 / 160 sun**, raising refunds from zero
   to 50% in 10% increments.

Default starting resources are **300 HP, 50 sun, one clover, one Antidote, and one
First-Aid Berry**, plus **5 passive sun per own turn**. Advanced settings can
change starting resources, income, lap goals, and other game parameters.

At the end of a Local or Online match, choose **Download match JSON** on the
result screen before leaving. The file contains the map and configuration,
initial/final states, actions by players and bots, state changes, and full logs
for later analysis or AI training. This downloads the match you just played;
past matches in account history do not have a download button.
Campaign files also include the stage/rule snapshots, challenge parameters,
boss profile, winning side and committed reward receipt. Shared files use
in-game player IDs and exclude account/session fields and prior account records.

The versioned format and reconstruction helpers live in
[shared/replay.js](shared/replay.js).

### Plants

Some useful building blocks, at their default prices:

| Plant | Sun | Role |
| --- | ---: | --- |
| Sunflower | 50 | Produces 10 sun each upkeep |
| Twin Sunflower | 125 | Produces 20 sun each upkeep |
| Peashooter | 100 | 20 damage along a three-cell firing line |
| Repeater | 250 | 40 damage along a four-cell firing line |
| Torchwood | 175 | Doubles adjacent friendly attack plants' damage and adds one range |
| Wall-nut | 50 | Sacrifices itself to save one nearby owned plant from destruction |
| Tall-nut | 125 | Two shield hits; one hit protects all nearby owned plants from a mine blast |
| Bamboo Shoot | 275 | Damage and two-tile knockback along a four-cell firing line |
| Chard Guard | 300 | Five-tile knockback, with three uses |
| Chomper | 350 | Eats an opponent landing in either of the two cells directly ahead; digests for 12 own turns; unavailable in Survival |
| Banana Launcher | 400 + 400 per owned | Manually targets an opponent anywhere for 120 damage |
| Puff-shroom | 5 | Temporarily claims a plot; withers after ten of your rounds |

The in-game **Almanac** covers all plants, recharge times, effects, and targeting
rules. Current definitions live in [shared/data.js](shared/data.js).

### Support items

| Item | Sun | Effect and timing |
| --- | ---: | --- |
| Antidote | 50 | Removes **one chosen** negative effect |
| First-Aid Berry | 75 | Restores 60 HP |
| Blind Box | 100 | Opens into a random support item; sold only in the shop |
| Aegis Charm | 125 | Before rolling: blocks effects through the next move; stack a second to block damage too |
| Calculated Gamble | 200 | Before rolling: choose 1–6 instead of rolling |
| Seeker Rocket | 200 | Targets an enemy plant; defensive plants can intercept it |
| Spore Mine | 300 | Explodes after two of your turns, damaging players and destroying plants in a 3×3 area |
| Warp Whistle | 500 | After rolling: swaps positions with an opponent; requires a map with checkpoints |

By default, items costing **less than 125 sun** can be used repeatedly in a turn.
More expensive items share **one use per turn**, with an exception allowing a
second Aegis to stack on the first. Individual items also have phase and target
restrictions. The UI shows which items are currently usable.

## Online multiplayer

Create a room, choose its map and mode, and share the five-letter room code. The
host can set AI levels, edit game settings, arrange seats for teams, and load
configuration presets. Players ready up before the host starts.

The server owns dice, events, movement, and legal actions. Reconnect or refresh to
resume the same seat. If the host enables AI takeover, a disconnected human is
temporarily played by **Medium**; otherwise the game waits for them. Reclaiming
the seat returns control to the player.

**Watch a game** joins as a read-only spectator when the host permits it. Action
confirmation is a per-device preference. **Account** lets you change your display
name and avatar, view match history, and log out.

## AI difficulties

- **Baby** preserves the original Easy policy, including its random builds and item decisions.
- **Easy** keeps planting income like Medium, then spends on random affordable plants
  facing the road. It uses basic Berry healing and occasional random legal items;
  it does not plan formations, routes, combos, or shop purchases.
- **Medium** retains the previous Hard policy.
- **Hard** evaluates routes and action sequences, builds economy toward a
  400-sun income target, and places defended formations around map objectives.
  It separates lasting strategic threats from immediate opportunities and plans
  item use, plant removal, and finishing moves using public game state.

**Eris** is a separate unlockable profile with the supplied portrait. She plants
only Sunflower, Twin Sunflower, Wall-nut, Tall-nut and Chomper, and uses the item
shop. Her planner reserves two-road-cell Chomper sites, prepares protection and
grows an economy before investing in traps and items. It shares Hard's movement
and item evaluation while choosing its own plant formations. Eris supports Race and
2v2; Survival requires another bot. Her Campaign challenge bonuses apply only
to that run. In an Online room, the host must own the unlock; invited players
do not need it. `GG_ERIS_ENABLED=false` disables the profile independently of
`GG_HARD_ENABLED`.
The [Eris strategy guide](shared/ai-eris.md) explains placement, shop planning,
verification and the limits of the measured results.

Easy was evaluated on **2,000 fresh-seed games** across Race 1v1/FFA, 2v2, and
Survival 1v1/FFA. Within the agreed Race/team duration window (all games for
Survival), Easy beat Baby **83.5–92.8%**, while Medium beat Easy **97.2–100%**.
Race FFA Easy–Baby had 71/200 turn-limit outcomes, retained in the full results;
its in-window rate is 88/104, compared with 108/200 wins across all games.
[Results, confidence intervals, plant counts, and limits](docs/qa/history/easy/results.md).

The current Hard revision spaces Snow Pea, Goo Peashooter, and Witch Hazel
firing regions at least six road steps apart, uses a four-step gap for Bramble,
and requires Tall-nut cover for
Repeater/Torchwood formations. Ordinary Peashooters are reserved for Mine
blocking plans. See the [Hard strategy notes](docs/ai/hard/README.md). In Race and 2v2, Snow Pea and Bramble now
wait until an opponent completes the first lap in games with two or more laps;
one-lap games use 60% of the checkpoint route. Bamboo and Witch remain available
earlier. Survival has no lap timing restriction. See the
[historical measurements and limitations](docs/qa/history/hard/results.md).
The pre-Campaign Hard policy was measured on 1,000 games using 100 fresh map/seed groups:
Race and Survival each used one Hard against three Medium bots, and 2v2 used
two Hard against two Medium bots.

These historical measurements use a duration window of 0.5–2× a recorded human
game, normalized for player count and route length. Short/long games and caps
remain in full-sample results. They do not establish performance against humans
or on custom maps. [Evaluation method and retained evidence](docs/qa/README.md).

## Custom maps

Open **Map Maker** to draw roads, place Start and checkpoints, validate the map,
save it, and test it in Local. Maps can be shared publicly or downloaded and
uploaded as JSON. Online hosts can select built-in, personal, or community maps,
or upload a map for that room. User maps are validated server-side.

Built-in map JSON lives in `public/maps/`; add its ID to
[public/maps/index.json](public/maps/index.json) to include a new map. For example:

```json
{
  "id": "example",
  "name": "Split Garden",
  "blurb": "Two routes through a small garden",
  "requireCheckpoints": true,
  "start": [0, 6],
  "checkpoints": [[0, 3], [11, 3]],
  "paths": [
    { "waypoints": [[0, 6], [0, 0], [3, 0]], "closed": false },
    { "waypoints": [[3, 0], [3, -2], [8, -2], [8, 0]], "closed": false },
    { "waypoints": [[3, 0], [3, 2], [8, 2], [8, 0]], "closed": false },
    { "waypoints": [[8, 0], [11, 0], [11, 6], [0, 6]], "closed": false }
  ]
}
```

Consecutive waypoints must share a row or column. Their order defines travel
direction; shared cells connect paths into forks and merges. Start and checkpoints
must lie on roads, and every road tile must have an outgoing edge. Keep alternative
lanes equally long when designing a race without shortcuts. Buildable plots are
generated around roads using `CONFIG.plotReach`.

## Build and deploy

`npm run build` generates art, copies shared code and checks required assets, map JSON and Campaign data. It
does not bundle the frontend or deploy the application.

The full app needs **one persistent Node process**, with HTTP, REST, and `/ws`
served on the same origin. A static-only Netlify deployment cannot provide the
account and multiplayer APIs. Use `npm ci` to install dependencies and `npm start`
to launch the service. On Render, use build `npm ci && npm run build`, start
`npm start`, and health path `/health`; [render.yaml](render.yaml) is an optional
Blueprint. See [DEPLOY.md](DEPLOY.md) for deployment and restart instructions.

## Project layout

Edit rules in **`shared/`**, the source used by both browser and server.
`public/game/` is generated and gitignored; refresh it with `npm run sync`.

| Path | Purpose |
| --- | --- |
| `shared/data.js` | Plant, item, effect, event, and configuration definitions |
| `shared/maps.js` | Map validation and graph construction |
| `shared/engine.js` | Game rules and seeded state transitions |
| `shared/ai.js` | AI dispatch, Baby, Easy, and Medium policies |
| `shared/ai-hard.js` | Hard strategy and action search |
| `shared/bot-profiles.js`, `shared/ai-eris.js` | Versioned profile registry and Eris strategy |
| `shared/appearance.js` | Stable bot portrait IDs and asset paths |
| `shared/replay.js` | Versioned match recording, JSON export, and state reconstruction |
| `shared/campaign.json`, `shared/campaign.js` | Editable stage catalogue, validation, resolution and immutable attempt plans |
| `server/campaign-loader.js` | Server catalogue loading and runtime capability gate |
| `server/profile-rooms.js` | Server checks for special-bot ownership and availability |
| `server/campaign-rooms.js` | Authoritative solo stages, account-bound resume, results and restart |
| `public/app.js` | React screens, board, controls, lobby, and Map Maker |
| `public/net.js` | Browser WebSocket client |
| `public/styles.css`, `public/fonts/`, `public/board-marks.png` | Visual design and assets |
| `public/maps/` | Built-in maps and map index |
| `public/art/` | Generated SVG art/manifest and the authored Eris portrait |
| `art/garden.js`, `scripts/build-art.js` | Editable original vector illustrations and export |
| `server/index.js` | HTTP, REST, and WebSocket entry point |
| `server/rooms.js`, `server/gameloop.js` | Room lifecycle, AI takeover, and intent handling |
| `server/test/` | Headless server checks |
| `scripts/release/` | Integration, restart, browser acceptance, and release evidence |
| `scripts/ai-hard/` | AI experiments, simulations, and diagnostics |
| `scripts/ui-fixtures/` | Reproducible UI scenes and browser checks |
| `scripts/build.js`, `scripts/sync-shared.js` | Build verification and shared-code sync |

`npm test` runs fast deterministic checks. Full browser/server validation and
reproduction instructions are in [QA documentation](docs/qa/README.md).

[Development checklist](ROADMAP.md)
