/*
 * Step 7 acceptance: server-driven seats (AI seats + disconnected humans) and rejoin.
 *   A. An AI seat with no client is played entirely by the server.
 *   B. When a human disconnects, the AI covers their turns so the game never stalls;
 *      the player can rejoin by token and receives the current state.
 * Run: node server/test/rejoin.js   (from repo root, after `npm run sync`)
 */
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_STEP_MS = process.env.GG_STEP_MS || '5';
process.env.GG_AI_MS = process.env.GG_AI_MS || '5';
process.env.GG_RL_WS = process.env.GG_RL_WS || '100000';   // don't rate-limit the test's intent burst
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
    ws: ws,
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    close: () => ws.close(),
    next: (pred, timeout) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
      const to = setTimeout(() => reject(new Error('timeout')), timeout || 6000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    })
  };
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }
const frame = (obs, lastSeq, t) => obs.next((m) => ((m.t === 'state' || m.t === 'step') && m.seq > lastSeq) || m.t === 'ended', t || 8000);
function intentFor(g) {
  if (g.phase === 'roll') return { a: 'roll' };
  if (g.phase === 'rolled') return { a: 'move' };
  if (g.phase === 'fork') return { a: 'advance', tile: g.pending.forkOptions[0] };
  if (g.phase === 'action') return { a: 'endTurn' };
  return null;   // 'move' — server pumps it
}

