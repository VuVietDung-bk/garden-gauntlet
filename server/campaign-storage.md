# Campaign records and storage — CP03 / CP04

The gameplay catalogue is in [`shared/campaign.json`](../shared/campaign.json).
The pure reward/record/presentation functions are in
[`shared/campaign-progress.js`](../shared/campaign-progress.js), shared by Node
and the browser. The server's internal result boundary is
[`campaign-records.js`](campaign-records.js). Neither HTTP nor WebSocket accepts
a client victory, earned star count, progress patch or bot unlock.

CP03/CP04 provide the reward calculation, durable persistence, recovery and read
API. CP05–CP08 supply authoritative solo/co-op gameplay, all 16 challenge
handlers, invitations/Ready, petrification and an account-specific result screen.
See the [runtime guide](campaign-runtime.md). The interface keeps this run's
award separate from previous/current records and waits for the committed receipt.
The four standard stages have `unlockBotId: null`. The fifth stage, Eris,
unlocks the real `eris` profile only after a solo four-challenge win (five blue
stars). Co-op gold or mixed stars cannot grant that entitlement.

## Reward and record contract

Only a verified human-side win earns `selectedChallengeIds.length + 1` stars.
The selection comes from the original immutable attempt plan, not a result
request. Lost, abandoned and interrupted runs earn zero. Death/respawn during an
unfinished game is not a terminal loss. Solo wins update `soloBest`; co-op wins
update `coopBest` for every original human account, including disconnected or
petrified members. Connectivity is not an eligibility filter.

Best values use MAX, never addition. Each best keeps one concrete attempt ID,
challenge set, stage/catalogue version and timestamp. A tie preserves the first
stored record. Challenge sets are not unioned across wins. Counts display as:

```text
blue = soloBest
gold = max(0, coopBest - soloBest)
empty = 5 - max(soloBest, coopBest)
```

Each receipt separates `earned/color` and `players[].summary.matchText` for this
run from the player's cumulative best/display/`summary.recordText`. For example:
`This run: 4 gold stars` and `Record: 2 blue, 2 gold, 1 empty`. These are not four
additional stars. Retrieving an old receipt shows the record immediately after
that commit; read `/campaign/progress` for today's best.

Unlocks require a winning solo-five source and a non-null pinned `unlockBotId`.
Five gold, mixed stars and totals across stages cannot substitute. The source
attempt and its participant receipt remain independent of bounded match history.

## Internal persistence interface

Both `Db` file/memory and `PostgresStore` implement the same async methods:

| Method | Result |
| --- | --- |
| `createCampaignAttempt(plan)` | `{ attemptId, status }`; verifies the CP02 snapshot/rules and existing accounts; same UUID/plan is idempotent, repinning conflicts |
| `queueCampaignResult(id, terminal)` | `{ attemptId, status }`; persists the first terminal result before awarding |
| `completeCampaignAttempt(id, terminal?)` | The immutable committed receipt; optional terminal first queues durably |
| `recoverCampaignResults()` | Number of pending attempts processed; called by `db.init()` before HTTP/WS listen |
| `getCampaignProgress(userId)` | Sorted stored stage records; absent stage means zero, via `GGCampaignProgress.empty(stageId)` |
| `listUnlockedBots(userId)` | Sorted permanent bot IDs with source stage/attempt/time |
| `getCampaignOverview(userId)` | `{ progress, unlockedBots }` from one consistent storage snapshot; used by the progress HTTP route |
| `getCampaignAttemptForUser(id, userId)` | Own status/result/receipt only, or null; excludes full plan and other accounts |
| `getCampaignPlan(id)` | Internal server-only immutable plan for checking live-room restore; no public route |

These are **internal trusted server methods**, not remote start/award APIs.
`createCampaignAttempt` is storage, not runtime authorization. CP05 first uses
the CP02 `prepareAttempt` capability gate and server prerequisite/boss checks.
The current gate permits solo and two/three-human co-op with any supported
challenge subset; every selected modifier must have an executable handler.

Terminal shape:

```js
{ outcome: 'won' | 'lost' | 'abandoned' | 'interrupted',
  winnerPlayerId: 0, // actual winning engine player; null for abandoned/interrupted
  finishedAt: 1798273527000, reason: null /* optional short diagnostic */ }
```

The server helper `resultForGame(plan, authoritativeGame, finishedAt)` reads a
finished engine winner and maps its pinned roster to human/boss. It refuses an
unfinished/unknown winner. Abandon/interruption must come from server lifecycle
events. The DB validates outcome/winner/roster/time and rejects extra star fields;
it cannot itself establish that a game was played honestly. CP05 supplies
the room's authoritative engine and interrupts runs requiring policy fallback.

## Durable result lifecycle and retries

```text
playing → result_pending → completed
           durable input   atomic award + receipt
```

The receipt includes `attemptId`, `stageId`, `runType`, `outcome`, `earned`,
`color`, `finishedAt`, `committedAt` and per-human `players`: original account
and player ID, previous bests, resulting progress/display, match/record summary,
and any unlock. The attempt row is locked during both pending and final writes.
An already-owned bot is retained without reporting a new unlock in a later run.
The final transaction writes all original participants, MAX records, unlocks
and the receipt together. Overlapping attempts lock account rows in sorted UUID
order before reading records; retries lock the original attempt and return its
stored receipt. Matching outcome/winner/reason retries preserve the first
timestamp, even when the retry happened later; contradictory results conflict.

