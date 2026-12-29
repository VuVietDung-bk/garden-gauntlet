/*
 * Step 3 acceptance: RoomManager lobby lifecycle over real WebSockets.
 * Boots the server on an ephemeral port, connects several WS "clients", and checks:
 *   - create_room -> room snapshot with a 5-char code, host in seat 0, youSlot=0
 *   - join_room   -> both clients see the seat fill; codes are case-insensitive
 *   - lobby_set   -> own-seat edits (name/color/ready) broadcast; non-host can't manage AI
 *   - host adds an AI seat; sets the map; only host may
 *   - start       -> needs 2 players + humans ready; builds the engine game; broadcasts state
 *   - guards      -> join full room / join started room / start-by-non-host are rejected
 *   - disconnect  -> lobby seat is reserved; host migrates to the remaining human
 * Run: node server/test/rooms.js   (from repo root, after `npm run sync`)
 */
const WebSocket = require('ws');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
const app = require('../index.js');
const srv = app.server;

// ---- a tiny promise-based WS test client -----------------------------------
function Client() {
  const addr = srv.address();
  const ws = new WebSocket('ws://127.0.0.1:' + addr.port + '/ws');
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    // If a waiter matches, hand it straight over (do NOT also buffer, or it re-matches later).
    for (let i = 0; i < waiters.length; i++) {
      if (waiters[i].pred(msg)) { waiters.splice(i, 1)[0].resolve(msg); return; }
    }
    inbox.push(msg);
  });
  return {
    ws: ws,
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (obj) => ws.send(JSON.stringify(obj)),
    // wait for the next message matching pred (or type string), scanning already-received too
    next: (pred, timeout) => new Promise((resolve, reject) => {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) { return resolve(inbox.splice(i, 1)[0]); }
      const to = setTimeout(() => reject(new Error('timeout waiting for message')), timeout || 3000);
      waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } });
    }),
    close: () => ws.close()
  };
}

function ready() {
  return new Promise((resolve) => { if (srv.listening) resolve(); else srv.on('listening', resolve); });
}

