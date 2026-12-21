/*
 * Game modes (2v2 + Survival) at the server boundary:
 *   - 2v2 requires EXACTLY 4 players — start is refused ('need_four') with fewer, accepted with 4.
 *   - the chosen gameMode threads through into room.game, and 2v2 assigns teams 1+4 vs 2+3
 *     (game.players ids {0,3} = team 0, {1,2} = team 1) in fixed slot order (no shuffle).
 *   - survival starts with 2+ players and every player begins alive.
 * Run: node server/test/modes.js
 */
const WebSocket = require('ws');
function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
const D = require('../../shared/data');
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

// Host 'Chili' + `aiCount` AI seats, with the given config; readies up and tries to start.
// Returns { started, state, roomAfter } — state/roomAfter only when the start succeeds.
async function tryStart(config, aiCount) {
  const h = Client(); await h.open();
  h.send({ t: 'create_room', name: 'Chili' }); let room = await h.next('room'); const code = room.code;
  h.send({ t: 'lobby_config', config: config }); await h.next('room');
  for (let i = 1; i <= aiCount; i++) {
    const aiLevel = i % 2 ? 'easy' : 'medium';
    h.send({ t: 'lobby_set', targetSlot: i, seatKind: 'ai', aiLevelVersion: D.AI_LEVEL_VERSION, clientAiLevelVersion: D.AI_LEVEL_VERSION, slot: { aiLevel } });
    await h.next((m) => m.t === 'room' && m.seats[i].kind === 'ai');
  }
  h.send({ t: 'lobby_set', slot: { ready: true } }); await h.next((m) => m.t === 'room' && m.seats[0].ready);
  h.send({ t: 'start' });
  const res = await h.next((m) => (m.t === 'room' && m.status === 'playing') || m.t === 'error');
  if (res.t === 'error') { h.close(); return { started: false, code: res.code }; }
  const st = await h.next('state');
  h.close();
  return { started: true, state: st.game, roomAfter: res };
}

(async () => {
  await ready();

  // --- 2v2 needs exactly 4 ---
  const three = await tryStart({ targetLaps: 1, gameMode: '2v2' }, 2);   // host + 2 AI = 3 active
  assert(!three.started && three.code === 'need_four', '2v2 with 3 players is refused (need_four), got ' + JSON.stringify(three));
  console.log('2v2: start refused with 3 players (need_four)');

  const four = await tryStart({ targetLaps: 1, gameMode: '2v2' }, 3);    // host + 3 AI = 4 active
  assert(four.started, '2v2 with 4 players starts');
  assert(four.state.gameMode === '2v2', 'gameMode threads through to room.game (2v2)');
  const P = four.state.players;
  assert(P.length === 4, '2v2 has 4 players');
  assert(P[0].team === 0 && P[3].team === 0, '2v2 teams: ids 0 & 3 are Team A');
  assert(P[1].team === 1 && P[2].team === 1, '2v2 teams: ids 1 & 2 are Team B');
  // fixed slot order: host (Chili) is player 0
  assert(P[0].name === 'Chili', '2v2 plays in fixed slot order (host is player 0)');
  assert(P[1].aiLevel === 'easy' && P[2].aiLevel === 'medium' && P[3].aiLevel === 'easy', '2v2 preserves the configured AI levels');
  console.log('2v2: starts with 4, gameMode + teams (1+4 vs 2+3) correct');

  // --- survival ---
  const sv = await tryStart({ targetLaps: 2, gameMode: 'survival' }, 1);  // host + 1 AI = 2 active
  assert(sv.started, 'survival starts with 2 players');
  assert(sv.state.gameMode === 'survival', 'gameMode threads through to room.game (survival)');
  assert(sv.state.players.every((p) => p.alive === true), 'survival: everyone starts alive');
  console.log('survival: starts with 2, gameMode set, all alive');

  // --- race unaffected ---
  const race = await tryStart({ targetLaps: 1, gameMode: 'race' }, 1);
  assert(race.started && race.state.gameMode === 'race', 'race still starts normally');
  console.log('race: unaffected');

  // --- host reorders players (swap turn positions) ---
  {
    const h = Client(); await h.open();
    h.send({ t: 'create_room', name: 'Alice' }); let room = await h.next('room'); const code = room.code;
    const g = Client(); await g.open(); g.send({ t: 'join_room', code, name: 'Bob' });
    await g.next('room'); await h.next((m) => m.t === 'room' && m.seats[1].kind === 'human');
    // before: seat 0 = Alice, seat 1 = Bob
    assert(room.seats[0].name === 'Alice', 'seat 0 is Alice');
    // a non-host cannot reorder
    g.send({ t: 'reorder', fromSlot: 0, toSlot: 1 });
    assert((await g.next('error')).code === 'not_host', 'non-host cannot reorder');
    // host swaps seats 0 and 1
    h.send({ t: 'reorder', fromSlot: 0, toSlot: 1 });
    const after = await h.next((m) => m.t === 'room' && m.seats[0].name === 'Bob');
    assert(after.seats[0].name === 'Bob' && after.seats[0].kind === 'human', 'seat 0 is now Bob');
    assert(after.seats[1].name === 'Alice', 'seat 1 is now Alice');
    // colours stayed pinned to the slots (Bob took slot 0's colour)
    assert(after.seats[0].color === room.seats[0].color, 'slot 0 keeps its palette colour after the swap');
    // Alice (host) is still the host after moving to slot 1
    assert(after.hostSlot === 1, 'host follows the moved player (now slot 1)');
    // both can still ready up and start (turn order now Bob, Alice)
    h.send({ t: 'lobby_config', config: { targetLaps: 1 } }); await h.next('room');
    g.send({ t: 'lobby_set', slot: { ready: true } }); await h.next((m) => m.t === 'room' && m.seats[0].ready);
    h.send({ t: 'lobby_set', slot: { ready: true } }); await h.next((m) => m.t === 'room' && m.seats[1].ready);
    h.send({ t: 'start' });
    const rp = await h.next((m) => m.t === 'room' && m.status === 'playing');
    const st = await h.next('state');
    assert(st.game.players[0].name === 'Bob', 'reordered turn order: Bob plays first');
    assert(st.game.players[1].name === 'Alice', 'reordered turn order: Alice second');
    h.close(); g.close();
    console.log('reorder: host swaps positions; colours pinned to slots; turn order follows');
  }

  console.log('MODES OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
