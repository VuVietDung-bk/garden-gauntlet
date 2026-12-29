/*
 * Garden Gauntlet online server (ONLINE_PLAN.md §3): one Node process serves the static
 * client (public/) over HTTP *and* the realtime game over WebSocket on the same origin —
 * no CORS, one thing to deploy. `npm start` runs this; `npm run serve:static` runs the
 * old static-only dev server (server.js).
 *
 * Step 2 (this file) is the bootstrap: HTTP static + a WS endpoint that tracks connection
 * lifecycle and answers a health ping. Rooms/lobby (step 3) and intent→engine (step 4)
 * attach through the `onMessage` seam below.
 */
const http = require('http');
const { createHash } = require('node:crypto');
const { WebSocketServer } = require('ws');
const { serveStatic } = require('./static');
const protocol = require('./protocol');
const timing = require('./campaign-timing');

// Shared rules code (single source of truth in /shared). require caches by path, so the D
// object the engine sees is the very same one loadMaps() populates below.
const D = require('../shared/data.js');
const M = require('../shared/maps.js');
const E = require('../shared/engine.js');
const AI = require('../shared/ai.js');
const { loadMaps } = require('./maps-loader');
const RoomManager = require('./rooms');
const auth = require('./auth');
const { Db } = require('./db');
const { createRest } = require('./rest');
const ratelimit = require('./ratelimit');
const { loadCampaign } = require('./campaign-loader');

const PORT = process.env.PORT || 3000;
// Per-connection burst limiter for WS intents (§15.4): capacity tokens, refilled over the window.
const wsBucket = ratelimit.tokenBucket({
  capacity: Number(process.env.GG_RL_WS) || 20,
  windowMs: Number(process.env.GG_RL_WS_MS) || 10000
});
// Hard cap on a single WS frame (§15.4) so a client can't ship an oversized payload.
const WS_MAX_PAYLOAD = Number(process.env.GG_WS_MAX) || 262144;

const mapCount = loadMaps(D, M);
const db = new Db();                         // §8 persistence (portable JSON store)
const rest = createRest(db);                 // §8/§9 REST endpoints
const rooms = new RoomManager({ D: D, E: E, AI: AI, db: db });
let campaign, campaignBody, campaignETag;
let shuttingDown = false;
// Operators request aggregate diagnostics locally; no public metrics/admin endpoint.
process.on('SIGUSR2', () => console.log(JSON.stringify({ ...rooms.aiReport(), trigger: 'signal' })));
const aiReportMs = Number(process.env.GG_AI_REPORT_MS === undefined ? 60000 : process.env.GG_AI_REPORT_MS);
const aiReportTimer = aiReportMs > 0 ? setInterval(() => console.log(JSON.stringify({ ...rooms.aiReport(), trigger: 'interval' })), aiReportMs) : null;
if (aiReportTimer) aiReportTimer.unref();

const server = http.createServer((req, res) => {
  var url = req.url.split('?')[0];
  // /health for uptime checks / deploy probes.
  if (url === '/health') {
    res.writeHead(shuttingDown ? 503 : 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: !shuttingDown, conns: wss ? wss.clients.size : 0 }));
    return;
  }
  if (url === '/campaign/catalog') {
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }
    const headers = { 'Cache-Control': 'public, max-age=0, must-revalidate', ETag: campaignETag };
    if (req.headers['if-none-match'] === campaignETag) {
      res.writeHead(304, headers);
      res.end();
    } else {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(campaignBody);
    }
    return;
  }
  if (rest.owns(url)) {
    if (url === '/campaign/progress') return timing.run('campaign_progress', undefined, () => rest.handle(req, res));
    return rest.handle(req, res);
  }   // REST (auth / me / matches / presets)
  serveStatic(req, res);                                    // everything else is a static file
});

// WebSocket lives on the same server, path /ws (keeps room for future HTTP routes).
const wss = new WebSocketServer({ server: server, path: '/ws', maxPayload: WS_MAX_PAYLOAD });

let nextConnId = 1;

wss.on('connection', (ws) => {
  ws.connId = nextConnId++;
  ws.isAlive = true;
  ws._bucket = wsBucket.create();       // §15.4 intent burst budget for this connection
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    const msg = protocol.parse(raw.toString());
    if (!msg) { protocol.error(ws, 'bad_message', 'expected JSON with a "t" field'); return; }
    const traceId = timing.extract(msg);
    // Campaign requests trace their asynchronous task inside the room handler.
    if (msg.t.startsWith('campaign_') || msg.t === 'create_campaign' || msg.t === 'resume_campaign') {
      onMessage(ws, msg);
    } else if (traceId || rooms.roomOf(ws)?.campaign) {
      timing.run(msg.t, traceId, () => onMessage(ws, msg));
    } else {
      onMessage(ws, msg);
    }
  });

  ws.on('close', () => { rooms.onClose(ws); });
  ws.on('error', () => { /* swallow; close will follow */ });
});

