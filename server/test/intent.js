/*
 * Step 4 acceptance: intent -> engine routing, turn validation, and state broadcast.
 * Boots the server, starts a 2-human game, then checks:
 *   - only the current player's intents are accepted (others -> not_your_turn)
 *   - an illegal action (build during the roll phase) -> rejected, no broadcast
 *   - a valid roll advances state and bumps seq; both clients receive it
 *   - a full game played entirely through intents reaches a winner and an {t:'ended'}
 * The test uses the shared AI only to *pick* actions; every action still goes over the wire
 * as an intent and is applied by the server's authoritative engine.
 * Run: node server/test/intent.js   (from repo root, after `npm run sync`)
 */
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '8';   // fast walk pump for tests
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';  // don't rate-limit the test's intent burst
const app = require('../index.js');
const srv = app.server;
const AI = require('../../shared/ai.js');

function Client() {
  const addr = srv.address();
  const ws = new WebSocket('ws://127.0.0.1:' + addr.port + '/ws');
  const inbox = [], waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    // If a waiter matches, hand it straight over (do NOT also buffer, or it re-matches later).
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(msg)) { waiters.splice(i, 1)[0].resolve(msg); return; }
    inbox.push(msg);
  });
  return {
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (obj) => ws.send(JSON.stringify(obj)),
    next: (pred, timeout) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout')), timeout || 3000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }

function toIntent(act) {
  switch (act.type) {
    case 'roll': return { a: 'roll' };
    case 'reroll': return { a: 'reroll' };
    case 'move': return { a: 'move' };
    case 'fork': return { a: 'advance', tile: act.tileId };
    case 'build': return { a: 'build', plotId: act.plotId, typeId: act.typeId, facing: act.facing };
    case 'useItem': return { a: 'useItem', itemId: act.itemId, target: act.target };
    case 'fireSniper': return { a: 'fireSniper', fortressId: act.fortressId, targetPlayerId: act.targetPlayerId };
    case 'buyShop': return { a: 'buyShop' };
    case 'buyItem': return { a: 'buyItem', itemId: act.itemId };
    case 'buyShovel': return { a: 'buyShovel' };
    default: return { a: 'endTurn' };
  }
}

(async () => {
  await ready();

  const a = Client(); await a.open();
  a.send({ t: 'create_room', name: 'A', mapId: 'small', config: { targetLaps: 2 } });
  const r = await a.next('room');
  const b = Client(); await b.open();
  b.send({ t: 'join_room', code: r.code, name: 'B' });
  await b.next('room');
  a.send({ t: 'lobby_set', slot: { ready: true } });
  b.send({ t: 'lobby_set', slot: { ready: true } });
  await a.next((m) => m.t === 'room' && m.seats[0].ready && m.seats[1].ready);
  a.send({ t: 'start' });
  let st = await a.next('state');
  await b.next('state');
  let g = st.game;
  assert(g.players.length === 2 && g.current === 0, 'game started, player 0 to act');
  console.log('start: 2-player game, seq=' + st.seq + ', current=0, phase=' + g.phase);

  // ---- turn validation: B is not current ----
  b.send({ t: 'intent', a: 'roll' });
  const notTurn = await b.next('error');
  assert(notTurn.code === 'not_your_turn', 'B cannot act on A\'s turn (got ' + notTurn.code + ')');
  console.log('guard: off-turn intent -> ' + notTurn.code);

  // ---- illegal action: build during the roll phase ----
  a.send({ t: 'intent', a: 'build', plotId: 'nope', typeId: 'peashooter', facing: 'N' });
  const bad = await a.next('error');
  assert(bad.code === 'rejected', 'illegal build during roll phase -> rejected (got ' + bad.code + ')');
  console.log('guard: illegal action -> ' + bad.code + ' (engine returned unchanged state)');

  // ---- a valid roll advances state + bumps seq, both clients see it ----
  a.send({ t: 'intent', a: 'roll' });
  const rolled = await a.next('state');
  assert(rolled.seq === st.seq + 1, 'seq bumped on a real change (' + st.seq + ' -> ' + rolled.seq + ')');
  assert(rolled.game.phase === 'rolled' && rolled.game.dice >= 1, 'A rolled; dice=' + rolled.game.dice);
  const bSaw = await b.next((m) => m.t === 'state' && m.seq === rolled.seq);
  assert(bSaw.game.dice === rolled.game.dice, 'B received the same authoritative dice');
  console.log('roll: dice=' + rolled.game.dice + ', seq=' + rolled.seq + ', mirrored to B');
  a.send({ t: 'intent', a: 'roll' });
  const duplicate = await a.next('error');
  assert(duplicate.code === 'rejected', 'A cannot roll again before moving');
  g = rolled.game;

  // ---- play the whole game through intents until someone wins ----
  // Every client receives every broadcast, so we read the authoritative timeline from ONE
  // observer (a) by strictly-increasing seq; intents are still sent from the current seat.
  const clients = [a, b];
  const nextFrame = () => a.next((m) => ((m.t === 'state' || m.t === 'step') && m.seq > lastSeq) || m.t === 'ended', 8000);
  let ended = null, iters = 0, lastSeq = rolled.seq;
  while (!ended && iters++ < 40000) {
    if (g.phase === 'move') {
      // The SERVER auto-advances the walk (§6); we just observe the next frame.
      const s = await nextFrame();
      if (s.t === 'ended') { ended = s; break; }
      lastSeq = s.seq; g = s.game;
      if (g.winner !== null) { ended = await a.next('ended', 8000); break; }
      continue;
    }
    const cli = clients[g.current];
    const intent = g.phase === 'fork' ? { a: 'advance', tile: g.pending.forkOptions[0] } : toIntent(AI.decide(g));
    cli.send({ t: 'intent', a: intent.a, tile: intent.tile, plotId: intent.plotId, typeId: intent.typeId,
      facing: intent.facing, itemId: intent.itemId, target: intent.target,
      fortressId: intent.fortressId, targetPlayerId: intent.targetPlayerId });
    const s = await nextFrame();
    if (s.t === 'ended') { ended = s; break; }
    lastSeq = s.seq; g = s.game;
    if (g.winner !== null) { ended = await a.next('ended', 8000); break; }
  }
  assert(ended, 'the game reached a winner via intents (iters=' + iters + ')');
  assert(typeof ended.winnerSlot === 'number', 'ended message carries winnerSlot=' + ended.winnerSlot);
  console.log('full game: winner slot=' + ended.winnerSlot + ' after ' + iters + ' intents, turn=' + g.turn);

  // ---- intents are rejected once the game has ended ----
  a.send({ t: 'intent', a: 'roll' });
  const afterEnd = await a.next('error');
  assert(afterEnd.code === 'not_playing', 'no intents accepted after the game ends (got ' + afterEnd.code + ')');
  console.log('guard: post-game intent -> ' + afterEnd.code);

  console.log('INTENT ROUTING OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