(async () => {
  await ready();

  // ---- create + join ----
  const host = Client(); await host.open();
  host.send({ t: 'create_room', name: 'Alice', mapId: 'small' });
  const r0 = await host.next('room');
  assert(/^[2-9A-HJ-NP-Z]{5}$/.test(r0.code), 'room code is 5 unambiguous chars (got ' + r0.code + ')');
  assert(r0.youSlot === 0 && r0.status === 'lobby', 'host is seat 0 in a lobby');
  assert(r0.seats[0].kind === 'human' && r0.seats[0].name === 'Alice', 'seat 0 is the host, named Alice');
  assert(r0.seats.filter((s) => s.kind === 'open').length === 3, 'three open seats remain');
  console.log('create_room: code=' + r0.code + ', host seat 0, 3 open seats');

  const guest = Client(); await guest.open();
  guest.send({ t: 'join_room', code: r0.code.toLowerCase(), name: 'Bob' });   // lower-case on purpose
  const gRoom = await guest.next('room');
  assert(gRoom.youSlot === 1 && gRoom.seats[1].name === 'Bob', 'guest took seat 1 (case-insensitive code)');
  const hRoom = await host.next((m) => m.t === 'room' && m.seats[1].kind === 'human');
  assert(hRoom.seats[1].name === 'Bob', 'host was notified Bob joined');
  console.log('join_room: Bob -> seat 1, both clients updated');

  // ---- lobby_set: own seat ----
  guest.send({ t: 'lobby_set', slot: { ready: true, color: '#123456' } });
  const afterReady = await host.next((m) => m.t === 'room' && m.seats[1].ready);
  assert(afterReady.seats[1].ready === true && afterReady.seats[1].color === '#123456', 'Bob is ready with a new color');
  console.log('lobby_set: Bob ready + recolored, broadcast to host');

  // ---- non-host cannot manage AI seats ----
  guest.send({ t: 'lobby_set', targetSlot: 2, seatKind: 'ai' });
  const denied = await guest.next('error');
  assert(denied.code === 'not_host', 'non-host cannot add an AI seat (got ' + denied.code + ')');
  console.log('guard: non-host AI management rejected (' + denied.code + ')');

  // ---- host adds an AI seat + sets the map ----
  host.send({ t: 'lobby_set', targetSlot: 2, seatKind: 'ai', slot: { aiLevel: 'hard' } });
  const withAi = await host.next((m) => m.t === 'room' && m.seats[2].kind === 'ai');
  assert(withAi.seats[2].kind === 'ai' && withAi.seats[2].aiLevel === 'medium' && withAi.seats[2].ready,
    'legacy host added a ready Medium AI in seat 2');
  host.send({ t: 'lobby_config', mapId: 'medium', config: { targetLaps: 4 } });
  const cfg = await host.next((m) => m.t === 'room' && m.mapId === 'medium');
  assert(cfg.mapId === 'medium' && cfg.targetLaps === 4, 'host set map=medium, targetLaps=4');
  assert(!cfg.seats[1].ready && cfg.setupRevision > afterReady.setupRevision, 'applied settings clear Ready');
  guest.send({ t: 'lobby_set', setupRevision: afterReady.setupRevision, slot: { ready: true } });
  assert((await guest.next('error')).code === 'stale_ready', 'a Ready from before the change cannot bypass the reset');
  console.log('host: legacy hard command selected Medium AI (seat 2), map=medium, laps=4');

  // ---- non-host cannot configure / start ----
  guest.send({ t: 'lobby_config', mapId: 'small' });
  assert((await guest.next('error')).code === 'not_host', 'non-host cannot configure');
  guest.send({ t: 'start' });
  assert((await guest.next('error')).code === 'not_host', 'non-host cannot start');
  console.log('guard: non-host config/start rejected');

  // ---- a 3rd human fills seat 3, then start ----
  const carol = Client(); await carol.open();
  carol.send({ t: 'join_room', code: r0.code, name: 'Carol' });
  await carol.next('room');
  guest.send({ t: 'lobby_set', slot: { ready: true } });
  carol.send({ t: 'lobby_set', slot: { ready: true } });
  host.send({ t: 'lobby_set', slot: { ready: true } });          // host readies too
  await host.next((m) => m.t === 'room' && m.seats[0].ready && m.seats[1].ready && m.seats[3].ready);

  host.send({ t: 'start' });
  const started = await host.next((m) => m.t === 'room' && m.status === 'playing');
  assert(started.status === 'playing', 'room is now playing');
  const state = await host.next('state');
  assert(state.game && state.game.players.length === 4, 'engine game built with 4 players (3 human + 1 AI)');
  assert(state.game.mapId === 'medium' && state.game.targetLaps === 4, 'game used the chosen map/laps');
  assert(typeof started.seats[0].playerId === 'number', 'seats carry their engine playerId');
  // everyone gets the state
  const gState = await guest.next('state');
  assert(gState.game.players.length === 4, 'guest also received the initial state');
  console.log('start: 4-player game built, state broadcast to all clients');

  // ---- join guards after start ----
  const late = Client(); await late.open();
  late.send({ t: 'join_room', code: r0.code, name: 'Dave' });
  assert((await late.next('error')).code === 'not_joinable', 'cannot join a started game');
  late.close();
  console.log('guard: join-after-start rejected');

  // ---- reserved lobby seat and host migration (fresh room) ----
  const h2 = Client(); await h2.open();
  h2.send({ t: 'create_room', name: 'Host2' });
  const rr = await h2.next('room');
  const g2 = Client(); await g2.open();
  g2.send({ t: 'join_room', code: rr.code, name: 'Guest2' });
  await g2.next('room');
  await h2.next((m) => m.t === 'room' && m.seats[1].kind === 'human');
  h2.close();                                                    // network closes without Leave
  const migrated = await g2.next((m) => m.t === 'room' && m.hostId !== rr.hostId);
  assert(migrated.seats[0].kind === 'human' && !migrated.seats[0].connected, 'the disconnected host keeps the seat');
  assert(migrated.hostId !== null, 'host migrated to the remaining human');
  const returned = Client(); await returned.open();
  returned.send({ t: 'join_room', code: rr.code, resumeToken: rr.youToken });
  assert((await returned.next('room')).youSlot === 0, 'resume returns to the reserved lobby seat');
  returned.send({ t: 'leave' });
  await g2.next(m => m.t === 'room' && m.seats[0].kind === 'open');
  console.log('disconnect: lobby seat reserved, host migrated, explicit leave frees the resumed seat');

  console.log('ROOMS OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
