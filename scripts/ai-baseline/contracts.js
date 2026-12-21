// Run the B04 snapshot and wire fixtures through the current room manager.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: delay } = require('node:timers/promises');
const RoomManager = require('../../server/rooms');
const { Db } = require('../../server/db');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const Appearance = require('../../shared/appearance');
const { scenes } = require('../ui-fixtures/scenarios');

const dir = path.resolve(__dirname, '../../docs/baselines/B04');
const archive = path.join(dir, 'legacy-rooms.json.gz');
const { gzipSync, gunzipSync } = require('node:zlib');
const fixedTime = Date.UTC(2026, 11, 15);
const RESUME = 'b04-fixture-resume-only';

function manager(db) {
  const rooms = new RoomManager({ D, E, AI, db });
  rooms.scheduleReap = () => {};
  rooms.drive = () => {};
  return rooms;
}

function client(connId, userId) {
  const frames = [];
  return { ws: { connId, userId: userId || null, readyState: 1,
    send: frame => frames.push(JSON.parse(frame)) }, frames };
}

function verifyLocalSettings() {
  const app = fs.readFileSync(path.resolve(__dirname, '../../public/app.js'), 'utf8');
  const section = app.slice(app.indexOf('var CFG_NUM_FIELDS'), app.indexOf('function clampNum'));
  const storage = new Map();
  const { cfgDefaults, loadSettings, saveSettings } = vm.runInNewContext(
    section + '\n({ cfgDefaults, loadSettings, saveSettings });',
    { D, window: { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } } }
  );
  assert(!Object.hasOwn(cfgDefaults(), 'aiLevel'));
  saveSettings({ ...cfgDefaults(), startGold: 160 });
  assert.equal(loadSettings().startGold, 160);
  assert(!Object.hasOwn(JSON.parse(storage.get('gg_settings')), 'aiLevel'));
  saveSettings({ ...cfgDefaults(), aiLevel: 'opaque-config-value' });
  assert.equal(loadSettings().aiLevel, 'opaque-config-value');
}

async function verifyTakeover(snapshots) {
  const source = snapshots.find(s => s.code === 'F4FRK');
  for (const phase of ['move', 'fork', 'action']) {
    const decisions = [];
    const rooms = manager(new Db(':memory:'));
    rooms.aiDelay = 5;
    rooms.AI = { ...AI, decide(game, options) {
      decisions.push({ phase: game.phase, level: options?.level });
      return AI.decide(game, options);
    } };
    const staged = structuredClone(source);
    staged.game.phase = phase;
    staged.game.players[0].aiLevel = 'easy';
    if (phase === 'action') staged.game.pending = null;
    await rooms.restore([staged]);
    const room = rooms.rooms[staged.code];
    const guest = client(1);
    const host = client(2);
    rooms.handle(guest.ws, { t: 'join_room', code: room.code, resumeToken: staged.seats[3].resumeToken });
    assert.equal(rooms.needsAI(room), true);

    rooms.scheduleAi(room);
    await delay(20);
    if (phase === 'move') {
      assert.deepEqual(decisions, []);
      assert.equal(room.seq, staged.seq);
    } else {
      assert.deepEqual(decisions, [{ phase, level: 'medium' }]);
      assert.equal(room.seq, staged.seq + 1);
    }
    assert.equal(room.game.players[0].aiLevel, 'easy');

    // Schedule while disconnected, then reclaim before the pending tick runs.
    room.game = structuredClone(staged.game);
    const seq = room.seq;
    rooms.scheduleAi(room);
    rooms.handle(host.ws, { t: 'join_room', code: room.code, resumeToken: RESUME });
    assert.equal(rooms.needsAI(room), false);
    assert.equal(host.frames.find(frame => frame.t === 'state').game.phase, phase);
    await delay(20);
    assert.equal(room.seq, seq);
    assert.equal(decisions.length, phase === 'move' ? 0 : 1);
  }
}

