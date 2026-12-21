/*
 * 2c-A acceptance (ONLINE_PLAN.md §15.1): custom maps + public sharing.
 *   - POST /maps validates: a good map -> 201; a broken map -> 400 bad_map.
 *   - GET /maps returns {mine, public}; a public map is visible to a different user, a private
 *     one is not; only the owner can PATCH/DELETE.
 *   - a host can create a room, switch to a custom map (custom:<id>) via lobby_config, and start
 *     a game on it (roomView carries mapName; the state's map matches the custom board).
 *   - public presets: POST isPublic + GET ?scope=public.
 * Run: node server/test/maps.js   (from repo root, after `npm run sync`)
 */
const http = require('http');
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '5';
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';
process.env.GG_RL_AUTH = process.env.GG_RL_AUTH || '100000';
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
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout waiting for ' + (typeof pred === 'string' ? pred : 'pred'))), t || 4000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}

// A tiny but valid map: a closed square loop with a start + one checkpoint.
function goodMap(name) {
  return {
    id: 'draft', name: name || 'Test Loop', blurb: 'a square', requireCheckpoints: true,
    start: [0, 0], checkpoints: [[3, 3]],
    paths: [{ closed: true, waypoints: [[0, 0], [3, 0], [3, 3], [0, 3]] }]
  };
}

