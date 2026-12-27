# Deploy Garden Gauntlet on Render

The user deploys this release manually. Pushing the repository does not constitute
production acceptance. The optional [Blueprint](render.yaml) disables automatic
deploys and sets one Node instance. Existing Render services must be configured
in their dashboard; pushing a Blueprint does not change their settings.

## Service configuration

| Setting | Value |
| --- | --- |
| Runtime | Node; `.node-version` selects the tested Node 22 major |
| Build | `npm ci && npm run build` |
| Start | `npm start` |
| Health path | `/health` |
| Instances | **1**; rooms and WebSocket ownership belong to one process |
| Automatic deploys | Off; deploy the reviewed commit manually |

`npm run build` generates SVG art from `art/garden.js`, copies `shared/` to
`public/game/`, and validates assets, maps and Campaign configuration. Generated
copies are excluded from Git. `npm start` also generates art and copies shared
modules, so a fresh checkout can start without checked-in build products.
React/htm still load from their configured CDN. HTTP, REST and `/ws` use one origin.

See Render's [Blueprint specification](https://render.com/docs/blueprint-spec),
[Node version selection](https://render.com/docs/node-version) and
[health checks](https://render.com/docs/health-checks).

| Environment | Meaning |
| --- | --- |
| `GG_PG_URL` | PostgreSQL connection URL; `DATABASE_URL` is the fallback |
| `GG_SECRET` | Keep the existing signing secret across upgrades; do not generate a new one for an existing installation |
| `GG_CAMPAIGN_ENABLED=true` | Advertise and allow solo/co-op Campaign after database initialization |
| `GG_ERIS_ENABLED=true` | Enable the Eris runtime profile; ownership is still required in ordinary rooms |
| `GG_HARD_ENABLED=true` | Enable ordinary online Hard choices |
| `GG_MIGRATE_LEGACY=true` | **Only** when importing an existing legacy `public.gg_store`; remove after successful verification |
| `GG_PG_SSL` | TLS by default; use `false` only for a local non-TLS test database |
| `PORT` | Supplied by Render |
| `GG_RELEASE` | Optional operator release label |

Leave **`GG_DB_FILE` unset** when using PostgreSQL: it takes precedence over the
URL. A JSON file on ephemeral service storage does not survive redeployment.
A disk installation must explicitly mount persistent storage and point
`GG_DB_FILE` there. `:memory:` is for tests only.

Use the existing Supabase database. Obtain a connection suitable for this backend's
persistent connections and migrations. Supabase recommends direct connections
for migrations; its session pooler is an option when IPv4 connectivity requires
it. Avoid transaction pooling for this release's startup migration/session locks.
Use a database role with the required schema/migration privileges. Do not put the
connection URL, password or signing secret in Git or browser variables.
[Supabase connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres).

## Before deployment

- [ ] Record the commit, current backend/version, account/map/preset/match counts and active rooms.
- [ ] Back up the database and verify a restore in a separate database. Include `gg_private`, including Campaign records, not just public tables. Follow the [Supabase backup guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).
- [ ] Preserve the effective `GG_SECRET`. If it was stored in the database, retain that value rather than replacing it accidentally.
- [ ] Pause new games, let the latest room snapshot flush, and stop the previous writer before starting the upgraded process. One configured instance does not by itself prevent overlap during a rolling replacement.
- [ ] Set the flags and storage variables above. Leave `gg_private` outside Supabase Data API exposed schemas.
- [ ] Build and start the reviewed commit; inspect startup and `/health` before reopening traffic.

## Migration at startup

`db.init()` runs before HTTP/WebSocket listening. A migration or result-recovery
failure exits startup; there is no healthy endpoint serving partially initialized
Campaign. The build command never migrates a database.

| Database state | Startup behavior |
| --- | --- |
| Fresh PostgreSQL | Create normalized schema and apply migrations through **v3** automatically |
| Normalized v2, no legacy source | Apply migration `003-campaign.sql` automatically; **no legacy flag needed** |
| Already v3 | Reuse applied migrations; recover pending results before listening |
| Legacy `public.gg_store` present | Require the deliberate legacy cutover/import below |
| File/memory selected | No Supabase migration; the file adapter initializes its own Campaign documents |

### Upgrade an existing Postgres store

If `public.gg_store` is still present, verify the previously applied
[RLS lockdown](server/migrations/001-lock-down-legacy.sql). Stop the old writer and
back up before setting `GG_MIGRATE_LEGACY=true` for the upgrade. Boot validates and
imports the inline/split formats into normalized tables, preserving account IDs,
secret, avatars, maps, presets, history and room snapshots. The intact old table
moves to `gg_private.gg_store_legacy`. Validation failure rolls back the import;
the separate RLS lockdown remains applied. Remove the flag after verification.

For a database already normalized to v2, deploy with the normal URL/secret and
Campaign flags; `GG_MIGRATE_LEGACY=true` is unnecessary. The legacy RLS fix does
not substitute for migration v3.

```sql
SELECT version FROM gg_private.schema_migrations ORDER BY version;
SELECT to_regclass('public.gg_store') AS public_legacy,
       to_regclass('gg_private.gg_store_legacy') AS archived_legacy;
SELECT c.relname, c.relrowsecurity AS rls_enabled
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'gg_private' AND c.relkind = 'r'
ORDER BY c.relname;
```

The schema, transactions and recovery checks are documented in
[Campaign storage](server/campaign-storage.md). App-table RLS does not block the
owner connection used by the backend; it blocks exposed API roles as tested.

## After deployment — production checklist

These checks are **pending the user's deployment**, separate from completed
workspace acceptance in [ROADMAP.md](ROADMAP.md).

- [ ] `/health` returns success and the startup log reports the intended `db: pg`; migration version 3 exists.
- [ ] Existing users log in; old maps, presets and history remain present. Check Security Advisor and Data API isolation.
- [ ] `/campaign/catalog` reports the expected solo/co-op/profile capabilities. Disabled capabilities disable the corresponding client actions.
- [ ] Play a solo stage, verify its blue record, refresh, and download that completed game's JSON.
- [ ] Invite a second account, complete co-op, verify gold/blue overwrite rules on both accounts. Disconnect/rejoin one player and verify petrification; all humans leaving abandons the run without rewards.
- [ ] Confirm Eris requires the standard-stage prerequisites and **solo five blue** for unlocking; gold stars do not unlock her. Eris is unavailable in Survival.
- [ ] Check ordinary Local/Online Race, 2v2 and Survival still work; verify the intended bot choices and portraits.
- [ ] Restart once in a controlled test and verify account tokens, progress and a resumable room survive.
- [ ] Remove the legacy import flag if it was used, retain the backup/archive, then reopen normal traffic.

## Disable and recover

`GG_CAMPAIGN_ENABLED=false` disables new solo/co-op runs through the catalogue,
HTTP/WS capability checks and client controls. Existing progress/unlocks remain.
A playing Campaign restored under the disabled capability is interrupted for
**zero stars**, not silently continued under different rules. This switch requires
a service restart; it is not a live configuration editor. Disabling Campaign alone
does not remove an already unlocked Eris from ordinary modes. `GG_ERIS_ENABLED=false`
independently disables the Eris runtime profile.

Prefer fixing forward on v3 or disabling Campaign while keeping the compatible
backend. Do not boot the legacy build against migrated tables: it can create a
separate empty legacy store. If a full rollback is needed, first save any new
writes, stop the writer, and restore the verified backup with the matching code.
There is no automatic down-migration deleting player progress.

Rooms are in memory with debounced snapshots (`GG_ROOM_PERSIST_MS`, default 3s).
An abrupt process loss can lose recent unsaved actions. Restored ordinary rooms
wait `GG_RESTORE_GRACE_MS` (default 10min). Platform sleep/restarts are not a promise
of uninterrupted games. Campaign's disconnected-player and abandonment rules
still apply. Full match downloads are available for the just-finished room;
permanent historical replay storage is not provided by this release.

## Local verification

```bash
npm ci
npm run build
npm test
npm start
```

For full HTTP/WS, disposable PostgreSQL and Chromium validation:

```bash
GG_TEST_PG_URL=postgresql://USER@localhost:PORT/postgres \
GG_PG_SSL=false \
GG_PLAYWRIGHT=/path/to/playwright \
GG_CHROMIUM=/path/to/chrome \
npm run test:release -- server/test/evidence/new-release
```

Never supply production to test runners: they create/drop disposable test
databases. Generated logs/screens/replays remain ignored. See
[retained evidence and reproduction](docs/qa/README.md).
