/*
 * 2c-B acceptance (ONLINE_PLAN.md §15.2): spectators.
 *   - spectate a lobby -> refused (not_watchable); spectate a playing room -> room + state.
 *   - the spectator count appears in the room view for the players.
 *   - a spectator receives the same state/step broadcasts the players get.
 *   - a spectator cannot act (an intent is refused).
 *   - unspectate drops the viewer (count falls); host can disable spectators (spectate_disabled).
 * Run: node server/test/spectate.js   (from repo root, after `npm run sync`)
 */
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '10';
process.env.GG_AI_MS = process.env.GG_AI_MS || '10';
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';
const app = require('../index.js');
const srv = app.server;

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
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }

// Host a 1-human + 1-AI game and return {host, code} with the game already playing.
async function hostGame(opts) {
  opts = opts || {};
  const h = Client(); await h.open();
  h.send({ t: 'create_room', name: 'Host', mapId: 'small', config: { targetLaps: 3 } });
  const room = await h.next('room');
  if (opts.noSpectators) { h.send({ t: 'lobby_config', allowSpectators: false }); await h.next((m) => m.t === 'room' && m.allowSpectators === false); }
  h.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'easy' } });
  await h.next((m) => m.t === 'room' && m.seats[1].kind === 'ai');
  h.send({ t: 'lobby_set', slot: { ready: true } });
  await h.next((m) => m.t === 'room' && m.seats[0].ready);
  h.send({ t: 'start' });
  await h.next('state');
  return { host: h, code: room.code };
}

(async () => {
  await ready();

  // ---- spectating a lobby is refused ----
  const l = Client(); await l.open();
  l.send({ t: 'create_room', name: 'L', mapId: 'small' });
  const lobbyRoom = await l.next('room');
  const s0 = Client(); await s0.open();
  s0.send({ t: 'spectate', code: lobbyRoom.code });
  const e0 = await s0.next('error');
  assert(e0.code === 'not_watchable', 'spectating a lobby is refused (got ' + e0.code + ')');
  console.log('lobby: spectate refused (' + e0.code + ')');

  // ---- spectate a playing room ----
  const g = await hostGame();
  const s = Client(); await s.open();
  s.send({ t: 'spectate', code: g.code });
  const sRoom = await s.next('room');
  assert(sRoom.status === 'playing' && sRoom.youSlot == null, 'spectator gets a playing room with no seat');
  assert(sRoom.spectators === 1, 'room view reports 1 spectator (got ' + sRoom.spectators + ')');
  const sState = await s.next('state');
  assert(sState.game && typeof sState.seq === 'number', 'spectator receives the current game state');
  // the host also sees the spectator count go up
  const hCount = await g.host.next((m) => m.t === 'room' && m.spectators === 1);
  assert(hCount.spectators === 1, 'host sees the spectator count');
  console.log('playing: spectator attached, sees state; host sees spectators=1');

  // ---- spectator cannot act ----
  s.send({ t: 'intent', a: 'roll' });
  const sErr = await s.next('error');
  assert(sErr.code === 'not_in_room' || sErr.code === 'no_seat', 'a spectator intent is refused (got ' + sErr.code + ')');
  console.log('spectator intent refused (' + sErr.code + ')');

  // ---- spectator sees the same broadcasts as the host (drive host's turn) ----
  let seq = sState.seq;
  g.host.send({ t: 'intent', a: 'roll' });
  const roll = await s.next((m) => (m.t === 'state' || m.t === 'step') && m.seq > seq, 4000);
  seq = roll.seq;
  g.host.send({ t: 'intent', a: 'move' });
  const walked = await s.next((m) => (m.t === 'state' || m.t === 'step') && m.seq > seq, 4000);
  assert(walked.seq > seq, 'spectator receives live state/step as the host plays');
  console.log('spectator received live frames as the host played (seq ' + sState.seq + ' -> ' + walked.seq + ')');

  // ---- unspectate: the count falls ----
  s.send({ t: 'unspectate' });
  const hDrop = await g.host.next((m) => m.t === 'room' && m.spectators === 0, 4000);
  assert(hDrop.spectators === 0, 'unspectate drops the viewer count');
  console.log('unspectate: host sees spectators=0');

  // ---- host disabled spectators ----
  const g2 = await hostGame({ noSpectators: true });
  const s2 = Client(); await s2.open();
  s2.send({ t: 'spectate', code: g2.code });
  const e2 = await s2.next('error');
  assert(e2.code === 'spectate_disabled', 'spectate refused when the host turned it off (got ' + e2.code + ')');
  console.log('host disabled spectators: spectate refused (' + e2.code + ')');

  console.log('SPECTATOR OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
