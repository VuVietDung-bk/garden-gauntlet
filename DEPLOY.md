# Deployment Guide

Garden Gauntlet is now a **stateful Node service**. One process (`server/index.js`) serves the
static client over HTTP **and** the realtime game over WebSocket, plus a small REST API for
accounts / maps / match history. So it must run on a host that keeps a **long-lived Node process**
(not a pure static/CDN host, and not serverless functions).

> **Netlify / static hosts no longer work for the full app.** Local/Online play uses the account API
> at `POST /auth/*`, and online play needs the WebSocket — both need this server.
> (`npm run serve:static` still serves just the board for offline tinkering, but login/online are
> disabled there.)

## What it needs from a host

| Requirement | Why |
|---|---|
| A persistent Node process | WebSocket rooms + REST live in one process |
| **One instance only** (no horizontal scaling / replicas) | Rooms are in RAM and the store is single-writer — a second instance wouldn't share them |
| **Persistent storage** — a hosted Postgres **or** a mounted disk | Accounts, custom maps, presets, match history and the auth secret must survive redeploys |
| HTTPS/WSS (provided by the platform) | Passwords are sent on login; the client auto-uses `wss://` when served over HTTPS |
| Node **18+** | pinned in `package.json` `engines` |

**Storage: two options.** The server picks its backend from env (`server/db.js`):
- **Hosted Postgres (recommended for free tiers)** — set `GG_PG_URL`. The app creates relational
  tables in `gg_private` on a fresh database. For an existing `public.gg_store`, follow the
  [cutover steps](#upgrade-an-existing-postgres-store).
- **Local JSON file + a disk** — leave `GG_PG_URL` unset and mount a volume, pointing `GG_DB_FILE`
  at it. Simplest if your host gives a free/cheap volume (Fly.io), but needs a persistent disk.

Good hosts: **Render** (free web service + Supabase/Neon), **Fly.io** (volume or Postgres),
**Railway** (Postgres plugin or volume).

## Environment variables

| Var | Recommended | Purpose |
|---|---|---|
| `PORT` | (set by host) | Port to listen on. The server already reads it. |
| `GG_SECRET` | a long random string | Signs auth tokens. **Set this** so logins survive redeploys and the secret never lives on disk. Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `GG_PG_URL` | *(Postgres option)* connection string | Use a hosted Postgres (Supabase/Neon). When set (and `GG_DB_FILE` is not), the server stores everything in Postgres — no disk needed. `DATABASE_URL` also works. |
| `GG_MIGRATE_LEGACY` | Unset for normal operation | Set to `true` for the one-time import of `public.gg_store`, after stopping the legacy writer. |
| `GG_DB_FILE` | *(disk option)* `/data/db.json` | Path to the JSON store — point it at a mounted disk. Leave unset when using `GG_PG_URL`. |
| `GG_PG_SSL` | `true` (default) | SSL for Postgres. Keep default for Supabase/Neon; set `false` only for a local non-TLS DB. |
| `GG_STEP_MS` | (default 300) | ms between token-walk steps (animation pace). |
| `GG_AI_MS` | (default 500) | ms between AI actions. |
| `GG_AI_SLOW_MS` | `1500` | Log a slow decision; this does not stop the AI thinking. |
| `GG_AI_REPORT_MS` | `60000` | Aggregate AI log interval; `0` disables periodic summaries. |
| `GG_HARD_ENABLED` | `true` | `false` hides new online Hard choices and runs stored Hard via Medium, retaining its saved ID. Local bots are unaffected. |
| `GG_RELEASE` | Optional | Operator release label; otherwise a fingerprint of runtime sources is logged. |
| `GG_REAP_MS` | (default 120000) | grace period a playing room survives with nobody connected. |
| `GG_ROOM_PERSIST_MS` | (default 3000) | debounce before snapshotting live rooms for restart-resume. |
| `GG_RESTORE_GRACE_MS` | (default 600000) | how long a room restored after a restart waits for players to return. |
| `GG_MATCH_MAX` | (default 1000) | max match-history records kept (oldest pruned). |
| `GG_RL_AUTH`, `GG_RL_AUTH_MS` | defaults 10 / 60000 | login/register rate limit (per IP). |
| `GG_RL_WS`, `GG_RL_WS_MS` | defaults 20 / 10000 | intent rate limit (per connection). |
| `GG_WS_MAX` | default 262144 | max WebSocket frame bytes. |

## Pre-deploy checklist

1. Commit everything and push to GitHub (the host deploys from the repo).
2. `node_modules/` and `server/.data/` are gitignored — good; the host installs deps and uses its own disk.
3. Locally sanity-check the production start:
   ```bash
   npm ci
   npm start          # runs prestart sync, then node server/index.js on :3000
   # open http://localhost:3000 — register, create a room, play a turn
   ```
4. Run the headless scripts individually with `for test in server/test/*.js; do node "$test" || break; done`. The Postgres migration test requires `GG_TEST_PG_URL` pointing to a disposable PostgreSQL instance where it can create and drop its own test databases. Use `GG_PG_SSL=false` for a non-TLS local instance. If testing Supabase ACLs, seed the disposable cluster with the roles `anon`, `authenticated` and `service_role`.

## Upgrade an existing Postgres store

1. **Apply the RLS fix first.** Run [001-lock-down-legacy.sql](server/migrations/001-lock-down-legacy.sql)
   in the Supabase SQL Editor or as the table owner. It enables RLS and revokes object and column
   grants from `PUBLIC`, `anon`, `authenticated` and `service_role` where present. The Node app
   connects directly as the database owner in the standard setup and can keep using the legacy table.
   On installations with a different runtime role, verify direct reads and writes with that role
   before the cutover. [Supabase Data API security](https://supabase.com/docs/guides/api/securing-your-api)
2. **Quiesce the old instance.** Pause incoming traffic, allow the most recent room snapshot and
   legacy flush to finish, then stop the old Node process before the new process starts. Take
   a database backup covering `public.gg_store` and verify it is restorable. Protect the backup like
   the original database. Record table counts, the highest match ID and sample account and room IDs.
   Keep the existing effective `GG_SECRET` for a normal cutover. If it was unset, the importer copies
   the stored signing secret. Review access logs for the exposure window before deciding whether to
   rotate secrets or require password resets.
3. **Start the new backend.** Use the owner connection in `GG_PG_URL`, with permission to create a
   schema and move the legacy table. Set `GG_MIGRATE_LEGACY=true` for that deploy, then start the
   service. Boot runs the SQL import in one transaction. It reads both the original inline format and
   the split JSONB format, and moves the intact source table to `gg_private.gg_store_legacy`.
   Leave `gg_private` outside the Supabase Data API's exposed schemas. After a successful start,
   remove `GG_MIGRATE_LEGACY` from the service configuration.
4. **Verify before reopening traffic.** Confirm `db: pg` and `/health`, sign in with an existing
   account, open an old map and preset, compare match history and highest ID, and rejoin a test copy
   of a restored room. Compare counts with the pre-cutover counts. Check the catalog with the
   query below, confirm old paths are inaccessible via the Supabase Data API, then rerun Security
   Advisor. Keep the protected backup and legacy archive through the verification period.

```sql
SELECT to_regclass('public.gg_store') AS public_legacy,
       to_regclass('gg_private.gg_store_legacy') AS archived_legacy;

SELECT c.relname, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'gg_private' AND c.relkind = 'r'
ORDER BY c.relname;
```

A failed import rolls back its schema, data and table move. The separate RLS fix stays committed.
Resolve the validation or permission error and retry. If rollback is needed after a successful
cutover and before accepting new writes, restore the verified pre-cutover backup with the old build
and the RLS fix in place. Once new writes exist, capture them before any restoration and reconcile
against the old format or fix forward. Booting the old build against the migrated database would
create a separate empty legacy store.

---

## Option A — Render (free web service) + Supabase Postgres (recommended, no paid disk)

**Step 1 — Create the database (Supabase, free):**
1. Go to supabase.com → **New project**. Pick a name, a region near your players, and a strong
   **database password** (save it). Wait for it to provision.
2. In the project: **Connect** (top bar) → **Connection string** → **ORMs/Node** → copy the
   **Session pooler** URI. It looks like:
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres`
   Replace `[YOUR-PASSWORD]` with your DB password. (If the password has special characters,
   URL-encode them.) Use the **Session** pooler (port 5432), which supports everything this app does.
   > Fresh databases initialize on first boot. Existing installations follow the upgrade procedure above.

**Step 2 — Deploy the server (Render):**
1. Push the repo to GitHub.
2. Render dashboard → **New → Web Service** → connect the repo.
3. Settings:
   - **Runtime:** Node
   - **Build command:** `npm ci && npm run build`
   - **Start command:** `npm start`
   - **Instance type:** Free is fine (it sleeps when idle, but your data lives in Supabase, so
     nothing is lost). Upgrade later if you want it always-on.
4. **Environment variables:**
   - `GG_PG_URL` = *(the Supabase Session-pooler URI from Step 1)*
   - `GG_SECRET` = *(your random string)*
   - (leave `PORT` — Render sets it; do **not** set `GG_DB_FILE`)
5. **Health check path:** `/health`.
6. Create the service. Render builds, starts `npm start`, and gives you an
   `https://<name>.onrender.com` URL with TLS. The log should show `db: pg`.
7. Open the URL, register an account, create a room, and share the code.

> **Neon** works identically — create a project, copy its pooled connection string into `GG_PG_URL`.

> Prefer a disk instead of Postgres? Use a paid Render tier with a **Disk** mounted at `/data`,
> set `GG_DB_FILE=/data/db.json`, and leave `GG_PG_URL` unset.

## Option B — Fly.io (Docker-based, global)

> You can skip the volume below and use a hosted Postgres instead: set `GG_PG_URL` (see Option A,
> Step 1) via `fly secrets set` and drop the `[[mounts]]` block. The volume path is shown for the
> disk-based option.

Fly has no zero-config Node builder like Render, so add a minimal `Dockerfile` and `fly.toml`.

`Dockerfile`:
```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run sync            # copy shared/ -> public/game/
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server/index.js"]
```

Then:
```bash
fly launch --no-deploy                     # generates fly.toml; pick a name/region
fly volumes create data --size 1           # persistent disk
```
In `fly.toml` set the internal port to 8080 and mount the volume:
```toml
[http_service]
  internal_port = 8080
  force_https = true

[[mounts]]
  source = "data"
  destination = "/data"
```
Set secrets/vars and deploy (keep it to **one machine** — do not scale to 2+):
```bash
fly secrets set GG_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
fly secrets set GG_DB_FILE=/data/db.json
fly deploy
fly scale count 1
```

## Option C — Railway

1. New Project → Deploy from GitHub repo.
2. Start command: `npm start` (Railway auto-runs `npm ci`).
3. Storage — pick one:
   - **Postgres:** add the **Postgres** plugin (or use Supabase/Neon) and set `GG_PG_URL` to its
     connection string; **or**
   - **Disk:** add a **Volume** mounted at `/data` and set `GG_DB_FILE=/data/db.json`.
4. Also set `GG_SECRET`.
5. Deploy; Railway gives an HTTPS domain. Keep replicas = 1.

---

## Post-deploy verification

- `GET https://<host>/health` → `{"ok":true,...}`.
- Open the site → **register** → you land on the home menu.
- **Online multiplayer** → create a room → open a second browser/incognito, register, join by code → both see the game in sync.
- **Map maker** → draw a loop → Save → it appears under “My maps” in a room’s picker.
- Check the boot log shows the backend you intended: `db: pg` (Postgres) or `db: file`.
- **Redeploy** the service, then log in again with the same account — it should still exist (proves
  the store + `GG_SECRET` are wired correctly). If you’re logged out or the account is gone: with
  Postgres, `GG_PG_URL`/`GG_SECRET` aren’t set right (or the log says `db: file`); with a disk, it
  isn’t mounted at `GG_DB_FILE`.
- (Postgres) Verify `gg_private` contains `users`, `presets`, `maps`, `matches`, `match_players`,
  `live_rooms`, `settings` and `schema_migrations`.

## Known limitations (current MVP)

- **In-progress rooms now survive a restart/redeploy** (C1): the server snapshots live rooms to
  `gg_private.live_rooms` or `db.rooms.json` and restores them on boot. A restarted game waits
  `GG_RESTORE_GRACE_MS` (default 10 min) for its players to reconnect before it's reaped; players
  return by re-entering the room code (`join_room` reclaims their seat by account). Snapshots are
  debounced (`GG_ROOM_PERSIST_MS`, default 3 s), so up to a few seconds of progress can be lost.
- **Single instance only.** Active WebSocket rooms are owned by one Node process and restored from
  snapshots on restart. Keep replicas = 1. Postgres stores account, map, preset and match records
  independently. The file backend loads its three documents into memory.

## Local / self-host

```bash
npm start              # full server (static + REST + WS) at http://localhost:3000
npm run serve:static   # static board only (no login/online) — for quick offline tinkering
```
`PORT` overrides the default `3000`. Set `GG_DB_FILE` to choose where the JSON store lives
(`:memory:` keeps it in RAM, e.g. for tests).
