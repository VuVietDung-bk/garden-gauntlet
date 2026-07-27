/*
 * C1 acceptance: live rooms survive a server restart. Build a room with an in-progress game, snapshot
 * it through the db, then simulate a redeploy (fresh Db + RoomManager over the same storage) and
 * confirm restore() rebuilds it — game state, seats (with resume tokens), seed — with no live
 * connections. Ended rooms are not persisted; a custom/upload map definition rides along.
 * Run: node server/test/persist-rooms.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { Db } = require('../db.js');
const D = require('../../shared/data.js');
const E = require('../../shared/engine.js');
const M = require('../../shared/maps.js');
const AI = require('../../shared/ai.js');
require('../maps-loader.js').loadMaps(D, M);
const RoomManager = require('../rooms.js');
function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

function makeRoom(code, mapId, status) {
  const game = E.runUpkeep(E.createGame(mapId, [{ name: 'A', kind: 'human' }, { name: 'B', kind: 'ai', aiLevel: 'easy' }]));
  return {
    code: code, hostConnId: 7, status: status, mapId: mapId, targetLaps: 2, config: { deathHpBonus: 10 },
    aiTakeover: true, allowSpectators: true,
    seats: [
      { slot: 0, kind: 'human', name: 'A', color: '#111', accent: '#222', avatar: '🌶️', ready: true, connId: 7, userId: 'u1', aiLevel: 'hard', playerId: 0, resumeToken: 'tok1' },
      { slot: 1, kind: 'ai', name: 'B', color: '#333', accent: '#444', avatar: '🫐', ready: true, connId: null, userId: null, aiLevel: 'easy', playerId: 1, resumeToken: null },
      { slot: 2, kind: 'open', name: 'Sprout', color: '#4c4', accent: '#dfd', avatar: '🥦', ready: false, connId: null, userId: null, aiLevel: 'hard', playerId: null, resumeToken: null },
      { slot: 3, kind: 'open', name: 'Sunny', color: '#ea3', accent: '#fec', avatar: '🌻', ready: false, connId: null, userId: null, aiLevel: 'hard', playerId: null, resumeToken: null }
    ],
    game: game, seed: 12345, actionLog: [{ slot: 0, action: 'roll' }], seq: 9,
    conns: new Map([[7, {}]]), spectators: new Map(), createdAt: Date.now() - 1000, lastActivity: Date.now()
  };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggrooms-'));
  const file = path.join(dir, 'db.json');
  const mapId = D.MAP_LIST[0].id;

  // --- before restart ---
  const db1 = new Db(file); await db1.init();
  const rm1 = new RoomManager({ D: D, E: E, AI: AI, db: db1, persistMs: 5, restoreGraceMs: 60000 });
  rm1.rooms['PLAYR'] = makeRoom('PLAYR', mapId, 'playing');
  rm1.rooms['DONER'] = makeRoom('DONER', mapId, 'ended');       // must NOT be persisted
  // a custom/upload map lives only in RAM — it must ride along with its room
  D.MAPS['upload:PLAYR'] = { id: 'upload:PLAYR', name: 'Uploaded', tiles: [{ id: 't0', x: 0, y: 0 }], start: 't0', checkpoints: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  rm1.rooms['PLAYR'].mapId = 'upload:PLAYR';
  rm1.persistNow();
  assert(fs.existsSync(path.join(dir, 'db.rooms.json')), 'rooms snapshot file written');
  const snap = JSON.parse(fs.readFileSync(path.join(dir, 'db.rooms.json'), 'utf8'));
  assert(snap.length === 1 && snap[0].code === 'PLAYR', 'only the non-ended room is persisted (' + snap.map(r => r.code).join(',') + ')');
  assert(snap[0].seats[0].avatar === undefined, 'account seat avatar not stored in the snapshot (re-derived on restore)');
  assert(snap[0].mapDef && snap[0].mapDef.name === 'Uploaded', 'the custom/upload map definition rides along');
  console.log('persist: playing room snapshotted, ended room skipped, upload map carried');

  // --- simulate a redeploy: forget the in-RAM upload map, fresh Db + RoomManager over same storage ---
  delete D.MAPS['upload:PLAYR'];
  const db2 = new Db(file); await db2.init();
  const rm2 = new RoomManager({ D: D, E: E, AI: AI, db: db2, restoreGraceMs: 60000 });
  const n = await rm2.restore(db2.loadRooms());
  assert(n === 1, 'restored exactly one room (' + n + ')');
  const r = rm2.rooms['PLAYR'];
  assert(r && r.status === 'playing', 'the playing room is back');
  assert(r.game && r.game.players.length === 2, 'the in-progress game state is restored');
  assert(r.seed === 12345 && r.seq === 9, 'seed + seq preserved');
  assert(r.seats[0].resumeToken === 'tok1', 'seat resume token preserved (so the player can rejoin)');
  assert(r.hostConnId === null && r.conns.size === 0, 'no live host/connections after a restart');
  assert(r.seats[0].connId === null, 'seats are disconnected after a restart');
  assert(typeof r.seats[0].avatar === 'string' && r.seats[0].avatar.length > 0, 'account seat avatar re-derived (palette fallback since user is unknown here)');
  assert(D.MAPS['upload:PLAYR'] && D.MAPS['upload:PLAYR'].name === 'Uploaded', 'the upload map was re-registered on restore');
  assert(!rm2.rooms['DONER'], 'the ended room did not come back');
  console.log('restore: playing room rebuilt with game state, tokens, and its upload map');

  console.log('PERSIST ROOMS OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