(async () => {
  await ready();

  var A = await req('POST', '/auth/register', { email: 'mapper@example.com', password: 'hunter2', displayName: 'Mapper' });
  var B = await req('POST', '/auth/register', { email: 'other@example.com', password: 'hunter2', displayName: 'Other' });
  var ta = A.json.accessToken, tb = B.json.accessToken;

  // ---- validation ----
  var bad = await req('POST', '/maps', { name: 'Broken', json: { name: 'Broken', start: [0, 0], paths: [{ waypoints: [[0, 0], [3, 3]] }] } }, ta);
  assert(bad.status === 400 && bad.json.error === 'bad_map', 'a diagonal (non-axis) path is rejected (got ' + bad.status + ' ' + JSON.stringify(bad.json) + ')');
  console.log('validation: diagonal map rejected (' + bad.json.msg + ')');

  // ---- create (private) + create (public) ----
  var priv = await req('POST', '/maps', { name: 'Secret Garden', json: goodMap('Secret Garden') }, ta);
  assert(priv.status === 201 && priv.json.map.id, 'a valid map is created');
  var pub = await req('POST', '/maps', { name: 'Shared Meadow', json: goodMap('Shared Meadow'), isPublic: true }, ta);
  assert(pub.status === 201 && pub.json.map.isPublic === true, 'a public map is created');
  console.log('created private + public maps');

  // ---- listing + access ----
  var listA = await req('GET', '/maps', null, ta);
  assert(listA.json.mine.length === 2, 'owner sees both of their maps (' + listA.json.mine.length + ')');
  var listB = await req('GET', '/maps', null, tb);
  assert(listB.json.mine.length === 0, "another user sees none of the owner's private maps in mine");
  assert(listB.json.public.length === 1 && listB.json.public[0].name === 'Shared Meadow', 'the public map is visible to everyone');
  assert(!listB.json.public.some(function (m) { return m.name === 'Secret Garden'; }), 'the private map is NOT public');
  console.log('listing: owner sees 2; other user sees 0 mine + 1 public');

  // other user can GET the public map by id but not the private one
  assert((await req('GET', '/maps/' + pub.json.map.id, null, tb)).status === 200, 'public map fetchable by id by anyone');
  assert((await req('GET', '/maps/' + priv.json.map.id, null, tb)).status === 404, 'private map not fetchable by a stranger');
  // and cannot edit/delete someone else's map
  assert((await req('PATCH', '/maps/' + pub.json.map.id, { name: 'Hijack' }, tb)).status === 404, 'non-owner cannot edit');
  assert((await req('DELETE', '/maps/' + pub.json.map.id, null, tb)).status === 404, 'non-owner cannot delete');
  console.log('access control: stranger can read public, cannot read private, cannot edit/delete');

  // owner edits (rename + make private map public)
  var ed = await req('PATCH', '/maps/' + priv.json.map.id, { name: 'Now Public', isPublic: true }, ta);
  assert(ed.status === 200 && ed.json.map.name === 'Now Public' && ed.json.map.isPublic === true, 'owner edit applies');
  console.log('owner edit: rename + publish ok');

  // ---- play a game on a custom map ----
  var h = Client(); await h.open();
  h.send({ t: 'auth', token: ta }); await h.next('authed');
  h.send({ t: 'create_room', mapId: 'small', config: { targetLaps: 1 } });
  var room = await h.next('room');
  h.send({ t: 'lobby_config', mapId: 'custom:' + pub.json.map.id });
  var switched = await h.next(function (m) { return m.t === 'room' && m.mapId === 'custom:' + pub.json.map.id; });
  assert(switched.mapName === 'Shared Meadow', 'roomView carries the custom map name (' + switched.mapName + ')');
  h.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'easy' } });
  await h.next((m) => m.t === 'room' && m.seats[1].kind === 'ai');
  h.send({ t: 'lobby_set', slot: { ready: true } });
  await h.next((m) => m.t === 'room' && m.seats[0].ready);
  h.send({ t: 'start' });
  var st = await h.next('state');
  assert(st.game.map && st.game.map.name === 'Shared Meadow', 'the game runs on the custom board');
  assert(st.game.map.tiles.length >= 2, 'custom board has tiles (' + st.game.map.tiles.length + ')');
  console.log('play: started a game on custom map "' + st.game.map.name + '" (' + st.game.map.tiles.length + ' tiles)');

  // a map the stranger does NOT own and is private -> refused
  var priv2 = await req('POST', '/maps', { name: 'Locked', json: goodMap('Locked') }, ta);   // A's private map
  var privateHost = Client(); await privateHost.open();
  privateHost.send({ t: 'auth', token: ta }); await privateHost.next('authed');
  privateHost.send({ t: 'create_room', mapId: 'small' }); await privateHost.next('room');
  privateHost.send({ t: 'lobby_config', mapId: 'custom:' + priv2.json.map.id });
  await privateHost.next((m) => m.t === 'room' && m.mapId === 'custom:' + priv2.json.map.id);
  var h2 = Client(); await h2.open();
  h2.send({ t: 'auth', token: tb }); await h2.next('authed');   // B, not the owner
  h2.send({ t: 'create_room', mapId: 'small' }); await h2.next('room');
  h2.send({ t: 'lobby_config', mapId: 'custom:' + priv2.json.map.id });
  var e2 = await h2.next('error');
  assert(e2.code === 'bad_map', "a stranger cannot use someone's private map (got " + e2.code + ')');
  console.log('play: private map refused to a non-owner (' + e2.code + ')');

  // ---- uploaded (inline) map: lobby_config { mapJson } — no account save (§15.1) ----
  var hu = Client(); await hu.open();
  hu.send({ t: 'auth', token: tb }); await hu.next('authed');
  hu.send({ t: 'create_room', mapId: 'small' }); var ru = await hu.next('room');
  hu.send({ t: 'lobby_config', mapJson: { name: 'Bad', start: [0, 0], paths: [{ waypoints: [[0, 0], [3, 3]] }] } });
  var ue = await hu.next('error');
  assert(ue.code === 'bad_map', 'an invalid uploaded map is rejected (got ' + ue.code + ')');
  hu.send({ t: 'lobby_config', mapJson: goodMap('Inline Map') });
  var ur = await hu.next(function (m) { return m.t === 'room' && m.mapId && m.mapId.indexOf('upload:') === 0; });
  assert(ur.mapName === 'Inline Map', 'uploaded map is used for the room (' + ur.mapName + ')');
  console.log('upload: inline map validated + used (bad rejected, good applied as ' + ur.mapId + ')');

  h2.send({ t: 'lobby_config', mapId: ur.mapId });
  assert((await h2.next('error')).code === 'bad_map', 'a room cannot select another room’s uploaded map');
  console.log('scope: cached private map and another room’s upload remain unavailable');

  // ---- public presets ----
  var pp = await req('POST', '/presets', { name: 'Blitz', config: { maxHp: 30 }, isPublic: true }, ta);
  assert(pp.status === 201 && pp.json.preset.isPublic === true, 'public preset created');
  var pubP = await req('GET', '/presets?scope=public', null, tb);
  assert(pubP.status === 200 && pubP.json.presets.some(function (p) { return p.name === 'Blitz'; }), 'public preset visible to another user');
  console.log('presets: public preset shared and visible');

  console.log('CUSTOM MAPS + SHARING OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
