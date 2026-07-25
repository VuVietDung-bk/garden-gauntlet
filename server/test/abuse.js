/*
 * 2c-D acceptance (ONLINE_PLAN.md §15.4): anti-abuse rate limiting.
 *   - REST auth brute-force: past the per-IP window, /auth/login returns 429 (and /me,
 *     a non-throttled read path, is unaffected).
 *   - WS intent flood: past the per-connection burst, an 'intent' gets {code:'rate_limited'}
 *     and never reaches the room (a fresh, room-less connection would otherwise get
 *     'not_in_room'); non-intent messages (ping) are not throttled.
 *   - Oversized WS frame is dropped by maxPayload (connection closes, no crash).
 * Run: node server/test/abuse.js   (from repo root, after `npm run sync`)
 */
const http = require('http');
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_RL_AUTH = '5';       // 5 auth attempts per window
process.env.GG_RL_AUTH_MS = '60000';
process.env.GG_RL_WS = '6';         // 6 intent tokens per window
process.env.GG_RL_WS_MS = '60000';  // long window so refill doesn't muddy the burst test
process.env.GG_WS_MAX = '2048';     // tiny frame cap so the oversize test is cheap
const app = require('../index.js');
const srv = app.server;

function req(method, path, body) {
  return new Promise(function (resolve, reject) {
    var data = body ? JSON.stringify(body) : null;
    var headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    var r = http.request({ host: '127.0.0.1', port: srv.address().port, path: path, method: method, headers: headers }, function (res) {
      var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () {
        var j; try { j = b ? JSON.parse(b) : {}; } catch (e) { j = { _raw: b }; }
        resolve({ status: res.statusCode, json: j });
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
    ws: ws,
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout')), t || 4000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}

(async () => {
  await ready();

  // ---- REST auth brute-force -> 429 after the window limit ----
  var statuses = [];
  for (var i = 0; i < 7; i++) {
    var r = await req('POST', '/auth/login', { email: 'nobody@example.com', password: 'wrong' });
    statuses.push(r.status);
  }
  // First 5 are honest 401s (bad creds); the 6th+ are throttled 429s.
  assert(statuses.slice(0, 5).every(function (s) { return s === 401; }), 'first 5 login attempts hit the endpoint (401), got ' + statuses.slice(0, 5));
  assert(statuses[5] === 429 && statuses[6] === 429, 'attempts past the limit are throttled (429), got ' + statuses.slice(5));
  // A non-throttled read path still answers normally (401 for missing token, not 429).
  assert((await req('GET', '/me')).status === 401, '/me is not caught by the auth throttle');
  console.log('REST auth: ' + JSON.stringify(statuses) + ' (5x401 then 429) — /me unaffected');

  // ---- WS intent flood -> rate_limited after the burst ----
  var a = Client(); await a.open();
  // ping is never throttled
  a.send({ t: 'ping' }); await a.next('pong');
  var codes = [];
  for (var k = 0; k < 9; k++) {
    a.send({ t: 'intent', a: 'roll' });
    var e = await a.next('error', 4000);
    codes.push(e.code);
  }
  // 6 tokens: first 6 reach the room (room-less -> not_in_room), the rest are rate_limited.
  var reached = codes.filter(function (c) { return c === 'not_in_room'; }).length;
  var limited = codes.filter(function (c) { return c === 'rate_limited'; }).length;
  assert(reached === 6, 'exactly the 6-token burst reaches the room (got ' + reached + '): ' + JSON.stringify(codes));
  assert(limited === 3, 'intents past the burst are rate_limited (got ' + limited + '): ' + JSON.stringify(codes));
  // ping still works after the intent budget is spent (only intents are throttled)
  a.send({ t: 'ping' }); await a.next('pong');
  console.log('WS intent: ' + JSON.stringify(codes) + ' (6 reach, 3 limited); ping still flows');

  // ---- oversized frame is dropped by maxPayload (no crash) ----
  var b = Client(); await b.open();
  var closed = new Promise(function (res) { b.ws.on('close', function (code) { res(code); }); });
  b.ws.send(JSON.stringify({ t: 'ping', pad: 'x'.repeat(5000) }));  // > GG_WS_MAX (2048)
  var closeCode = await Promise.race([closed, new Promise(function (r) { setTimeout(function () { r('open'); }, 2000); })]);
  assert(closeCode !== 'open', 'an over-limit frame closes the socket (code ' + closeCode + ')');
  // server is still healthy for everyone else
  assert((await req('GET', '/health')).status === 200, 'server survives the oversized frame');
  console.log('WS payload cap: oversized frame closed the socket (code ' + closeCode + '); server healthy');

  console.log('ANTI-ABUSE OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