async function verifyAiTurnBudget(snapshots) {
  const staged = structuredClone(snapshots.find(snapshot => snapshot.code === 'F4FRK'));
  const rooms = manager(new Db(':memory:'));
  const player = staged.game.players[staged.game.current];
  Object.assign(player, { kind: 'ai', aiLevel: 'medium' });
  const seat = staged.seats.find(entry => entry.playerId === player.id);
  Object.assign(seat, { kind: 'ai', aiLevel: 'medium' });
  staged.game.phase = 'action';
  staged.game.pending = null;
  rooms.aiDelay = 1;
  await rooms.restore([staged]);
  const room = rooms.rooms[staged.code];
  const watcher = client(99);
  room.conns.set(watcher.ws.connId, watcher.ws);
  const start = room.game;
  const next = E.endTurn(start);
  const initialActions = room.actionLog.length;
  const decide = [];
  let reject = false;
  rooms.AI = {
    decide(game, options) {
      decide.push({ level: game.players[game.current].aiLevel, options });
      return { type: 'buyItem', itemId: 'heal' };
    },
    apply(game) {
      return reject ? game : { ...game };
    }
  };
  rooms.drive = entry => {
    if (entry.game.turn === start.turn) RoomManager.prototype.drive.call(rooms, entry);
  };
  async function driveToNextTurn() {
    rooms.drive(room);
    for (let i = 0; i < 400 && room.game.turn === start.turn; i++) await delay(5);
    assert.deepEqual(room.game, next);
  }
  try {
    await driveToNextTurn();
    assert.equal(decide.length, 40);
    assert.ok(decide.every(row => row.level === 'medium' && row.options === undefined));
    assert.equal(room.actionLog.length, initialActions + 41);

    room.game = start;
    room.aiTurn = null;
    reject = true;
    await driveToNextTurn();
    assert.equal(decide.length, 41);
    assert.equal(room.actionLog.length, initialActions + 42);
    assert.equal(room.aiTimer, null);
  } finally {
    rooms.destroyRoom(room);
  }
}

async function makeArchive() {
  const fixture = new Map(scenes().map(s => [s.id, s]));
  const db = new Db(':memory:');
  const rooms = manager(db);
  const src = [
    { code: 'F4LBY', scene: fixture.get('medium-roll'), status: 'lobby' },
    { code: 'F4MOV', scene: fixture.get('medium-move'), status: 'playing' },
    { code: 'F4FRK', scene: fixture.get('medium-fork'), status: 'playing' }
  ];
  for (const { code, scene, status } of src) {
    const game = structuredClone(scene.game);
    const seats = rooms.makeSeats();
    seats.forEach(seat => { seat.aiLevel = 'hard'; });
    Object.assign(seats[0], { kind: 'human', name: 'Fixture Host', resumeToken: RESUME, ready: true });
    Object.assign(seats[1], { kind: 'ai', aiLevel: 'easy', ready: true });
    Object.assign(seats[2], { kind: 'ai', aiLevel: 'hard', ready: true });
    if (status === 'playing') Object.assign(seats[3], { kind: 'human', resumeToken: 'b04-fixture-legacy', ready: true });
    for (const seat of seats) {
      seat.playerId = status === 'playing' ? seat.slot : null;
      game.players[seat.slot].kind = seat.kind;
      game.players[seat.slot].aiLevel = seat.aiLevel;
      game.players[seat.slot].name = seat.name;
    }
    rooms.rooms[code] = {
      code, status, seats, mapId: game.mapId, targetLaps: game.targetLaps, config: { gameMode: 'race' },
      aiTakeover: code !== 'F4MOV', allowSpectators: true, game: status === 'playing' ? game : null,
      seed: status === 'playing' ? game.config.seed : null, actionLog: status === 'playing' ?
        [{ slot: 0, playerId: 0, action: { a: 'roll' }, at: fixedTime }] : [],
      seq: status === 'playing' ? 17 : 0, createdAt: fixedTime, lastActivity: fixedTime
    };
  }
  await rooms.persistNow();
  const snapshots = JSON.parse(JSON.stringify(db.loadRooms()));
  for (const snapshot of snapshots) {
    delete snapshot.aiLevelVersion;
    delete snapshot.seats[3].aiLevel;
    if (snapshot.game) delete snapshot.game.players[3].aiLevel;
  }
  return snapshots;
}