CP05's finish hook must **await durable queueing before discarding the terminal
game or its room snapshot**, then await completion before saying “stars saved”.
If queueing fails, retain the terminal result in the live room and retry: the DB
cannot recover a result it never received. A pending result survives ended-room
cleanup, process death or lost connections. `db.init()` drains pending results;
the same explicit recovery/completion methods can retry while the server runs.
No periodic polling service or client auto-award is introduced here.

Before award commit, readers see `result_pending` and `receipt: null`; UI must
say saving/retry. After commit, only `completed`/receipt certifies success. A lost
COMMIT response may surface an error even though it committed; retry returns the
same receipt. SQL/IO errors propagate, never return an optimistic saved result.
If recovery fails at startup, startup fails before accepting requests.

## PostgreSQL migration and constraints

`db.init()` now runs [`migrations.js`](migrations.js), which serializes upgrades
under the existing transaction advisory lock. Schema v3 adds:

| Table in `gg_private` | Contents |
| --- | --- |
| `campaign_attempts` | Immutable plan, stable UUID, stage/version, run type, terminal pending input, final receipt/status |
| `campaign_attempt_players` | Original account→player mapping, eligibility and committed stars/color |
| `campaign_progress` | Account/stage MAX solo/co-op bests, concrete record evidence and first-earned time |
| `bot_unlocks` | Account/bot unique key and permanent solo-five source |

UUID/account foreign keys, unique participant/player mappings, 0..5 checks and
status/result/receipt consistency checks protect the storage shape. Unlock FKs
reference an actual participant earned-five row and an actual solo attempt.
None references `matches`; `GG_MATCH_MAX` cleanup cannot delete rewards. Source
attempts/participant rows are retained (delete restricted when referenced).

All four tables enable RLS and revoke privileges from PUBLIC, anon,
authenticated and service_role, matching schema v2's backend-only pattern. No
public/PostgREST policies or grants are added. Use the same direct backend
connection/table owner that successfully writes the existing `gg_private` tables.

Migration paths:

1. Fresh database: 001 hardening → unchanged 002 normalization → 003 Campaign.
2. Existing normalized v2: 001 no-op → 003; no legacy flag needed.
3. Legacy `public.gg_store`: 001 commits lockdown first. With
   `GG_MIGRATE_LEGACY=true`, unchanged 002 imports/archives legacy, then 003.
   Without that flag, refuse import while keeping legacy secured.

The upgrade transaction records versions only on success. SQL failure rolls back
the attempted upgrade (or fresh/import transaction), retaining original data.
Concurrent starts and later restarts skip committed versions. Unknown/missing
migration history is rejected. Do not edit already-published 002; future changes
need the next migration. No Supabase production action is part of these checks.

## File/memory backend

Existing core files stay schemaVersion 2. A missing `<db>.campaign.json` means
empty Campaign data; no rewrite of users/maps/presets/history/blobs is needed.
The companion file has schemaVersion 1 and `attempts`, `players`, `progress`,
`botUnlocks` collections. Memory uses the same shape without IO.

All reward data is committed as one companion file using a fresh copy, exclusive
temporary file, file fsync, atomic rename and directory fsync. IO errors propagate
and failed pre-rename writes do not alter memory/disk. After an ambiguous error
following rename, re-read and retry by UUID. Completed retries need no new write.
Corrupt Campaign storage fails initialization; it is never silently reset.

Writes serialize within one Node process and reload the companion file to avoid
stale Campaign overwrites by instances in that process. As with existing core
file storage, **run one Node process per file database**; multiple server workers
must use PostgreSQL. Snapshot/backup the core, `.blobs.json`, `.rooms.json` and
`.campaign.json` together while stopped. Copying only `db.json` omits rewards.

## Read-only HTTP API

Bearer access authentication is required. Query/body account IDs cannot change
the current account. Private responses use `Cache-Control: no-store`.

- `GET /campaign/progress` → `{progress, unlockedBots}` for current account.
- `GET /campaign/attempts/:uuid` → `{attempt}` for a roster member; 404 otherwise.
- Write methods on these routes → 405. No public finish/unlock route exists.

The overview uses one SQL statement/MVCC snapshot (one file read locally), so an
award committing concurrently cannot mix old progress with a newly unlocked bot.

## Verification

```bash
node server/test/campaign-progress.js
node server/test/campaign-file.js
node server/test/campaign-http.js
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node server/test/campaign-pg.js
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres GG_PG_SSL=false node server/test/db-pg.js
```

PG tests require an explicitly **disposable instance** with CREATE DATABASE/ROLE
permissions. They create/drop isolated databases and test API roles. Never point
them at production. Coverage includes 36 star displays/1,440 transitions, the
same conformance suite across all stores, real HTTP authorization, concurrent
same/distinct attempts, SQL failure mid-group/unlock, IO failure, disconnected
DB, lost COMMIT response, real SIGKILL before/after commit, restart recovery,
fresh/v2/legacy migrations, migration failure/retry, RLS and history retention.
`scripts/campaign/browser-check.js` also compares summaries/displays in Chromium.
