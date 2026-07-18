# Deployment Guide

Garden Gauntlet is a **fully static** web app. Everything lives under `public/`
(HTML, CSS, JS; React + htm come from a CDN). There is no server-side logic at
runtime, so the easiest host is any static host — Netlify is preconfigured.

## Option A: Netlify (recommended, preconfigured)

`netlify.toml` already sets:

```toml
[build]
  command = "npm run build"   # verifies public/ is publishable
  publish = "public"
```

Steps:
1. Push this repo to GitHub (or GitLab/Bitbucket).
2. In Netlify: **Add new site → Import an existing project** and pick the repo.
3. Netlify reads `netlify.toml` automatically — build command `npm run build`,
   publish directory `public`. No env vars needed.
4. Deploy. The site is served worldwide from Netlify's CDN.

You can also drag-and-drop the `public/` folder onto Netlify's manual deploy
area — no build needed, since the game is already static.

## Option B: Any static host
Upload the contents of `public/` to GitHub Pages, Cloudflare Pages, Vercel
(static), S3 + CloudFront, or a plain web server. Serve `public/index.html` at `/`.

## Option C: Local / self-host dev server
```bash
npm start            # node server.js — serves public/ at http://localhost:3000
```
`server.js` is a tiny static file server for local play. `PORT` (optional)
overrides the default `3000`.

## Notes
- Requires internet at runtime only for the React + htm CDN scripts in
  `index.html`. Swap those `<script>` tags for local copies if you need a fully
  offline/air-gapped deploy.
- Maps are fetched at startup from `public/maps/*.json`, so the app must be served
  over HTTP — opening `index.html` from disk (`file://`) blocks the fetch. Any static
  host works; no backend is needed.
