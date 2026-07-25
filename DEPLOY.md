# Deployment Guide

Garden Gauntlet is now a **stateful Node service**. One process (`server/index.js`) serves the
static client over HTTP **and** the realtime game over WebSocket, plus a small REST API for
accounts / maps / match history. So it must run on a host that keeps a **long-lived Node process**
(not a pure static/CDN host, and not serverless functions).

> **Netlify / static hosts no longer work for the full app.** The app opens on a required login
> screen that calls `POST /auth/*`, and online play needs the WebSocket — both need this server.
> (`npm run serve:static` still serves just the board for offline tinkering, but login/online are
> disabled there.)

## What it needs from a host

| Requirement | Why |
|---|---|
| A persistent Node process | WebSocket rooms + REST live in one process |
| **One instance only** (no horizontal scaling / replicas) | Rooms are in RAM and the DB is a local file — a second instance wouldn't share them |
| **A persistent disk** mounted for the data dir | Accounts, custom maps, presets, match history and the auth secret are stored on disk; without a disk they reset on every redeploy |
| HTTPS/WSS (provided by the platform) | Passwords are sent on login; the client auto-uses `wss://` when served over HTTPS |
| Node **18+** | pinned in `package.json` `engines` |

Good hosts: **Render**, **Fly.io**, **Railway** (all support a persistent process + a volume).

## Environment variables

| Var | Recommended | Purpose |
|---|---|---|
| `PORT` | (set by host) | Port to listen on. The server already reads it. |
| `GG_SECRET` | a long random string | Signs auth tokens. **Set this** so logins survive redeploys and the secret never lives on disk. Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `GG_DB_FILE` | `/data/db.json` | Path to the JSON store — point it **at the persistent disk** (see below). |
| `GG_STEP_MS` | (default 300) | ms between token-walk steps (animation pace). |
| `GG_AI_MS` | (default 500) | ms between AI actions. |
| `GG_REAP_MS` | (default 120000) | grace period a playing room survives with nobody connected. |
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
4. (Optional) run the headless tests: `node server/test/*.js` and the browser tests under the scratchpad.

---

## Option A — Render (simplest with a disk)

1. Push the repo to GitHub.
2. Render dashboard → **New → Web Service** → connect the repo.
3. Settings:
   - **Runtime:** Node
   - **Build command:** `npm ci`
   - **Start command:** `npm start`
   - **Instance type:** any paid tier that allows a **Disk** (free tier has no persistent disk and sleeps).
4. **Add a Disk:** Name `data`, **Mount path** `/data`, size 1 GB.
5. **Environment variables:**
   - `GG_SECRET` = *(your random string)*
   - `GG_DB_FILE` = `/data/db.json`
   - (leave `PORT` — Render sets it)
6. **Health check path:** `/health`.
7. Create the service. Render builds, starts `npm start`, and gives you an `https://<name>.onrender.com` URL with TLS.
8. Open the URL, register an account, create a room, and share the code.

## Option B — Fly.io (Docker-based, global)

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
3. Add a **Volume** mounted at `/data`.
4. Variables: `GG_SECRET`, `GG_DB_FILE=/data/db.json`.
5. Deploy; Railway gives an HTTPS domain. Keep replicas = 1.

---

## Post-deploy verification

- `GET https://<host>/health` → `{"ok":true,...}`.
- Open the site → **register** → you land on the home menu.
- **Online multiplayer** → create a room → open a second browser/incognito, register, join by code → both see the game in sync.
- **Map maker** → draw a loop → Save → it appears under “My maps” in a room’s picker.
- **Redeploy** the service, then log in again with the same account — it should still exist (proves the disk + `GG_SECRET` are wired correctly). If you’re logged out or the account is gone, the disk isn’t mounted at `GG_DB_FILE` (or `GG_SECRET` isn’t set).

## Known limitations (current MVP)

- **In-progress rooms reset on restart/redeploy** (rooms live in RAM; persisting them across
  restarts is the deferred 2c-C item). Accounts/maps/history/presets persist on the disk.
- **Single instance only.** Because rooms and the JSON store are in-process, running more than one
  replica would split state. To scale out later, add the Postgres adapter behind `server/db.js`
  and an external room store (planned in `ONLINE_PLAN.md`).
- The JSON-file store is fine for small/medium usage; migrate to Postgres for heavier traffic.

## Local / self-host

```bash
npm start              # full server (static + REST + WS) at http://localhost:3000
npm run serve:static   # static board only (no login/online) — for quick offline tinkering
```
`PORT` overrides the default `3000`. Set `GG_DB_FILE` to choose where the JSON store lives
(`:memory:` keeps it in RAM, e.g. for tests).