// Message router: health ping, then the RoomManager (lobby lifecycle + protocol). Intent →
// engine routing (Bước 4) will attach here too. Anything unhandled gets a clean error.
function onMessage(ws, msg) {
  if (shuttingDown) { protocol.error(ws, 'server_restarting', 'The server is restarting. Reconnect shortly.'); return; }
  if (msg.t === 'ping') { protocol.send(ws, 'pong', { at: Date.now() }); return; }
  if (msg.t === 'auth') return handleWsAuth(ws, msg);
  // Spend an intent token before touching game state (§15.4): a wedged/malicious client can't
  // flood the room and starve `drive`. Other message types (lobby edits, join) are low-rate.
  if (msg.t === 'intent' && !wsBucket.take(ws._bucket)) { protocol.error(ws, 'rate_limited', 'slow down'); return; }
  if (rooms.handle(ws, msg)) return;
  protocol.error(ws, 'not_implemented', 'unknown message type: ' + msg.t);
}

// Associate this socket with a logged-in account (§8): the client sends its access token; on
// success we stamp identity onto the ws so create_room/join_room can fill seat.userId + name.
function handleWsAuth(ws, msg) {
  const request=ws._authRequest=(ws._authRequest||0)+1;
  var payload = msg.token && auth.verify(msg.token, db.secret());
  if (!payload || payload.typ !== 'access') { ws.userId = null; protocol.error(ws, 'bad_token', 'not signed in'); return; }
  return timing.span('auth.account', () => db.findUserById(payload.sub)).then(async function (u) {
    if (!u) { ws.userId = null; protocol.error(ws, 'bad_token', 'unknown user'); return; }
    const unlocked=(await timing.span('auth.unlocks', () => db.listUnlockedBots(u.id))).map(p=>p.botId);
    if(ws._authRequest!==request||ws.readyState!==1)return;
    const active = rooms.roomOf(ws);
    if (active?.campaign && rooms.seatOf(ws, active)?.userId !== u.id) { protocol.error(ws, 'account_locked', 'Leave the current Campaign before changing accounts.'); return; }
    ws._unlockedBots=unlocked;
    ws.userId = u.id; ws.userName = u.displayName; ws.userAvatar = u.avatar;
    protocol.send(ws, 'authed', { user: auth.publicUser(u) });
  }).catch((error) => {
    console.error('WebSocket auth database lookup failed:', error.code || error.name);
    protocol.error(ws, 'server_error', 'could not verify account');
  });
}

// Heartbeat: drop sockets that stop answering (browsers that vanish without a close frame).
const HEARTBEAT_MS = 30000;
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
  });
}, HEARTBEAT_MS);
wss.on('close', () => clearInterval(heartbeat));

// Load the persistence backend (postgres connects here), then restore any live rooms saved before
// the last shutdown (C1), before we start accepting requests.
Promise.all([db.init(), loadCampaign()])
  .then(([, loadedCampaign]) => {
    campaign = loadedCampaign;
    campaignBody = JSON.stringify(campaign.envelope);
    campaignETag = '"' + createHash('sha256').update(campaignBody).digest('hex') + '"';
    rooms.campaignService = campaign;
    return rooms.restore(db.loadRooms());
  })
  .then((restored) => {
    server.listen(PORT, () => {
      console.log('Garden Gauntlet online server: http://localhost:' + PORT + '  (ws: /ws, ' + mapCount + ' maps, db: ' + db.mode +
        (restored ? ', restored ' + restored + ' room(s)' : '') + ')');
    });
  }).catch((e) => {
    console.error('Server initialization failed:', e && e.message || e);
    process.exit(1);
  });

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 25000); deadline.unref();
  server.close(); clearInterval(heartbeat); if (aiReportTimer) clearInterval(aiReportTimer);
  try {
    await rooms.shutdown();
    console.log(JSON.stringify({ ...rooms.aiReport(), trigger: 'shutdown' }));
    wss.clients.forEach(ws => ws.close(1012, 'Service restart'));
    if (db.close) await db.close();
    process.exit(0);
  } catch (error) {
    console.error('Shutdown snapshot failed:', error.code || error.name);
    process.exit(1);
  }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { server: server, wss: wss, rooms: rooms };
