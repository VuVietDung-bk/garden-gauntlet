// A persistent emplacement must be chosen from the map, not chase a runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const AI = require('../../shared/ai'), D = require('../../shared/data'), M = require('../../shared/maps');
const { newState, tile } = require('./scenarios');
const { archiveRules } = require('./replay-rules');
const map = M.buildMap({ id: 'placement-invariance', name: 'Placement invariance', start: [0, 0],
  checkpoints: [[10, 0]], requireCheckpoints: true,
  paths: [{ waypoints: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }] });
D.MAPS[map.id] = map;
function candidate(type, enemy, own = [0, 0]) {
  const s = newState({ map, laps: 3 });
  s.phase = 'action';
  Object.assign(s.players[0], { gold: 1000, shopOwned: true, usedItemThisTurn: true,
    items: {}, tile: tile(s, ...own),
    recharge: Object.fromEntries(D.FORTRESSES.filter(d => d.id !== type).map(d => [d.id, 50])) });
  Object.assign(s.players[1], { tile: tile(s, ...enemy), items: {} });
  const stats = { trace: true }, before = JSON.stringify(s);
  AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before);
  assert.ok(stats.engineCalls <= 192);
  const offer = stats.trace.placements.find(c => c.action.typeId === type && c.threatClass === 'permanent');
  assert.ok(offer, type + ' must have a legal candidate');
  return { action: offer.action, value: offer.value, lanes: stats.trace.lanes,
    permanent: stats.trace.placements.filter(c => c.action.typeId === type && c.threatClass === 'permanent')
      .map(c => ({ action: c.action, value: c.value, objective: c.objective })) };
}
const rows = [];
for (const type of ['cattail', 'repeater', 'snow', 'sunbud', 'puff', 'cactus']) {
  const base = candidate(type, [6, 0]);
  for (const [enemy, own] of [[[10, 7], [0, 0]], [[0, 7], [4, 0]], [[10, 2], [0, 9]]]) {
    const moved = candidate(type, enemy, own);
    assert.deepEqual(moved.action, base.action, type + ' placement chased a player');
    assert.equal(moved.value, base.value, type + ' map score changed with runner position');
    assert.deepEqual(moved.permanent, base.permanent, type + ' regional candidates chased a runner');
    rows.push({ type, enemy, own, action: moved.action });
  }
}
require('../../server/maps-loader').loadMaps(D, M);
const objectives = [];
for (const id of ['medium', 'large']) {
  const s = newState({ map: D.MAPS[id], laps: 2 });
  s.phase = 'action';
  const stats = { trace: true };
  AI.decide(s, { experimentalHard: true, stats });
  assert.equal(stats.trace.mapProfile.completeRouteMass, 1);
  assert.equal(stats.trace.mapProfile.unresolvedMass, 0);
  const plots = stats.trace.permanentPlots.map(id => s.map.plots.find(p => p.id === id));
  const targets = [s.map.start, ...s.map.checkpoints];
  for (const target of targets) {
    const direct = s.map.tiles.filter(t => t.out.includes(target));
    const approach = [...direct, ...s.map.tiles.filter(t => t.out.some(id => direct.some(d => d.id === id)))];
    assert.ok(plots.some(p => D.FACING_ORDER.some(facing => approach.some(t =>
      require('../../shared/engine').coversTile({ ...p, type: 'cattail', facing }, t.x, t.y, 4)))), id + ' omitted ' + target);
  }
  objectives.push({ map: id, targets, profile: stats.trace.mapProfile, plots: stats.trace.permanentPlots });
}
const report = { source: archiveRules(), checks: rows.length, rows, objectives,
  scope: 'Fixed public map, tile events, plants, stock, gold and recharge; relocate runners only. Compares each available type candidate, not the final choice of whether an urgent action takes precedence.' };
const out = process.argv.find(a => a.startsWith('--out='))?.slice(6);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
