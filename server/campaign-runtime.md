# Campaign runtime — CP05–CP11

Home → Campaign runs server-authoritative Race stages against the four existing
standard boss profiles and the Eris specialist. Baby uses Tiny/5 laps, Easy Mini/4,
Medium Small/3, Hard Medium/2 and Eris the supplied `eris-map`/2.
Select 0–4 challenges for 1–5 stars on a win. Solo earns blue; a group of 2–3
human accounts earns gold when any human finishes. The first four bosses remain
available as ordinary AI; these stages have no invented unlock rewards.

Eris (`profileId: eris`, `profileVersion: 1`) has an independent action planner
and an engine-enforced five-plant whitelist. Its challenge 4 sets the boss's
Chomper base price to 300 and replant recharge to 3, while range 2 and digestion
12 remain unchanged. Human bans do not restrict the boss. All 16 Eris challenge
subsets are initialized for solo/2/3 humans; the fifth stage raises the catalogue
to 80 subsets / 240 initialization cases.

The shared registry supplies identity, portrait, mode support and unlock source;
it does not add a fifth difficulty. Old missing-profile records resolve to the
appropriate builtin level. Explicit Eris records require a supported version.
Rules identity includes the registry and Eris policy. Missing policy/capability,
disabled Eris or incompatible Campaign restore interrupts for zero stars,
without substituting Medium/Hard. Eris supports Race/2v2 and is rejected by both
setup and engine in Survival. `GG_ERIS_ENABLED=false` is independent of the Hard
switch. Ordinary games skip a disabled Eris turn without changing its identity;
Campaign interrupts instead. Operational metrics separate `race:eris` from Hard.

Only a committed solo four-challenge Eris win unlocks the profile, in the same
transaction as progress/receipt. Co-op five gold and mixed five never grant it.
Normal Online selection and Start re-read the host's entitlement from storage,
including a new host; guests need no unlock. Local setup reads the signed-in
account's entitlements. WebP is served once as `/art/eris.webp`, not embedded in
every WS state. Campaign additions fit the existing text stage/bot keys and
JSONB plans; CP09 needs no new database migration.

The authored data lives in [shared/campaign.json](../shared/campaign.json).
[Configuration guide](../shared/campaign.md) explains fields, scopes and versions.
The client previews the same resolver as the server, but cannot send settings,
seeds, profile overrides, account rosters, outcomes or star counts.

## Messages and lifecycle

Use the authenticated WebSocket `/ws`. An invite is `/?campaign=ROOMCODE`; login
preserves that destination. The existing room code also works. No friend-list,
chat service, guest awards or AI takeover is involved.

| Message | Behaviour |
| --- | --- |
| `create_campaign {stageId, challengeIds, runType:"solo"}` | Checks prerequisites/support, creates server UUID/seed and persists the pinned attempt before acknowledging play |
| `create_campaign {stageId, challengeIds, runType:"coop"}` | Creates a lobby with one fixed boss; no DB attempt or stars yet |
| `join_room {code,resumeToken?}` | Authenticated account joins a lobby or resumes its original active seat; a token alone cannot claim another account |
| `campaign_config {stageId,challengeIds}` | Host only, lobby only; validates the host's prerequisites and resets Ready |
| `campaign_reorder {fromSlot,toSlot}` | Host swaps human positions only; boss stays seat 1 in engine indexing; resets Ready |
| `campaign_ready {ready,revision}` | Ready is bound to the current lobby revision, rules and group |
| `campaign_start {revision}` | Host only; requires 2–3 distinct, connected, Ready human accounts; pins their roster and run type |
| `resume_campaign` | Reclaims this account's existing Campaign after an uncertain connection |
| `campaign_restart` | Requires a committed result; solo creates a fresh attempt, co-op host creates a new lobby with everyone unready |
| `campaign_retry_result` | Retries the same terminal result, never a new outcome or award |
| `intent {a,...}` | Existing authoritative engine actions and paced movement |
| `leave` | Solo abandons; active co-op petrifies the departing human while others continue |
| `export_match` | Downloads the current finished/terminal game, including interruption; does not retrieve historical games |

Normal `start`, `lobby_config`, `lobby_set`, `reorder` and `kick` cannot alter a
Campaign. The four `campaign_*` lobby messages are separate, strictly validated
operations. Changing rules/order or adding/removing a member invalidates Ready;
unknown fields and stale revisions fail. A disconnected lobby member must
reconnect and Ready again. The UI shows the missing start conditions.

