/*
 * Step 2 acceptance: the online server serves the static client over HTTP and speaks
 * WebSocket on /ws. Boots the real server on an ephemeral port, then checks:
 *   - GET /            -> 200 + the Garden Gauntlet HTML
 *   - GET /health      -> 200 + {ok:true}
 *   - GET /game/engine.js -> 200 (shared code copied by prestart/sync)
 *   - WS  /ws ping     -> pong
 *   - WS  bad frame    -> {t:'error', code:'bad_message'}
 * Run: node server/test/bootstrap.js   (from repo root, after `npm run sync`)
 */
const http = require('http');
const path = require('path');
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

// Boot the server on a random free port.
process.env.PORT = '0';
const app = require('../index.js');
const srv = app.server;

function get(pathname) {
  return new Promise((resolve, reject) => {
    const addr = srv.address();
    http.get({ host: '127.0.0.1', port: addr.port, path: pathname }, (res) => {
      let body = '';
      res.on('data', (d) => body += d);
      res.on('end', () => resolve({ status: res.statusCode, body: body }));
    }).on('error', reject);
  });
}

function wsRoundtrip(sendObj) {
  return new Promise((resolve, reject) => {
    const addr = srv.address();
    const ws = new WebSocket('ws://127.0.0.1:' + addr.port + '/ws');
    const t = setTimeout(() => { ws.close(); reject(new Error('ws timeout')); }, 3000);
    ws.on('open', () => ws.send(JSON.stringify(sendObj)));
    ws.on('message', (raw) => {
      clearTimeout(t); ws.close();
      resolve(JSON.parse(raw.toString()));
    });
    ws.on('error', reject);
  });
}

function ready() {
  return new Promise((resolve) => {
    if (srv.listening) return resolve();
    srv.on('listening', resolve);
  });
}

(async () => {
  await ready();

  const home = await get('/');
  assert(home.status === 200, 'GET / is 200 (got ' + home.status + ')');
  assert(home.body.indexOf('Garden Gauntlet') >= 0, 'GET / returns the game HTML');
  console.log('static: GET / -> 200, serves the client');

  const health = await get('/health');
  assert(health.status === 200, 'GET /health is 200');
  assert(JSON.parse(health.body).ok === true, 'GET /health -> {ok:true}');
  console.log('static: GET /health -> ' + health.body);

  const engine = await get('/game/engine.js');
  assert(engine.status === 200, 'GET /game/engine.js is 200 (shared code is synced)');
  assert(engine.body.indexOf('seedRng') >= 0, '/game/engine.js is the real synced engine');
  console.log('static: GET /game/engine.js -> 200, synced from /shared');

  const pong = await wsRoundtrip({ t: 'ping' });
  assert(pong.t === 'pong', 'WS ping -> pong (got ' + pong.t + ')');
  console.log('ws: ping -> pong');

  const err = await wsRoundtrip({ nope: 1 });
  assert(err.t === 'error' && err.code === 'bad_message', 'WS junk -> bad_message error');
  const err2 = await wsRoundtrip({ t: 'frobnicate' });
  assert(err2.t === 'error' && err2.code === 'not_implemented', 'WS unknown type -> not_implemented');
  console.log('ws: bad frame -> error, unknown type -> not_implemented');

  console.log('SERVER BOOTSTRAP OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + e.message); process.exit(1); });
