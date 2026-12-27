# Campaign configuration

Edit **`shared/campaign.json`** for stage settings, map selection, side overrides
and challenge parameters. The server and browser use **`shared/campaign.js`** to
validate and resolve the same data. `public/game/campaign.*` are generated copies;
edit the files in `shared/`.

Home → **Campaign** supports solo and groups of two or three human accounts,
with any subset of the four challenges on each stage. The server resolves and
pins the catalogue before play; [campaign-rules.js](campaign-rules.js) applies
initial modifiers once and the engine enforces continuing policies.
The [runtime guide](../server/campaign-runtime.md) covers invitations, Ready,
alliances, petrification, reconnect and results. Records and read APIs are
documented in the [storage guide](../server/campaign-storage.md).

## Editing a stage

Each entry in `stages` has its own complete `settings`; there is no implicit
inheritance between stages. The current authored maps/laps are:

| Stage | Map | Laps |
| --- | --- | ---: |
| `campaign-baby` | `tiny` · Acorn Patch | 5 |
| `campaign-easy` | `mini` · Clover Court | 4 |
| `campaign-medium` | `small` · Sprout Yard | 3 |
| `campaign-hard` | `medium` · Twin Groves | 2 |
| `campaign-eris` | `eris-map` · Eris's map | 2 |

Eris uses the supplied `public/maps/eris-map.json`; its source UUID is retained
in the authoring file, while the catalogue uses the stable file key `eris-map`.
The map need not enter `public/maps/index.json` to be usable by Campaign. The
loader includes referenced published map files in the browser envelope and
pins their full source/compiled graph in each attempt.

The first four stages require no bot unlock. Hosting Eris requires a record of
at least one star on each of those four stages; invited friends follow their
host's access. Only **solo, all four challenges, five blue stars** unlocks
profile `eris`. Five gold or mixed blue/gold does not. A normal Online host must
own the bot when selecting it and when starting, including after host transfer.

For example, change `stages[0].settings.startGold` to change both sides' base
starting sun in Baby. Override only its boss with:

```json
"sideOverrides": {
  "humans": {},
  "boss": {
    "startGold": 80,
    "startItems": { "antidote": 0, "heal": 3 }
  }
}
```

This is a field fragment, not a complete catalogue. Side overrides accept
`maxHp`, `startGold`, `passiveIncome`, `startRerolls`, and `startItems`. Item counts
merge by item ID; zero removes that item. The resolver applies:

1. The selected stage's `settings`.
2. Its human/boss side overrides.
3. Selected challenges in catalogue order, regardless of the order sent by a client.
4. Human initial HP ratios after resolving the boss's initial max HP.

With the boss override above, Baby's ×3 challenge starts the boss at **240 sun**
before its first upkeep. Other stages retain their own values.

`targetLaps` is the stage's lap goal. `randomOrder` stays false and `gameMode`
stays `race` under Campaign contract v2. Co-op composition, Mine and disconnect
rules are in the top-level `rules`. They are validated against contract v2;
changing those behaviours needs a new contract/runtime implementation, not just
an unchecked flag.

After an authored gameplay/map/challenge change has been published, increment
the stage/challenge version that changed and `catalogVersion`. Keep `stage.id`
stable for progress. `schemaVersion` is the JSON format version; `contractVersion`
is the gameplay agreement. Existing attempts retain their pinned configuration.
Rebuild and restart to publish edits:

```bash
npm run build
npm start
```

Both build and server startup validate the catalogue. An error gives a field path
such as `stages[2].challenges[3].modifiers[0].checkpointIndex`; a bad catalogue
fails the build/start rather than silently replacing settings.

## Authored maps

Built-in `mapId` values resolve from the versioned `public/maps` sources. To add
a map without relying on a mutable/deletable database record, add an optional
`maps` object to the **root of the same JSON** and reference a new map ID:

```json
"maps": {
  "campaign-orchard": {
    "id": "campaign-orchard",
    "name": "Campaign Orchard",
    "start": [0, 0],
    "checkpoints": [[4, 0], [4, 4]],
    "requireCheckpoints": true,
    "paths": [
      { "waypoints": [[0, 0], [4, 0], [4, 4], [0, 4]], "closed": true }
    ]
  }
}
```

Set the stage's `mapId` to `campaign-orchard`. A Map Maker export uses the same
map format. Inline definitions cannot shadow a published built-in ID. Maps pass
`GGMaps.validateMap` and extra reachability checks: all roads/checkpoints must be
reachable from Start and must be able to return to Start. Checkpoint IDs/order
come from the compiled map; a checkpoint-spawn modifier must point to an existing
checkpoint (indices in JSON start at **1**).

Current map limits are the shared map validator's 100KB / 200 paths / 4,000
waypoints, plus coordinates within ±512, an expanded route budget of 20,000 and
65,536 bounding plot cells. These bound compilation before allocating the graph.
The compiled graph and raw source are copied and frozen, and are carried in
attempt plans; changing or deleting an authoring/library map does not rewrite a
saved plan.

## Challenges and scope

