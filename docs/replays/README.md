# Match JSON export

After a Local or Online game ends, use **Download match JSON** in the result
modal. You can close the modal to inspect the final board, reopen **Match result**,
and download again. Download before leaving the game. There is no history export,
background upload, training job, or new database table.

Online recordings start on the server before the first AI action, independent of
which client is connected. The recording is included in the existing live-room
JSON snapshot, so a compatible mid-game restart can retain earlier turns. Ended
rooms follow the existing lifecycle: leaving the last player destroys the room;
ended rooms are not restored after a server restart. Local recordings live in
the current browser Game component and are lost on refresh/exit.

## Schema version 1

`format` is `garden-gauntlet-match`; `schemaVersion` is `1`.

| Field | Meaning |
| --- | --- |
| `startedAt`, `exportedAt` | ISO timestamps of recording start and download preparation |
| `complete`, `coverage` | Whether recording began at the initial roll and stayed continuous; partial recordings state the reason |
| `metadata` | Local/online runtime, AI level version, SHA-256 source identities, rule catalog; online also includes seed, seat→player order, Hard enable flag |
| `initialState` | Map geometry/plots/roads/checkpoints, config, tile assignment, players, resources/inventory/effects, plants, mines, engine RNG and other initial game state |
| `events` | Ordered official transitions: action + arguments, actor, controller, turn/phase, timestamp, state patches, emitted log entries and structured combat events |
| `log` | All captured messages from the beginning, beyond the UI's 200-line limit |
| `finalState`, `outcome` | Final board/resources, winning player/team and turn count |
| `redactions` | Fields deliberately excluded from the data |

Controller is `human`, `ai`, `takeover` (server Medium covering a disconnected
human), or `automatic` (movement and automatic commit). Fallback events contain
`reason` and, when applicable, `attemptedAction`; `action` describes what actually
happened. Rejected human requests and AI planner simulations are not transitions.

Events use RFC 6902 `add`, `replace`, and `remove` patches. The on-screen root
`log` is handled separately by `logs` and `logLength`, avoiding patches that shift
200 entries each turn. Use the decoder rather than applying the patches alone:

```js
const fs = require('node:fs');
const assert = require('node:assert/strict');
const Replay = require('../../shared/replay'); // adjust for your script's location
const match = JSON.parse(fs.readFileSync('match.json', 'utf8'));
if (match.schemaVersion !== Replay.VERSION) throw new Error('Unsupported schema');
let state = match.initialState;
for (const event of match.events) {
  const before = state;
  state = Replay.applyEvent(state, event);
  // One training sample: before, event.action, state, match.outcome.
  // Automatic steps are state transitions, not decisions by a player.
}
assert.deepEqual(state, match.finalState);
```

The file includes state changes, so reconstruction does not execute downloaded
code, rerun an AI, or depend on reproducing unseeded policy randomness. Source
hashes and the plant/item/effect/event catalog identify the rules used. Immutable
derived graph caches (`distToStart`, `rev`) are omitted; authentication/session
fields and inline avatar photos are excluded. Player display names remain.

A game already underway when this feature is installed cannot recover its old
turns. Such exports set `complete: false`; an unexplained state change also marks
the recording partial and adds a `synchronization` event with a log snapshot.
Filter partial recordings when building a dataset of complete games. This feature
does not synthesize missing turns or retrieve old match-history entries.

## Verification

```bash
npm run build
node server/test/replay.js
node scripts/release/replay-download.js
```

The browser check requires Playwright Chromium (`GG_PLAYWRIGHT` and `GG_CHROMIUM`
can point to an existing installation). It runs only a temporary local server and
database, finishes Local and Online matches, clicks the download button, parses
the actual files, and checks exact state reconstruction. No mobile-device or
human playtest is required.
