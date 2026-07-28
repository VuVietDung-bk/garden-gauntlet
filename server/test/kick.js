/*
 * Host can KICK a human player from the lobby (before the game starts).
 *   - only the host may kick; not yourself; only human seats; only in the lobby.
 *   - the kicked seat frees to 'open', the kicked client gets a 'kicked' error, and can rejoin.
 * Run: node server/test/kick.js
 */
const WebSocket = require('ws');
function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

process.env.PORT = '0';
process.env.GG_DB_FILE = ':memory:';
process.env.GG_STEP_MS = '3';
process.env.GG_RL_WS = '100000'; process.env.GG_RL_AUTH = '100000';
const srv = require('../index.js').server;

function Client() {
  const ws = new WebSocket('ws://127.0.0.1:' + srv.address().port + '/ws'); const inbox = [], waiters = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw.toString());
    for (let i = 0; i < waiters.length; i++) if (waiters[i].pred(m)) { waiters.splice(i, 1)[0].resolve(m); return; } inbox.push(m); });
  return { ws,
    open: () => new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }),
    send: (o) => ws.send(JSON.stringify(o)),
    next: (pred, t) => { const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      return new Promise((resolve, reject) => {
        for (let i = 0; i < inbox.length; i++) if (p(inbox[i])) return resolve(inbox.splice(i, 1)[0]);
        const to = setTimeout(() => reject(new Error('timeout')), t || 4000);
        waiters.push({ pred: p, resolve: (m) => { clearTimeout(to); resolve(m); } }); }); } };
}
function ready() { return new Promise((r) => { if (srv.listening) r(); else srv.on('listening', r); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await ready();

  // A (host) + B + C -> 3 humans in slots 0,1,2 (slot 3 open)
  const A = Client(); await A.open(); A.send({ t: 'create_room', name: 'Host' }); const r0 = await A.next('room'); const code = r0.code;
  const B = Client(); await B.open(); B.send({ t: 'join_room', code, name: 'Bob' }); await B.next('room'); await A.next('room');
  const C = Client(); await C.open(); C.send({ t: 'join_room', code, name: 'Cara' }); const rc = await C.next('room'); await A.next('room');
  assert(rc.youSlot === 2, 'Cara is in seat 2');
  console.log('setup: 3 humans (Host/Bob/Cara)');

  // guard: a non-host cannot kick
  B.send({ t: 'kick', targetSlot: 2 });
  assert((await B.next('error')).code === 'not_host', 'non-host cannot kick');
  // guard: host cannot kick themselves
  A.send({ t: 'kick', targetSlot: 0 });
  assert((await A.next('error')).code === 'cannot_kick_self', 'host cannot kick self');
  // guard: cannot kick a non-human (open) seat
  A.send({ t: 'kick', targetSlot: 3 });
  assert((await A.next('error')).code === 'not_kickable', 'cannot kick an open seat');
  console.log('guards: non-host / self / non-human all refused');

  // host kicks Cara (seat 2)
  A.send({ t: 'kick', targetSlot: 2 });
  const kickErr = await C.next('error');
  assert(kickErr.code === 'kicked', 'kicked player receives the "kicked" error (got ' + kickErr.code + ')');
  const roomAfter = await A.next((m) => m.t === 'room' && m.seats[2].kind === 'open');
  assert(roomAfter.seats[2].kind === 'open', 'the kicked seat is freed to open');
  console.log('kick: Cara removed, seat 2 is open again, Cara notified');

  // the kicked player can rejoin by code (seat is free)
  const C2 = Client(); await C2.open(); C2.send({ t: 'join_room', code, name: 'Cara' });
  const back = await C2.next((m) => m.t === 'room' || m.t === 'error');
  assert(back.t === 'room', 'a kicked player can rejoin by code (got ' + (back.code || back.t) + ')');
  console.log('kick: the removed player can rejoin with the code');

  // guard: cannot kick once the game has started
  A.send({ t: 'lobby_set', slot: { ready: true } }); await A.next((m) => m.t === 'room' && m.seats[0].ready);
  B.send({ t: 'lobby_set', slot: { ready: true } }); await A.next((m) => m.t === 'room' && m.seats[1].ready);
  C2.send({ t: 'lobby_set', slot: { ready: true } }); await A.next((m) => m.t === 'room' && m.seats[2] && m.seats[2].ready);
  A.send({ t: 'start' }); await A.next('state');
  A.send({ t: 'kick', targetSlot: 1 });
  assert((await A.next('error')).code === 'not_in_lobby', 'cannot kick after the game starts');
  console.log('guard: kick refused once the game is playing');

  console.log('KICK OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
