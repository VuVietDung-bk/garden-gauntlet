# Campaign API and portable match JSON — CP10

The server owns attempts, rules, outcomes and awards. Clients send only choices
and legal game intents. Authentication uses the existing account protocol.

## HTTP reads

| Method/path | Scope | Data |
| --- | --- | --- |
| `GET /campaign/catalog` | Public authored content | Catalogue, map sources, rule/source identities and executable runtime capabilities |
| `GET /campaign/progress` | Authenticated account | Own best records and bot entitlements |
| `GET /campaign/attempts/:attemptId` | Authenticated participant | Own attempt status, terminal outcome and own receipt entry |

These responses use `Cache-Control: no-store`. A query `userId` cannot select
another account. Private reads return 401 without authentication and attempt
lookup returns 404 to a stranger. Progress/attempt endpoints reject writes with
405. There is no public award/progress/unlock writer; input fields such as
`earnedStars`, `soloBest`, `coopBest`, outcome or winner are not accepted.
The stored, pinned challenge set and terminal server state determine the reward.

## WebSocket vocabulary

| Client message | Allowed input / behavior |
| --- | --- |
| `create_campaign` | `stageId`, `challengeIds`, `runType` (`solo`/`coop`); account, seed, map, settings and boss come from server |
| `join_room` | Room `code`, optional valid `resumeToken`; an active seat remains bound to its original account |
| `resume_campaign` | No payload; resumes that authenticated account's live attempt |
| `campaign_config` | Host chooses `stageId` and `challengeIds` in co-op lobby; invalidates Ready |
| `campaign_ready` | `ready`, current `revision` |
| `campaign_reorder` | Host moves human seats with `fromSlot`/`toSlot`; boss seat stays fixed |
| `campaign_start` | Host supplies current `revision`; prerequisite, roster, Ready and capability gates rechecked |
| `intent` | Existing game intent; server validates turn, phase and engine gate |
| `campaign_retry_result` | No payload; retries the same pending terminal result, never recomputes client stars |
| `campaign_restart` | New attempt UUID/seed with the pinned stage/challenges; co-op returns to Ready lobby |
| `leave` | Solo abandons; co-op petrifies only this human and skips its turn; zero connected humans abandons |
| `export_match` | No history/room selector; exports only the just-ended current live room or an already attached spectator's room |

Replies use the existing `room`, `state`, `step`, `ended` and `error` messages.
`room.campaign.receipt` is account-specific; a spectator has no personal award.
An interrupted/abandoned attempt earns zero. A failed save is pending/error,
not a committed reward. The retry path returns the first committed receipt.

## Export contract

The match remains `garden-gauntlet-match`, **schemaVersion 1**: initial engine
state/RNG, ordered action/patch/log/combat events and exact final state. Existing
v1 readers reconstruct it unchanged; no schema bump is needed for added metadata.

`metadata.campaign` has `provenanceVersion: 1` and includes:

- Attempt/campaign/stage IDs and stage/catalogue/contract/AI-level versions.
- Solo/co-op, boss profile/version and selected challenge IDs.
- Catalogue, rule and map sources, resolved configuration and stage side overrides.
- Original catalogue/map/rule/policy/resolved hashes. A reader can recompute the
  catalogue and resolved hashes and resolve the same challenge parameters/targets.
- Roster entries identified by in-game `playerId`, `kind`, `side` and AI profile.
  Account IDs, login/session fields and inline avatar images are excluded.

`metadata.campaignResult` has terminal outcome, winner player/side, finish time,
save status and this run's earned stars/color. Its `receipt` is **null** until
storage commits; after commit it contains attempt/stage/run identity, outcome,
earned/color, finish/commit times and `{playerId, earned, color}` per human.
It excludes other accounts' prior bests, previous records and account IDs.
This is a public projection of an actual committed receipt, not an API input or
a portable credential that can claim rewards on another server.

Participation actions explicitly record `{type:'participation', playerId,
petrified}`; automatic skips record `{type:'skipPetrifiedTurn', playerId}`.
Patches capture pending movement cancellation, turn/upkeep changes and rejoin.
Restore preserves the recorder; unobserved state edits remain labelled partial.
Old live-room recordings receive the additive provenance when exported, without
rewriting their initial state or action history.

## Match history and evidence

History entries add a small `campaign` descriptor: stage/version, attempt,
solo/co-op, boss, challenges, identities and outcome/earned/color. They do not
store full replay/catalogue/account receipts in SQL. History retention does not
delete Campaign progress or bot unlocks. There is no old-match replay endpoint.

Tests: `server/test/campaign-export.js` covers all 240 stage/mask/party
projections and four outcomes; `campaign-replay.js` covers clean disconnect,
pending movement, stone skips, restore/rejoin and exact spectator export.
`campaign-http.js`/`campaign-rooms.js` cover scope and forged-input rejection.
`campaign-lifecycle.js` plays full authored games through public HTTP/WS, earns
prerequisites and a real solo five-blue Eris unlock without gameplay fixtures.