The host must have at least one star in every prerequisite stage. An invited
newcomer may follow that host. If this newcomer inherits the lobby, they must
qualify to start its stage or choose an unlocked stage. Mid-game host migration
does not change the pinned roster, co-op status, ownership or awards. Reconnecting
a teammate does not take host control; replacing the same host account's socket
does preserve it.

## Challenge application and enforcement

[campaign-rules.js](../shared/campaign-rules.js) registers all 11 modifier types
used by the 16 authored challenges. `settings → sideOverrides → challenges` is
resolved in catalogue order, independent of client ID order. Validation covers
parameters, target, version, duplicate/unknown IDs, four-selection limit and
conflicts. Runtime gating requires functions for every selected modifier. The
public capability envelope deliberately uses booleans; metadata alone cannot
make a challenge playable.

Initial sun, HP/max HP, inventory, Lucky and checkpoint spawn apply **once**,
before the first human upkeep. Actor policies carry ongoing movement offset,
income multiplier, planting recharge and bans. Engine action gates enforce bans
for direct intents as well as the UI and AI. They apply to every human when the
target is `humans`, and only to the boss for `boss`; normal matches retain their
existing config fallback and plant definitions.

- Baby: boss starts at 150; human dice/Gamble loses one step, so 1 means 0,
  including while Slow; passive and plant income total is floored once at ×0.9;
  shop unlocking is forbidden, not the use of otherwise obtained items.
- Easy: boss starts at 110, dice/Gamble can move 7, initial Lucky lasts 100 own
  turns; only humans are forbidden to plant Twin Sunflower.
- Medium: boss starts with total 10 Antidotes, retaining its Berry; its Sunflower
  planting recharge is 2. Humans cannot **use** Rocket/Mine, but may hold/buy them.
  Boss CP2 spawn records CP1/CP2, lap 0, the actual respawn point and no landing
  reward. Its current Small map's CP2 is `t41`.
- Hard: boss starts at 75; its Twin recharge is 4. Humans initially have 150/150
  HP against the 300 HP boss and cannot plant Tall-nut. Later knockouts still
  grant the ordinary +25 max HP; the initial ratio is not reapplied.

`GGEngine.incomeOf`/`adjustedIncome` supply UI next-income and AI accounting.
Upkeep ticks disable first, then adds passive + enabled plant production and
floors the complete sum once. Disabled-for-one-more-turn plants appear in next
income correctly. Global definitions are not mutated. Hard's hypothetical engine
branches copy Campaign upkeep counters; thinking cannot advance live clocks or
prevent a later real turn from entering Roll.

## Sides, targeting and petrification

Human engine IDs are `[0,2]` or `[0,2,3]`, with boss `1`. `campaignSide` is
explicit: `humans` and `boss`. This is not the normal 2v2 seat formula.
`GGEngine.areAllies`/`areTeammates` are shared by engine, Medium/Easy policies,
Hard and browser target controls. The existing bosses receive no hidden party
size buffs and retain their original action budgets.

Plants do not attack allied bodies. Rocket/Banana/Warp target eligible rivals;
Torchwood and Nuts support allied plants. **Spore Mine destroys plants of every
owner**, including its owner's and allies', with area Tall-nut interception
before per-plant Wall-nut interception. Mine damage to bodies respects Campaign
sides. Neutral board-event scopes remain `all/others/leader/lowest/random1`, not
team-filtered; a random draw hitting stone is not rerolled onto another player.

During active co-op, disconnect or explicit Leave petrifies that human's body.
It stays at the reached tile, immune to body damage/effects and excluded from
AI movement forecasts and target choices. Owned plants remain active, can buff
allies and can be jammed/destroyed. Banana still needs its owner's action; stone
is not an automatic sniper controller. Reconnection unstones without refilling
HP, resources, inventory, Lucky or position, and cannot insert an action into an
already-running turn.

Skipping a stone seat still runs exactly one owned upkeep and end-turn expiry:
passive/plant income, replant recharge, cooldown, disable, Puff lifespan, shop
restock, mine fuse and effect duration. Poison/regen do not damage/heal the stone
body. Upkeep turn IDs prevent double ticks. A current-player disconnect discards
unconsumed pending steps/fork input, preserving positions/checkpoints/actions
already reached; a pump epoch cancels the previous movement timer. Skips are
bounded, so a group cannot spin forever over stone seats.

