/*
 * Step 5 acceptance: SERVER-driven step animation (§6). The client sends one 'move' intent and
 * the server pumps the walk one tile at a time, broadcasting {t:'step'} per tile, until it hits
 * a fork (pause for the choice) or the action phase. Checks:
 *   - after 'move', the server emits a run of 'step' frames on its own (client sends nothing)
 *   - a fork-free move produces exactly `dice` step frames and lands in the action phase
 *   - if a fork is reached, the pump pauses in phase 'fork' and an 'advance' choice resumes it
 *   - an intent sent while the board is moving is rejected with {code:'busy'}
 * Run: node server/test/movement.js   (from repo root, after `npm run sync`)
 */
const WebSocket = require('ws');
const RoomManager = require('../rooms.js');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '25';   // visible but quick
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';   // don't rate-limit the test's intent burst
RoomManager.prototype.newSeed = () => 2;                 // Twin Groves reaches a fork and a rooted turn
const app = require('../index.js');
const srv = app.server;

function Client() {
  const ws = new WebSocket('ws://127.0.0.1:' + srv.address().port + '/ws');
  const inbox = [], waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(msg)) { waiters.splice(i, 1)[0].resolve(msg); return; }
    inbox.push(msg);
  });
  return {
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (obj) => ws.send(JSON.stringify(obj)),
    next: (pred, timeout) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout')), timeout || 4000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }

(async () => {
  await ready();

  const a = Client(); await a.open();
  a.send({ t: 'create_room', name: 'A', mapId: 'medium', config: { targetLaps: 3 } });
  const r = await a.next('room');
  const b = Client(); await b.open();
  b.send({ t: 'join_room', code: r.code, name: 'B' });
  await b.next('room');
  a.send({ t: 'lobby_set', slot: { ready: true } });
  b.send({ t: 'lobby_set', slot: { ready: true } });
  await a.next((m) => m.t === 'room' && m.seats[0].ready && m.seats[1].ready);
  a.send({ t: 'start' });
  let g = (await a.next('state')).game;
  let lastSeq = 0;

  // The seeded turns cover an ordinary walk, a fork pause, and a rooted walk.
  let sawStepRun = false, sawBusy = false, sawFork = false, forkResumed = false, sawRooted = false;
  const clients = [a, b];

  for (let turn = 0; turn < 18 && g.winner === null; turn++) {
    // roll
    const cur = clients[g.current];
    cur.send({ t: 'intent', a: 'roll' });
    let f = await a.next((m) => (m.t === 'state' && m.seq > lastSeq), 4000);
    lastSeq = f.seq; g = f.game;
    const dice = g.dice;

    // move — and IMMEDIATELY probe that the board is 'busy' while it walks
    cur.send({ t: 'intent', a: 'move' });
    cur.send({ t: 'intent', a: 'roll' });                // should bounce even if a rooted walk ends immediately
    const moveState = await a.next((m) => m.t === 'state' && m.seq > lastSeq, 4000);
    assert(moveState.game.phase === 'move' || moveState.game.phase === 'action',
      'move accepted (phase ' + moveState.game.phase + ')');
    lastSeq = moveState.seq; g = moveState.game;
    // effective steps after slow/root/haste/extramove — this is what the server will walk
    const expected = g.pending ? g.pending.stepsLeft : 0;
    const repeat = await cur.next('error', 4000);
    const expectedError = g.phase === 'move' ? 'busy' : 'rejected';
    assert(repeat.code === expectedError, 'a stale roll reports ' + expectedError + ' (got ' + repeat.code + ')');
    if (expectedError === 'busy') sawBusy = true;
    if (expected === 0 && expectedError === 'rejected') sawRooted = true;

    // collect the server-driven step frames (we send NOTHING)
    let steps = 0, hitFork = false;
    while (g.phase === 'move') {
      const s = await a.next((m) => (m.t === 'step' || m.t === 'state') && m.seq > lastSeq, 4000);
      assert(s.t === 'step', 'walking frames are broadcast as {t:step} (got ' + s.t + ')');
      steps++; lastSeq = s.seq; g = s.game;
    }
    if (steps > 0) sawStepRun = true;

    if (g.phase === 'fork') {
      sawFork = true; hitFork = true;
      assert(steps >= 1 && steps <= expected, 'a fork pauses mid-walk (' + steps + ' of ' + expected + ' effective steps)');
      // resume by choosing a lane; the server keeps walking
      cur.send({ t: 'intent', a: 'advance', tile: g.pending.forkOptions[0] });
      const after = await a.next((m) => (m.t === 'state' || m.t === 'step') && m.seq > lastSeq, 4000);
      lastSeq = after.seq; g = after.game;
      forkResumed = true;
      while (g.phase === 'move') {                         // walk out the rest
        const s = await a.next((m) => (m.t === 'step' || m.t === 'state') && m.seq > lastSeq, 4000);
        lastSeq = s.seq; g = s.game;
      }
      while (g.phase === 'fork') {                         // (rare) another fork; just take lane 0
        cur.send({ t: 'intent', a: 'advance', tile: g.pending.forkOptions[0] });
        const s = await a.next((m) => (m.t === 'state' || m.t === 'step') && m.seq > lastSeq, 4000);
        lastSeq = s.seq; g = s.game;
        while (g.phase === 'move') { const z = await a.next((m) => (m.t === 'step' || m.t === 'state') && m.seq > lastSeq, 4000); lastSeq = z.seq; g = z.game; }
      }
    } else if (!hitFork) {
      assert(steps === expected, 'a fork-free move walks exactly its effective steps (' + steps + ' vs ' + expected + ')');
    }
    console.log('turn ' + turn + ' (P' + moveState.game.current + '): dice=' + dice + ', effective=' + expected + ', server walked ' + steps + ' step(s)' + (hitFork ? ' then a fork' : ''));

    if (g.winner !== null) break;
    // finish the turn (skip building etc. — just end it)
    clients[g.current].send({ t: 'intent', a: 'endTurn' });
    const e = await a.next((m) => (m.t === 'state' && m.seq > lastSeq) || m.t === 'ended', 4000);
    if (e.t === 'ended') break;
    lastSeq = e.seq; g = e.game;
  }

  assert(sawStepRun, 'the server emitted step frames on its own');
  assert(sawBusy, 'the busy guard fired during a walk');
  assert(sawFork && forkResumed, 'a fork was resumed by an advance choice');
  assert(sawRooted, 'a zero-step walk rejected the stale roll');
  console.log('summary: server-driven stepping, busy guard, fork pause+resume, and rooted walk OK');

  console.log('MOVEMENT PUMP OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
