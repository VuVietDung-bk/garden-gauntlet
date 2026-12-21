// Regressions for replacements, destruction and restoration of plant identities.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const M = require('../../shared/maps');
const RoomManager = require('../../server/rooms');
const { hashState } = require('../ai-baseline/runtime');
require('../../server/maps-loader').loadMaps(D, M);

const checks = [];
function check(name, test) { test(); checks.push(name); }
function start() {
  const s = E.createGame('medium', [{ name: 'Human' }, { name: 'Opponent' }], 2,
    { seed: 4037955442, startGold: 10000 });
  s.phase = 'action'; s.players[0].shovelOwned = true;
  return s;
}
function build(s, plot, type, facing = 'N') {
  const stage = { ...s, players: s.players.map((p, i) => i === s.current ? { ...p, recharge: {} } : p) };
  const next = E.buildFortress(stage, plot, type, facing);
  assert.notStrictEqual(next, stage);
  assert.equal(new Set(next.fortresses.map(f => f.id)).size, next.fortresses.length);
  return next;
}
const at = (s, plot) => s.fortresses.find(f => f.plotId === plot);
function replacement() {
  let s = build(start(), 'p361', 'puff');
  s = build(s, 'p480', 'sunbud');
  const puff = at(s, 'p361');
  s = E.shovelFortress(s, puff.id);
  s = build(s, 'p361', 'cattail', 'E');
  assert.notEqual(at(s, 'p361').id, puff.id);
  return build(s, 'p345', 'tallnut');
}
function rocket(s, id) {
  const stage = { ...s, current: 1, players: s.players.map((p, i) => i === 1 ?
    { ...p, items: { rocket: 1 }, usedItemThisTurn: false } : p) };
  const next = E.useItem(stage, 'rocket', { fortressId: id });
  assert.notStrictEqual(next, stage);
  return { ...next, current: s.current };
}

check('Build, shovel and replace in one turn never aliases a distant Sunflower', () => {
  const s = replacement();
  const after = rocket(s, at(s, 'p480').id);
  assert.ok(!at(after, 'p480'));
  assert.deepEqual(at(after, 'p361'), at(s, 'p361'));
  assert.equal(E.shieldLeftOf(at(after, 'p345')), 2);
});

check('A targeted Bamboo consumes its Tall-nut shield before the plant', () => {
  const s = replacement();
  const after = rocket(s, at(s, 'p361').id);
  assert.deepEqual(at(after, 'p361'), at(s, 'p361'));
  assert.equal(E.shieldLeftOf(at(after, 'p345')), 1);
  assert.deepEqual(at(after, 'p480'), at(s, 'p480'));
});

check('Direct Tall-nut targeting stays distinct from a distant protected Sunflower', () => {
  let s = build(start(), 'p345', 'puff');
  s = build(s, 'p274', 'sunbud');
  s = E.shovelFortress(s, at(s, 'p345').id);
  s = build(s, 'p345', 'tallnut');
  s = build(s, 'p258', 'wallnut');
  const one = rocket(s, at(s, 'p345').id);
  assert.equal(E.shieldLeftOf(at(one, 'p345')), 1);
  assert.ok(at(one, 'p258'));
  const two = rocket(one, at(one, 'p345').id);
  assert.ok(!at(two, 'p345'));
  assert.deepEqual(at(two, 'p274'), at(s, 'p274'));
  assert.deepEqual(at(two, 'p258'), at(s, 'p258'));
});

check('Shovel removes only its selected plant after replacement', () => {
  const s = replacement();
  const after = E.shovelFortress(s, at(s, 'p480').id);
  assert.equal(after.fortresses.length, s.fortresses.length - 1);
  assert.deepEqual(at(after, 'p361'), at(s, 'p361'));
});

check('Mine preview and actual explosion agree without deleting a distant ID alias', () => {
  const s = replacement();
  const sun = at(s, 'p480');
  const mine = { x: sun.x, y: sun.y, radius: 1, owner: 1, fuse: 1, damage: 60 };
  const preview = E.previewMineImpact(s, mine);
  assert.deepEqual(preview.removed.map(f => f.plotId), ['p480']);
  const after = E.endTurn({ ...s, mines: [mine] });
  assert.ok(!at(after, 'p480'));
  assert.deepEqual(at(after, 'p361'), at(s, 'p361'));
  assert.equal(E.shieldLeftOf(at(after, 'p345')), 2);
});