Zero humans online abandons immediately, even with spectators. Solo instead
pauses the whole run for the pinned 120-second reconnect grace; explicit Leave
abandons immediately. A server restart waits up to 600 seconds for **one** human
to return, leaving the others stone. Once resumed, zero online abandons again.
No mode downgrade or human takeover occurs.

## Persistence, restore and replay

The immutable plan carries raw catalogue/maps, compiled map, resolved settings,
challenge definitions, roster/profile versions and source identities. Active
room snapshots preserve game state, RNG, clocks, pending movement and AI memory.
Restore compares the DB plan, pinned rules/config/map and account-player mapping;
policy comparison is canonical, so PostgreSQL JSONB key ordering is irrelevant.
It never reinitializes actors or performs an extra starting upkeep. Unstarted
lobbies with incompatible runtime rules cannot start from old definitions.

Hard disabled, a missing policy/handler, corrupted snapshot, rejected boss action
or policy/action-cap fallback interrupts with zero stars. Ordinary Online's
fallback is retained for ordinary rooms. A changed catalogue does not rewrite
an active attempt; incompatible rules do not silently substitute another bot.

The finish hook preserves the terminal snapshot, queues the result and commits
through the existing [storage boundary](campaign-storage.md). Failure remains
pending/retry. Only a committed receipt says “Result saved”; restart waits for
it. Terminal wins survive later Leave/disconnect and do not become abandoned.

Every **original human account**, including stone/offline members, receives the
same co-op award. Each retains separate prior solo/co-op records; records use
MAX, never accumulation. For example, solo 2 plus co-op 4 displays 2 blue, 2 gold,
1 empty. Solo 5 upgrades gold slots; only solo 5 can unlock a future stage reward.
The account's own receipt shows this run, previous→current five slots, upgrades
and any newly unlocked bot. Co-op restart is host-only; other members can leave
for their own stage selection. Returning reloads authoritative progress.

Participation/skip transitions go through the replay recorder. Download includes
the current game and Campaign identity/result metadata without account tokens
or IDs. Normal match history reports a win for all members of the winning human
side. Historical replay retrieval is outside this feature.

CP10 adds full portable provenance and a public projection of the committed
receipt. See [campaign-api.md](campaign-api.md) for exact HTTP/WS and replay v1
fields. Catalogue/map/rule sources, resolved settings/challenges and side overrides
can be verified from their hashes. Participant events explicitly identify the
in-game player and petrification flag; account IDs and prior records do not enter
the shareable file. History stores only small Campaign metadata.

## Verification and measurement

Run `npm run build` before browser checks. This copies shared files and the
rules manifest into `public/game/`; a stale browser cannot certify another rules
version. These commands use disposable memory/file/PG data, never production.

```bash
node server/test/campaign.js
node server/test/campaign-challenges.js
node server/test/campaign-coop.js
node server/test/campaign-rooms.js
node server/test/campaign-restore.js
node server/test/campaign-online.js
node server/test/campaign-coop-online.js
node scripts/campaign/browser-check.js
node scripts/campaign/solo-browser-check.js
node scripts/campaign/coop-browser-check.js
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node server/test/campaign-postgres-room.js
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node server/test/campaign-pg.js
node server/test/eris.js
node server/test/eris-strategy.js
node server/test/eris-gaps.js
node server/test/eris-budget.js
node server/test/eris-expiry.js
node server/test/eris-shop-fallback.js
node scripts/campaign/eris-browser-check.js
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node server/test/eris-pg.js
GG_CAMPAIGN_REPORT=/tmp/campaign-five-stages.json node scripts/campaign/measure-challenges.js
```

Browser tests accept `GG_PLAYWRIGHT` and `GG_CHROMIUM` paths to installed tools.
They inspect desktop/360–390px, keyboard/dialog focus, reduced motion, long
text, invitations through login, Ready, real boss turns, stone/reconnect,
account-specific colors, solo upgrades, retry, restart and download. Finishing
fixtures are labelled `test-fixture` in the IPC-only harness; no QA endpoint is
exposed by the application. Full solo and two-human public-WS runs separately
finish without gameplay fixtures and reconstruct their entire replay exactly.

