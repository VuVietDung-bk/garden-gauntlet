/*
 * Random player order (configurable): with config.randomOrder on, the turn order is shuffled at
 * start. Asserts (1) the seat<->player mapping stays correct after the shuffle (game.players[
 * seat.playerId].name === seat.name for every active seat), and (2) across many starts the player
 * who goes first actually varies (proving it shuffles), while OFF it's always the host.
 * Run: node server/test/randorder.js
 */
const WebSocket = require('ws');
function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_STEP_MS = '2'; process.env.GG_AI_MS = '2';
process.env.GG_RL_WS = '100000'; process.env.GG_RL_AUTH = '100000';
const srv = require('../index.js').server;

function Client() {
  const ws = new WebSocket('ws://127.0.0.1:' + srv.address().port + '/ws'); const inbox = [], waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString());
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(m)) { waiters.splice(i, 1)[0].resolve(m); return; } inbox.push(m); });
  return { ws, close: () => ws.close(),
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => { const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      return new Promise((resolve, reject) => {
        for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
        const to = setTimeout(() => reject(new Error('timeout')), t || 4000);
        waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } }); }); } };
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }

// One start: host 'Chili' + 2 AI, randomOrder as given. Returns { firstName, mappingOk }.
async function oneStart(randomOrder) {
  const h = Client(); await h.open();
  h.send({ t: 'create_room', name: 'Chili' });
  let room = await h.next('room');
  const code = room.code;
  h.send({ t: 'lobby_config', config: { targetLaps: 1, randomOrder: randomOrder } });
  await h.next('room');
  h.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'easy' } });
  await h.next((m) => m.t === 'room' && m.seats[1].kind === 'ai');
  h.send({ t: 'lobby_set', targetSlot: 2, seatKind: 'ai', slot: { aiLevel: 'easy' } });
  await h.next((m) => m.t === 'room' && m.seats[2].kind === 'ai');
  h.send({ t: 'lobby_set', slot: { ready: true } });
  await h.next((m) => m.t === 'room' && m.seats[0].ready);
  h.send({ t: 'start' });
  const roomAfter = await h.next((m) => m.t === 'room' && m.status === 'playing');
  const st = await h.next('state');
  const players = st.game.players;
  // mapping: every active seat's playerId points at the player with the same name
  const active = roomAfter.seats.filter((s) => s.playerId != null);
  const mappingOk = active.every((s) => players[s.playerId] && players[s.playerId].name === s.name);
  h.close();
  return { firstName: players[0].name, mappingOk: mappingOk };
}

(async () => {
  await ready();

  // OFF: host always goes first, mapping correct
  for (let i = 0; i < 4; i++) {
    const r = await oneStart(false);
    assert(r.mappingOk, 'randomOrder OFF: seat<->player mapping correct');
    assert(r.firstName === 'Chili', 'randomOrder OFF: host (Chili) always goes first (got ' + r.firstName + ')');
  }
  console.log('OFF: host always first, mapping correct (4 runs)');

  // ON: mapping still correct every time; first player varies across runs
  const firsts = {};
  for (let i = 0; i < 16; i++) {
    const r = await oneStart(true);
    assert(r.mappingOk, 'randomOrder ON: seat<->player mapping still correct after shuffle');
    firsts[r.firstName] = (firsts[r.firstName] || 0) + 1;
  }
  const distinct = Object.keys(firsts).length;
  console.log('ON: first-player distribution over 16 runs:', JSON.stringify(firsts));
  assert(distinct >= 2, 'randomOrder ON: the first player varies across runs (saw ' + distinct + ' distinct)');
  console.log('ON: order is shuffled and mapping stays correct');

  console.log('RANDOM ORDER OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
