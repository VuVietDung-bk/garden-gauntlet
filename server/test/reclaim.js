/*
 * Rejoin-by-code (bug fix): a logged-in player who LEFT a room — in the lobby OR mid-game — can get
 * back into THEIR OWN seat by entering the code again, instead of hitting "room full" /
 * "game already started". Reclaim matches the seat by account (userId).
 * Run: node server/test/reclaim.js
 */
const http = require('http');
const WebSocket = require('ws');
function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '5';
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';
process.env.GG_RL_AUTH = process.env.GG_RL_AUTH || '100000';
const srv = require('../index.js').server;

function req(method, path, body) {
  return new Promise(function (resolve, reject) {
    var data = body ? JSON.stringify(body) : null;
    var headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    var r = http.request({ host: '127.0.0.1', port: srv.address().port, path: path, method: method, headers: headers }, function (res) {
      var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { resolve({ status: res.statusCode, json: b ? JSON.parse(b) : {} }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }
function Client() {
  const ws = new WebSocket('ws://127.0.0.1:' + srv.address().port + '/ws'); const inbox = [], waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString());
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(m)) { waiters.splice(i, 1)[0].resolve(m); return; } inbox.push(m); });
  return { ws,
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => { const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      return new Promise((resolve, reject) => {
        for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
        const to = setTimeout(() => reject(new Error('timeout')), t || 4000);
        waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } }); }); } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await ready();
  const A = await req('POST', '/auth/register', { email: 'host@x.com', password: 'hunter2', displayName: 'Host' });
  const B = await req('POST', '/auth/register', { email: 'guest@x.com', password: 'hunter2', displayName: 'Guest' });
  const ta = A.json.accessToken, tb = B.json.accessToken;

  // A creates, B joins -> 2-human lobby
  const a = Client(); await a.open(); a.send({ t: 'auth', token: ta }); await a.next('authed');
  a.send({ t: 'create_room', name: 'Host' }); const room = await a.next('room'); const code = room.code;
  const b = Client(); await b.open(); b.send({ t: 'auth', token: tb }); await b.next('authed');
  b.send({ t: 'join_room', code }); const rb = await b.next('room');
  assert(rb.youSlot === 1, 'B joined seat 1');
  console.log('setup: 2-human lobby, B in seat 1');

  // --- lobby: B leaves, then rejoins by code -> back in (no room_full) ---
  b.send({ t: 'leave' }); await sleep(60);
  const b2 = Client(); await b2.open(); b2.send({ t: 'auth', token: tb }); await b2.next('authed');
  b2.send({ t: 'join_room', code });
  const back = await b2.next((m) => m.t === 'room' || m.t === 'error');
  assert(back.t === 'room', 'lobby rejoin succeeded (got ' + (back.code || back.t) + ')');
  console.log('lobby: B left and rejoined by code -> seat ' + back.youSlot);

  // ready both + start
  b2.send({ t: 'lobby_set', slot: { ready: true } }); await a.next((m) => m.t === 'room' && m.seats[1] && m.seats[1].ready);
  a.send({ t: 'lobby_set', slot: { ready: true } }); await a.next((m) => m.t === 'room' && m.seats[0].ready);
  a.send({ t: 'start' }); await a.next('state'); await b2.next('state');
  console.log('game started (2 humans)');

  // --- THE BUG: B leaves mid-game, then rejoins by CODE (no resume token) ---
  b2.send({ t: 'leave' }); await sleep(60);
  const b3 = Client(); await b3.open(); b3.send({ t: 'auth', token: tb }); await b3.next('authed');
  b3.send({ t: 'join_room', code });                         // by code only — the reported action
  const r1 = await b3.next((m) => m.t === 'room' || m.t === 'error');
  assert(r1.t === 'room', 'mid-game rejoin-by-code did NOT error (got ' + (r1.code || r1.t) + ')');
  assert(r1.youSlot === 1, 'B reclaimed their original seat 1 (got ' + r1.youSlot + ')');
  const st = await b3.next('state');
  assert(st.game && st.game.players.length === 2, 'B received the live game state on rejoin');
  console.log('mid-game: B left and rejoined by CODE -> back in seat 1 with state');

  // --- a DIFFERENT account cannot steal a seat mid-game ---
  const C = await req('POST', '/auth/register', { email: 'stranger@x.com', password: 'hunter2', displayName: 'Stranger' });
  const c = Client(); await c.open(); c.send({ t: 'auth', token: C.json.accessToken }); await c.next('authed');
  c.send({ t: 'join_room', code });
  const rc = await c.next((m) => m.t === 'room' || m.t === 'error');
  assert(rc.t === 'error' && rc.code === 'not_joinable', 'a stranger still cannot join a game in progress (got ' + (rc.code || rc.t) + ')');
  console.log('guard: a non-member stranger is still refused mid-game');

  console.log('RECLAIM OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