The historical CP06–CP08 experiment scheduled **64 subsets × 3 party sizes = 192**
games before seeing outcomes. Its report is preserved. The current runner uses
all **80 subsets / 240 cases**, or **16 subsets / 48 cases** when filtered to Eris.
It uses native engine RNG, recorded random seeds,
original boss policies and Medium human controllers, without fixture victories.
All outcomes and lengths are retained. The 253-turn NguyenLong reference scales
by seats, shortest complete lap and authored laps; the 0.5–2× window is an
observation, not a reason to discard failures or change stage laps. Tests still
run outside it to victory or a technical cap. Tight authored Campaign maps are
covered for rules, not used to assert Hard strength on ordinary wide-map FFA.

The report records source identity, each seed, completion/error/timeout, winner,
turns/own rounds, duration class and per-stage/party distributions. One seed per
cell establishes functional coverage, not a statistically precise challenge
win rate or balance target. Replay exactly the saved schedule with:

```bash
GG_CAMPAIGN_STAGE=campaign-eris GG_CAMPAIGN_MEASUREMENT_INPUT=docs/qa/history/eris-campaign-final-20261227.json GG_CAMPAIGN_REPORT=/tmp/eris-rerun.json node scripts/campaign/measure-challenges.js
```

CP11 also uses a resumable preregistered experiment with **five independent
seeds per cell**, 5 stages × 16 challenge subsets × 3 party sizes = **1,200
games**. Register a fresh evidence directory before playing; keep source and
outcomes together, including errors and duration outliers:

```bash
node scripts/campaign/measure-acceptance.js register NEW_DIRECTORY 5
node scripts/campaign/measure-acceptance.js run NEW_DIRECTORY 2
node scripts/campaign/measure-acceptance.js summary NEW_DIRECTORY
node scripts/campaign/report-acceptance.js NEW_DIRECTORY
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node scripts/campaign/verify-acceptance.js NEW_CHECK_DIRECTORY
```

The last command also requires installed Playwright/Chromium paths in
`GG_PLAYWRIGHT`/`GG_CHROMIUM`. PostgreSQL must be disposable: tests create/drop
their own databases and exercise legacy/v2→v3, RLS, constraints, rollback and
restart. The runner rejects an existing check report to preserve evidence.
It runs normal-server regression, Campaign rules/accounts/replay, four Campaign
Chromium flows, ordinary controls/avatars/preferences and Node/browser parity.

`campaign-lifecycle.js` separately earns prerequisites through complete public
HTTP/WS games on all five authored maps/lap counts, including a real solo
four-challenge Eris win, refresh/restart, boss wins and 2/3-human games. It may
retry a stage until a human win is observed; all retries are retained and this
is explicitly **functional evidence, not a strength sample**. The seed study
uses Medium human controllers and never stops early after a desirable result.
The real scheduler's 40-action cap is tested to interrupt for zero stars/unlocks;
no global production turn limit is added to long games.

Earlier four-stage completion report: [192 challenge games, historical](../docs/qa/history/campaign-challenges.json).
All finished; 0 interruptions/timeouts; 80–313 aggregate turns; all in the scaled
reference window. Median aggregate turns by solo / 2-human / 3-human group:

| Stage | Solo | 2 humans | 3 humans |
| --- | ---: | ---: | ---: |
| Baby | 115 | 181 | 208 |
| Easy | 101 | 153 | 199 |
| Medium | 106 | 168 | 230 |
| Hard | 134 | 183 | 241 |

That historical report's source identity matches the captured CP08 runtime;
it is not relabelled as a result for the current five-stage source. Three Chromium suites,
full solo/co-op WS runs, PG three-human/four-challenge restore/awards, persistence
conformance and 17 ordinary-server regression suites passed. Spectators receive
no personal award/restart control and cannot keep a zero-human run alive.

## CP12 release

`GG_CAMPAIGN_ENABLED=false` disables solo/co-op capabilities and creation.
The client disables Play/Invite and shows an availability message. Restoring
a playing run under unavailable capability interrupts it for zero rewards.
Progress and unlocks remain. Eris has its separate `GG_ERIS_ENABLED` gate.
Database initialization/recovery finishes before HTTP/WS listen.

The current release checklist and reproducible commands are in
[DEPLOY.md](../DEPLOY.md) and [QA](../docs/qa/README.md). The 1,200-game
CP11 archive is [here](../docs/qa/campaign/README.md); full raw rows/screenshots
are regenerated when needed, rather than checked into Git.