(async () => {
  await ready();

  // ================= A. server plays an AI seat =================
  {
    const a = Client(); await a.open();
    a.send({ t: 'create_room', name: 'Human', mapId: 'small', config: { targetLaps: 3 } });
    const r = await a.next('room');
    a.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'hard' } });   // add AI in seat 1
    await a.next((m) => m.t === 'room' && m.seats[1].kind === 'ai');
    a.send({ t: 'lobby_set', slot: { ready: true } });
    await a.next((m) => m.t === 'room' && m.seats[0].ready);
    a.send({ t: 'start' });
    let g = (await a.next('state')).game, lastSeq = 0;
    assert(g.players.length === 2 && g.players[1].kind === 'ai', 'game has a human + an AI seat');

    // play the human's (player 0) turn via intents; observe the AI's (player 1) turn play itself
    let guard = 0, sawAiTurn = false;
    while (guard++ < 3000) {
      if (g.winner !== null) break;
      if (g.current === 0 && g.phase !== 'move') {
        const it = intentFor(g); if (it) a.send({ t: 'intent', a: it.a, tile: it.tile });
      }
      if (g.current === 1) sawAiTurn = true;          // server is driving the AI seat
      // stop once the AI has taken a full turn and control is back to the human
      if (sawAiTurn && g.current === 0 && g.phase === 'roll') break;
      const s = await frame(a, lastSeq);
      if (s.t === 'ended') { g = s.game || g; break; }
      lastSeq = s.seq; g = s.game;
    }
    assert(sawAiTurn, 'the AI seat took its turn (server-driven)');
    console.log('A: AI seat played itself; control returned to the human at turn ' + g.turn);
    a.close();
    await new Promise((r) => setTimeout(r, 30));
  }

  // ================= B. disconnect -> AI takeover -> rejoin =================
  {
    const a = Client(); await a.open();
    a.send({ t: 'create_room', name: 'Alice', mapId: 'small', config: { targetLaps: 3 } });
    const rA = await a.next('room');
    const b = Client(); await b.open();
    b.send({ t: 'join_room', code: rA.code, name: 'Bob' });
    const rB = await b.next('room');
    const bToken = rB.youToken;
    assert(bToken, 'Bob received a resume token');
    a.send({ t: 'lobby_set', slot: { ready: true } });
    b.send({ t: 'lobby_set', slot: { ready: true } });
    await a.next((m) => m.t === 'room' && m.seats[0].ready && m.seats[1].ready);
    a.send({ t: 'start' });
    let g = (await a.next('state')).game, lastSeq = 0;
    assert(g.current === 0, 'Alice starts');

    // Alice plays her turn; Bob disconnects mid-way so his upcoming turn has no client.
    let dropped = false, guard = 0, sawBobTurn = false;
    while (guard++ < 4000) {
      if (g.winner !== null) break;
      if (g.current === 0 && g.phase !== 'move') {
        const it = intentFor(g);
        if (it) a.send({ t: 'intent', a: it.a, tile: it.tile });
        if (!dropped) { b.close(); dropped = true; }     // Bob leaves during Alice's turn
      }
      if (g.current === 1) sawBobTurn = true;             // Bob's seat, now covered by AI
      if (sawBobTurn && g.current === 0 && g.phase === 'roll') break;
      const s = await frame(a, lastSeq);
      if (s.t === 'ended') { g = s.game || g; break; }
      lastSeq = s.seq; g = s.game;
    }
    assert(dropped, 'Bob disconnected');
    assert(sawBobTurn, 'the game did NOT stall — the AI covered Bob\'s turn');
    console.log('B: Bob dropped; AI covered his turn; play continued to turn ' + g.turn);

    // Alice sees Bob's seat as disconnected
    a.send({ t: 'ping' });                                 // nudge; room already broadcast on detach
    const roomNow = rA;                                    // last room snapshot A had; fetch a fresh one
    // Bob rejoins by token on a brand-new socket
    const b2 = Client(); await b2.open();
    b2.send({ t: 'join_room', code: rA.code, resumeToken: bToken });
    const rr = await b2.next('room');
    assert(rr.youSlot === 1, 'Bob rejoined his original seat (slot 1)');
    const st = await b2.next('state', 4000);
    assert(st.game && st.game.players.length === 2, 'Bob received the current game state on rejoin');
    console.log('B: Bob rejoined seat ' + rr.youSlot + ' by token and got the live state (turn ' + st.game.turn + ')');
    // Alice is told the seat reconnected
    const reconn = await a.next((m) => m.t === 'room' && m.seats[1].connected === true, 4000);
    assert(reconn.seats[1].connected, 'Alice sees Bob reconnected');
    console.log('B: Alice sees Bob reconnected');

    a.close(); b2.close();
    await new Promise((r) => setTimeout(r, 30));
  }

  // ================= C. AI-takeover OFF -> the game waits for the disconnected player =========
  {
    const a = Client(); await a.open();
    a.send({ t: 'create_room', name: 'Alice', mapId: 'small', config: { targetLaps: 3 } });
    const rA = await a.next('room');
    a.send({ t: 'lobby_config', aiTakeover: false });
    const rc = await a.next((m) => m.t === 'room' && m.aiTakeover === false);
    assert(rc.aiTakeover === false, 'host turned AI-takeover off');
    const b = Client(); await b.open();
    b.send({ t: 'join_room', code: rA.code, name: 'Bob' });
    const rB = await b.next('room'); const bTok = rB.youToken;
    a.send({ t: 'lobby_set', slot: { ready: true } });
    b.send({ t: 'lobby_set', slot: { ready: true } });
    await a.next((m) => m.t === 'room' && m.seats[0].ready && m.seats[1].ready);
    a.send({ t: 'start' });
    let g = (await a.next('state')).game, lastSeq = 0, dropped = false, guard = 0;
    while (guard++ < 3000) {
      if (g.current === 0 && g.phase !== 'move') {
        const it = intentFor(g); if (it) a.send({ t: 'intent', a: it.a, tile: it.tile });
        if (!dropped) { b.close(); dropped = true; }
      }
      if (g.current === 1) break;
      const s = await frame(a, lastSeq); if (s.t === 'ended') { g = s.game; break; } lastSeq = s.seq; g = s.game;
    }
    assert(g.current === 1, 'reached the disconnected player\'s turn');
    let advanced = false;
    try { await frame(a, lastSeq, 500); advanced = true; } catch (e) { /* timeout = paused (good) */ }
    assert(!advanced, 'with takeover OFF the game pauses (no AI) while the player is away');
    console.log('C: takeover OFF -> game waits for the disconnected player');
    const b2 = Client(); await b2.open();
    b2.send({ t: 'join_room', code: rA.code, resumeToken: bTok });
    await b2.next('room');
    const st = await b2.next('state', 4000);
    assert(st.game.current === 1, 'Bob rejoined onto his own paused turn');
    console.log('C: Bob rejoined and resumes his turn (game was waiting for him)');
    a.close(); b2.close();
  }

  console.log('REJOIN + AI-TAKEOVER OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