check('Saved sequence survives reload and deletion of every existing plant', () => {
  const s = replacement();
  const nextId = s.nextFortressId;
  const restored = JSON.parse(JSON.stringify(s));
  for (const fort of [...restored.fortresses]) {
    const after = E.shovelFortress(restored, fort.id);
    Object.assign(restored, after);
  }
  assert.equal(restored.fortresses.length, 0);
  const after = build(restored, 'p480', 'sunbud');
  assert.equal(after.fortresses[0].id, 'f' + nextId + '_' + s.turn);
  assert.ok(!s.fortresses.some(f => f.id === after.fortresses[0].id));
});

check('Legacy snapshots initialize their sequence above IDs already on the board', () => {
  const s = replacement();
  delete s.nextFortressId;
  at(s, 'p480').id = 'f400_97';
  const before = JSON.stringify(s);
  const after = build(s, 'p274', 'sunbud');
  assert.equal(at(after, 'p274').id, 'f401_1');
  assert.equal(JSON.stringify(s), before);
});

check('Repair is pure and idempotent, preserving unique IDs and all gameplay fields', () => {
  const s = replacement();
  assert.strictEqual(E.normalizeFortressIds(s), s);
  const legacy = JSON.parse(JSON.stringify(s));
  delete legacy.nextFortressId;
  at(legacy, 'p361').id = at(legacy, 'p480').id;
  const before = JSON.stringify(legacy);
  const repaired = E.normalizeFortressIds(legacy);
  assert.equal(JSON.stringify(legacy), before);
  assert.notEqual(at(repaired, 'p361').id, at(repaired, 'p480').id);
  assert.equal(at(repaired, 'p480').id, at(legacy, 'p480').id);
  for (const fort of legacy.fortresses) {
    const { id, ...rest } = fort;
    const { id: repairedId, ...actual } = at(repaired, fort.plotId);
    assert.deepEqual(actual, rest);
  }
  assert.deepEqual(repaired.players, legacy.players);
  assert.equal(repaired.rng, legacy.rng);
  assert.deepEqual(repaired.pending, legacy.pending);
  assert.strictEqual(E.normalizeFortressIds(repaired), repaired);
});

async function main() {
  const legacy = JSON.parse(JSON.stringify(replacement()));
  at(legacy, 'p361').id = at(legacy, 'p480').id;
  delete legacy.nextFortressId;
  const rooms = new RoomManager({ D, E, AI });
  rooms.scheduleReap = () => {};
  const snapshot = { code: 'IDFIX', status: 'playing', mapId: 'medium', game: legacy,
    aiLevelVersion: D.AI_LEVEL_VERSION, seats: [], seq: 52, seed: 4037955442, actionLog: [] };
  assert.equal(await rooms.restore([snapshot]), 1);
  const room = rooms.rooms.IDFIX;
  assert.equal(new Set(room.game.fortresses.map(f => f.id)).size, room.game.fortresses.length);
  assert.equal(room.seq, 52);
  assert.equal(room.seed, snapshot.seed);
  let serialized;
  rooms.db = { saveRooms: async snapshots => { serialized = structuredClone(snapshots); } };
  await rooms.persistNow();
  assert.equal(serialized.length, 1);
  const nextBoot = new RoomManager({ D, E, AI });
  nextBoot.scheduleReap = () => {};
  assert.equal(await nextBoot.restore(serialized), 1);
  assert.deepEqual(nextBoot.rooms.IDFIX.game, room.game);
  checks.push('Room restore repairs duplicate IDs and preserves the repaired game through serialize/restore');
  const report = { node: process.version, checks,
    sources: Object.fromEntries(['shared/engine.js', 'shared/data.js', 'server/rooms.js'].map(file =>
      [file, hashState(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'))])) };
  const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
