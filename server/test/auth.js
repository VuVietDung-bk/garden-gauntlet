/*
 * Step 8/9 acceptance: accounts (register/login/refresh/me), presets, WS auth stamping a seat's
 * userId, and a finished game landing in the player's match history.
 * Run: node server/test/auth.js   (from repo root, after `npm run sync`)
 */
const http = require('http');
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';       // no disk in tests
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '3';
process.env.GG_AI_MS = process.env.GG_AI_MS || '3';
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';   // don't rate-limit the test's intent burst
process.env.GG_RL_AUTH = process.env.GG_RL_AUTH || '100000'; // nor its auth calls
const app = require('../index.js');
const srv = app.server;

function req(method, path, body, token) {
  return new Promise(function (resolve, reject) {
    var data = body ? JSON.stringify(body) : null;
    var headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var r = http.request({ host: '127.0.0.1', port: srv.address().port, path: path, method: method, headers: headers }, function (res) {
      var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () {
        var json; try { json = b ? JSON.parse(b) : {}; } catch (e) { json = { _raw: b }; }
        resolve({ status: res.statusCode, json: json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }

function Client() {
  const ws = new WebSocket('ws://127.0.0.1:' + srv.address().port + '/ws');
  const inbox = [], waiters = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(m)) { waiters.splice(i, 1)[0].resolve(m); return; }
    inbox.push(m);
  });
  return {
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout')), t || 6000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}
function intentFor(g) {
  if (g.phase === 'roll') return { a: 'roll' };
  if (g.phase === 'rolled') return { a: 'move' };
  if (g.phase === 'fork') return { a: 'advance', tile: g.pending.forkOptions[0] };
  if (g.phase === 'action') return { a: 'endTurn' };
  return null;
}

(async () => {
  await ready();

  // ---- register / duplicate / login ----
  var reg = await req('POST', '/auth/register', { email: 'Alice@Example.com', password: 'hunter2', displayName: 'Alice' });
  assert(reg.status === 201 && reg.json.accessToken && reg.json.user.id, 'register returns user + tokens');
  assert(reg.json.user.email === 'alice@example.com', 'email normalized to lowercase');
  var access = reg.json.accessToken, refresh = reg.json.refreshToken, userId = reg.json.user.id;
  console.log('register: ' + reg.json.user.displayName + ' (' + reg.json.user.email + ')');

  assert((await req('POST', '/auth/register', { email: 'alice@example.com', password: 'other1' })).status === 409, 'duplicate email rejected');
  assert((await req('POST', '/auth/register', { email: 'bad', password: 'x' })).status === 400, 'bad email/password rejected');
  assert((await req('POST', '/auth/login', { email: 'alice@example.com', password: 'wrong' })).status === 401, 'wrong password rejected');
  var login = await req('POST', '/auth/login', { email: 'alice@example.com', password: 'hunter2' });
  assert(login.status === 200 && login.json.accessToken, 'login returns a fresh access token');
  console.log('login: ok; wrong password + duplicate email correctly rejected');

  // ---- /me + refresh ----
  assert((await req('GET', '/me')).status === 401, '/me without a token is 401');
  var me = await req('GET', '/me', null, access);
  assert(me.status === 200 && me.json.user.id === userId, '/me returns the signed-in user');
  var refreshed = await req('POST', '/auth/refresh', { refreshToken: refresh });
  assert(refreshed.status === 200 && refreshed.json.accessToken, 'refresh yields a new access token');
  assert((await req('GET', '/me', null, refreshed.json.accessToken)).status === 200, 'the refreshed token works on /me');
  console.log('/me + refresh: ok');

  // ---- profile edit (name + avatar) persists (§8) ----
  var patched = await req('PATCH', '/me', { displayName: 'Ali', avatar: '🌻' }, access);
  assert(patched.status === 200 && patched.json.user.displayName === 'Ali' && patched.json.user.avatar === '🌻', 'profile update returns new name+avatar');
  var me2 = await req('GET', '/me', null, access);
  assert(me2.json.user.displayName === 'Ali' && me2.json.user.avatar === '🌻', 'profile change is persisted');
  assert((await req('PATCH', '/me', { displayName: 'X' })).status === 401, 'profile edit without a token is 401');
  console.log('profile edit: name + avatar saved and read back');

  // ---- presets CRUD ----
  var pc = await req('POST', '/presets', { name: 'Chaos', config: { maxHp: 50 } }, access);
  assert(pc.status === 201 && pc.json.preset.id, 'preset created');
  var pl = await req('GET', '/presets', null, access);
  assert(pl.status === 200 && pl.json.presets.length === 1 && pl.json.presets[0].name === 'Chaos', 'preset listed');
  assert((await req('DELETE', '/presets/' + pc.json.preset.id, null, access)).json.ok === true, 'preset deleted');
  assert((await req('GET', '/presets', null, access)).json.presets.length === 0, 'preset list empty after delete');
  console.log('presets: create/list/delete ok');

  // ---- WS auth stamps the seat's userId, and the finished game is recorded ----
  var a = Client(); await a.open();
  a.send({ t: 'auth', token: access });
  var authed = await a.next('authed');
  assert(authed.user.id === userId, 'WS auth associates the account');
  a.send({ t: 'create_room', mapId: 'small', config: { targetLaps: 1 } });
  var room = await a.next('room');
  assert(room.seats[0].userId === userId, 'created seat carries userId');
  assert(room.seats[0].name === 'Ali', 'seat defaults to the (edited) account display name');
  a.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'easy' } });
  await a.next((m) => m.t === 'room' && m.seats[1].kind === 'ai');
  a.send({ t: 'lobby_set', slot: { ready: true } });
  await a.next((m) => m.t === 'room' && m.seats[0].ready);
  a.send({ t: 'start' });
  var g = (await a.next('state')).game, lastSeq = 0, guard = 0, ended = null;
  while (guard++ < 6000) {
    if (g.winner !== null) break;
    if (g.current === 0 && g.phase !== 'move') { var it = intentFor(g); if (it) a.send({ t: 'intent', a: it.a, tile: it.tile }); }
    var s = await a.next((m) => ((m.t === 'state' || m.t === 'step') && m.seq > lastSeq) || m.t === 'ended', 8000);
    if (s.t === 'ended') { ended = s; break; }
    lastSeq = s.seq; g = s.game;
    if (g.winner !== null) { ended = await a.next('ended', 8000); break; }
  }
  assert(ended, 'the game finished');
  console.log('played a full game vs AI to a winner (slot ' + ended.winnerSlot + ')');

  // give the async match write a tick, then read history
  await new Promise((r) => setTimeout(r, 50));
  var hist = await req('GET', '/matches', null, access);
  assert(hist.status === 200 && hist.json.matches.length === 1, 'the match landed in history (' + hist.json.matches.length + ')');
  var rec = hist.json.matches[0];
  assert(rec.players.some(function (p) { return p.userId === userId; }), 'history record includes the player');
  assert(typeof rec.seed === 'number' && typeof rec.winnerSlot === 'number', 'record has seed + winnerSlot for replay');
  console.log('match history: 1 game recorded (map ' + rec.mapId + ', ' + rec.turns + ' turns, winner slot ' + rec.winnerSlot + ')');

  console.log('AUTH + PERSISTENCE OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