Each stage defines four independent challenges. IDs must be unique across the
catalogue. `target: "humans"` applies to **every human in solo/co-op**;
`target: "boss"` applies only to the boss. The resolver does not infer scope by
parsing the title. All 20 authored challenges use these explicit scopes.

| Modifier type | Resolution |
| --- | --- |
| `startingGold` | Multiply or add to the target's base/override starting sun before first upkeep |
| `diceStepsOffset` | Persistent dice/Gamble step offset, minimum 0; does not rewrite dice/RNG |
| `incomeMultiplier` | Passive + plant income multiplier, one floor on the total per upkeep |
| `forbidShopUnlock` | Target cannot unlock the shop; gift items still follow normal item rules |
| `forbidPlants` | Target cannot plant the listed plant IDs |
| `initialEffect` | One starting effect; duration measured in the target's own turns |
| `initialItemCount` | Set the listed item's initial total, preserving other starting items |
| `plantRechargeOverride` | Target-specific replant recharge; not firing cooldown or global plant data |
| `plantCostOverride` | Target-specific base planting price, before owned-count scaling and Discount; actual paid price is stored for refunds |
| `forbidItemUse` | Target cannot use the listed items; does not rewrite loot tables or the other side |
| `startingCheckpoint` | Spawn, respawn checkpoint and visited checkpoints through the selected checkpoint; no lap/landing reward |
| `initialMaxHpRatio` | Initial human max/current HP from boss max HP, floored with minimum 1 |

All 16 subsets are checked for each stage at load. Conflicting assignments to the
same recharge/item/spawn/effect are rejected. Unknown keys, roles, types, item or
plant IDs, out-of-range values, duplicate IDs/orders and prerequisite cycles are
errors. Mode availability and **actual runtime modifier handlers** are a separate
gate; a declaration alone cannot authorize a star-bearing match.

## Server and browser APIs

```js
const { loadCampaign } = require('../server/campaign-loader'); // adjust path
const service = await loadCampaign();
const stage = service.catalog.getStage('campaign-baby');
const config = service.catalog.resolve(stage.id, [stage.challenges[0].id]);
// config.actors.humans.startGold === 50
// config.actors.boss.startGold === 150
```

`GET /campaign/catalog` returns the validated catalogue, pinned map sources,
rules identity, hashes and current runtime capabilities. It contains no account
progress, identities or credentials. Other methods are rejected with 405. The
browser calls `GGCampaign.load()` to compile/verify that envelope using the same
module. A stale browser gameplay manifest produces a version mismatch and needs
a refresh. Configuration is loaded once at server boot, not hot-reloaded into
active matches.

The normal Local/Online game rules and mutable `GGData.MAPS` registry are not
modified by the catalogue. Campaign maps remain in their own immutable catalogue.

## Immutable attempt plans

`catalog.snapshot(spec)` produces an immutable **prepared configuration plan**:

```js
const plan = await service.catalog.snapshot({
  attemptId: 'ab39b035-3f93-4ef5-848e-4c85d4bdf5dd',
  createdAt: Date.now(),
  stageId: 'campaign-baby',
  challengeIds: [],
  runType: 'solo',
  participants: [{ userId: '020f5308-81fc-44a3-a756-0e40c634028a' }],
  seed: 7319
});
const restoredContext = await service.restoreAttempt(JSON.parse(JSON.stringify(plan)));
```

The plan stores original catalogue/map sources, the compiled map, resolved
settings/roles, selected definitions, seed, stage/profile versions and participant
account→engine player mapping. Boss is always player 1, after the first human;
two/three-person co-op maps humans to `[0,2]` / `[0,2,3]`. Duplicate accounts and
invalid solo/co-op sizes are rejected.

SHA-256 fingerprints cover canonical catalogue data, raw + compiled map, gameplay
sources (including the Campaign resolver), boss policy, resolved configuration
and the complete plan including seed/UUID/roster. They detect version/content
changes and corruption; they are **not authentication or proof of a victory**.
Only the authoritative server may award progress via the internal CP03/CP04
persistence interface and CP05 room result hook.

`restoreAttempt` validates the saved sources and re-derives/verifies the plan
against the current rules identity. It does not reload today's JSON, reroll,
initialize an engine state, or grant starting resources again. Live game state
and the actual attempt lifecycle are stored separately by CP05 room/persistence
work. Incompatible gameplay/policy or inconsistent/corrupted plans are rejected.

`service.prepareAttempt(spec)` requires actual executable handlers for every
selected modifier and support for the requested solo/co-op mode. Missing
handlers throw `unsupported_runtime`; the browser receives boolean capabilities
for its controls, not an authority to enable a challenge. Room creation also
checks accounts, prerequisites, boss availability and fixed configuration.
Preview and an unstarted co-op lobby create no star-bearing attempt.

## Checks

```bash
node server/test/campaign.js
node server/test/campaign-build.js
node scripts/campaign/browser-check.js
```

The browser check needs Playwright and Chromium. `GG_PLAYWRIGHT` and
`GG_CHROMIUM` may point to existing installations. It uses real local HTTP and
Chromium with memory databases and temporary authored JSON; no production data
is read or modified. The build check copies a small disposable project and runs
the actual build on valid/invalid JSON without overwriting the user's source.