async function verify(snapshots) {
  scenes(); // Register the built-in maps the normal way.
  const db = new Db(':memory:');
  const rooms = manager(db);
  assert.equal(await rooms.restore(snapshots), 3);
  const fork = rooms.rooms.F4FRK;
  const moving = rooms.rooms.F4MOV;
  assert.equal(fork.game.phase, 'fork');
  assert.equal(moving.game.phase, 'move');
  for (const snapshot of snapshots) {
    const room = rooms.rooms[snapshot.code];
    const expected = structuredClone(snapshot.game);
    const legacy = level => level === 'easy' ? 'easy' : 'medium';
    if (expected) expected.players.forEach(p => {
      p.aiLevel = legacy(p.aiLevel);
      const seat = snapshot.seats.find(s => s.kind === 'ai' && s.playerId === p.id);
      if (seat) p.avatar = Appearance.botAvatar(seat.slot);
    });
    for (const seat of snapshot.seats.filter(s => s.kind === 'ai')) assert.equal(room.seats[seat.slot].avatar, Appearance.botAvatar(seat.slot));
    assert.deepEqual(room.game, expected);
    assert.equal(room.seq, snapshot.seq);
    assert.equal(room.seed, snapshot.seed);
    assert.equal(room.aiTakeover, snapshot.aiTakeover);
    assert.equal(room.seats[1].aiLevel, 'easy');
    assert.equal(room.seats[2].aiLevel, 'medium');
    assert(!Object.hasOwn(snapshot.seats[3], 'aiLevel'));
    assert.equal(room.seats[3].aiLevel, 'medium');
  }
  assert.equal(rooms.needsAI(fork), true); // Current seat is a disconnected human.
  assert.equal(rooms.needsAI(moving), false); // Takeover turned off in this room.
  const missing = structuredClone(fork.game);
  missing.current = 3;
  missing.phase = 'roll';
  missing.players[3].hp = 40;
  missing.players[3].items.aegis = 1;
  delete missing.players[3].aiLevel;
  assert.deepEqual(AI.decide(missing), { type: 'roll' }, 'legacy missing player level acts as Easy');
  missing.players[3].aiLevel = 'medium';
  assert.deepEqual(AI.decide(missing), { type: 'useItem', itemId: 'aegis', target: null });
  missing.players[3].aiLevel = 'hard';
  assert.deepEqual(AI.decide(missing), { type: 'roll' }, 'versioned Hard conserves a single Aegis when it cannot stop the predicted damage');

  const host = client(1);
  rooms.handle(host.ws, { t: 'join_room', code: fork.code, resumeToken: RESUME });
  assert.equal(rooms.needsAI(fork), false);
  const seated = host.frames.find(frame => frame.t === 'room');
  const state = host.frames.find(frame => frame.t === 'state');
  assert.equal(seated.youSlot, 0);
  assert.equal(seated.youToken, RESUME);
  assert.equal(seated.aiLevelVersion, D.AI_LEVEL_VERSION);
  assert.deepEqual(seated.aiLevels, ['easy', 'medium', 'hard']);
  assert.equal(seated.seats[3].aiLevel, 'medium');
  assert.equal(state.seq, 17);
  assert.equal(state.game.phase, 'fork');
  assert.deepEqual(state.game.pending, fork.game.pending);

  const spectator = client(2);
  rooms.handle(spectator.ws, { t: 'spectate', code: fork.code });
  const view = spectator.frames.find(frame => frame.t === 'room');
  assert.equal(view.youToken, null);
  assert.equal(view.youSlot, null);
  assert.deepEqual(spectator.frames.find(frame => frame.t === 'state').game, state.game);
  rooms.handle(spectator.ws, { t: 'intent', a: 'advance', tile: fork.game.pending.forkOptions[0] });
  assert.equal(spectator.frames.at(-1).code, 'not_in_room');

  const lobby = rooms.rooms.F4LBY;
  const host2 = client(3, 'b04-owner');
  rooms.handle(host2.ws, { t: 'join_room', code: lobby.code, resumeToken: RESUME });
  lobby.seats[0].userId = host2.ws.userId; // A history record requires at least one account player.
  const setLevel = (level, aiLevelVersion = D.AI_LEVEL_VERSION, targetSlot = 1, ws = host2.ws) =>
    rooms.handle(ws, { t: 'lobby_set', targetSlot, seatKind: 'ai', ...(aiLevelVersion === null ? {} : { aiLevelVersion }), slot: { aiLevel: level } });
  const unfilled = structuredClone(lobby.seats[3]);
  for (const level of ['bogus', null, 2]) {
    setLevel(level, D.AI_LEVEL_VERSION, 3);
    assert.equal(host2.frames.at(-1).code, 'bad_ai_level');
    assert.deepEqual(lobby.seats[3], unfilled);
  }
  setLevel('easy', D.AI_LEVEL_VERSION, '1');
  assert.equal(host2.frames.at(-1).code, 'bad_seat');
  setLevel('medium', D.AI_LEVEL_VERSION + 1);
  assert.equal(host2.frames.at(-1).code, 'bad_ai_version');
  const guest = client(4);
  rooms.handle(guest.ws, { t: 'join_room', code: lobby.code });
  setLevel('medium', D.AI_LEVEL_VERSION, 1, guest.ws);
  assert.equal(guest.frames.at(-1).code, 'not_host');
  setLevel('hard', null);
  assert.equal(lobby.seats[1].aiLevel, 'medium');
  assert.equal(guest.frames.at(-1).seats[1].aiLevel, 'medium');
  setLevel('hard');
  assert.equal(lobby.seats[1].aiLevel, 'hard');
  assert.equal(guest.frames.at(-1).seats[1].aiLevel, 'hard');
  setLevel('easy');
  rooms.handle(guest.ws, { t: 'leave' });
  setLevel(undefined, D.AI_LEVEL_VERSION, 3);
  assert.equal(lobby.seats[3].aiLevel, 'medium');
  rooms.handle(host2.ws, { t: 'lobby_set', targetSlot: 3, seatKind: 'open' });
  rooms.handle(host2.ws, { t: 'reorder', fromSlot: 1, toSlot: 2 });
  assert.deepEqual(lobby.seats.slice(1, 3).map(seat => seat.aiLevel), ['medium', 'easy']);
  rooms.applyConfig(lobby, { randomOrder: true, aiLevel: 'opaque-config-value' });
  const random = Math.random;
  try {
    Math.random = () => 0; // Move slot 0 away from player 0 deterministically.
    rooms.handle(host2.ws, { t: 'start' });
  } finally {
    Math.random = random;
  }
  assert.notEqual(lobby.seats[0].playerId, 0);
  for (const seat of rooms.activeSeats(lobby)) assert.equal(lobby.game.players[seat.playerId].aiLevel, seat.aiLevel);

  const preset = await db.createPreset({ ownerId: host2.ws.userId, name: 'B04 fixture', config: lobby.config });
  assert.equal(preset.config.aiLevel, 'opaque-config-value');
  assert(!Object.hasOwn(preset, 'aiLevel'));
  rooms.recordMatch(lobby);
  const [match] = await db.listMatchesForUser(host2.ws.userId);
  assert.equal(match.config.aiLevel, 'opaque-config-value');
  assert(match.players.every(player => !Object.hasOwn(player, 'aiLevel')));
  await rooms.persistNow();
  const persisted = db.loadRooms().find(room => room.code === fork.code);
  assert.equal(persisted.aiLevelVersion, D.AI_LEVEL_VERSION);
  assert.equal(persisted.seats[3].aiLevel, 'medium');
  assert.equal(persisted.game.players[3].aiLevel, 'medium');
  const staged = structuredClone(persisted);
  staged.seats[2].aiLevel = staged.game.players[2].aiLevel = 'hard';
  staged.mapId = staged.game.mapId = 'upload:' + staged.code;
  staged.mapDef = { ...staged.game.map, id: staged.mapId };
  staged.game.map = staged.mapDef;
  const stagedLobby = structuredClone(snapshots.find(s => s.code === 'F4LBY'));
  stagedLobby.mapId = 'custom:legacy-track';
  stagedLobby.mapDef = { ...staged.mapDef, id: stagedLobby.mapId };
  const restored = manager(db);
  assert.equal(await restored.restore([staged, stagedLobby]), 2);
  assert.deepEqual(D.MAPS[stagedLobby.mapId], stagedLobby.mapDef);
  await restored.persistNow();
  const [roundtrip, lobbyRoundtrip] = db.loadRooms();
  assert(roundtrip.lastActivity >= staged.lastActivity);
  assert.deepEqual(roundtrip, { ...staged, lastActivity: roundtrip.lastActivity });
  const nextBoot = manager(db);
  assert.equal(await nextBoot.restore([roundtrip, lobbyRoundtrip]), 2);
  assert.equal(nextBoot.rooms[staged.code].game.players[2].aiLevel, 'hard');
  assert.equal(nextBoot.rooms[stagedLobby.code].seats[2].aiLevel, 'medium');
  assert.deepEqual(lobbyRoundtrip.mapDef, stagedLobby.mapDef);
  verifyLocalSettings();
  await verifyTakeover(snapshots);
  await verifyAiTurnBudget(snapshots);
  return {
    snapshots: snapshots.map(s => ({ code: s.code, status: s.status, phase: s.game?.phase ?? null,
      aiTakeover: s.aiTakeover, seatLevels: s.seats.map(seat => seat.aiLevel ?? null),
      playerLevels: s.game?.players.map(player => player.aiLevel ?? null) ?? null })),
    verified: ['restore both phases and lobby', 'migrate legacy levels and preserve a versioned Hard snapshot with its room map',
      'honor takeover flag and use Medium until a human reclaims the move, fork or action',
      'resume exact seat', 'spectate read-only', 'reject unsupported level',
      'reorder and shuffle preserve the active level', 'preset, local settings and history preserve opaque config only',
      'live room caps the active bot at 40 decisions and hands off on an engine rejection']
  };
}

async function main() {
  const capture = process.argv[2] === 'capture';
  const snapshots = capture ? await makeArchive() : JSON.parse(gunzipSync(fs.readFileSync(archive)));
  const evidence = await verify(structuredClone(snapshots));
  if (capture) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(archive, gzipSync(JSON.stringify(snapshots)));
    fs.writeFileSync(path.join(dir, 'verification.json'), JSON.stringify(evidence, null, 2) + '\n');
  }
  console.log('Verified B04 snapshots and contracts: ' + evidence.verified.join(', '));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
