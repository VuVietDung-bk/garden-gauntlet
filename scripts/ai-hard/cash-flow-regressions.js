const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine'), D = require('../../shared/data');
const { newState } = require('./scenarios');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const previous = JSON.parse(fs.readFileSync('docs/ai/hard/strategic-continuation-freeze.json')).source;
const control = loadReplayRules({ schema: 1, ...previous }, { preferArchive: true });
const checks = [];
function check(name, run) { run(); checks.push(name); }
function decide(s) {
  const before = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before); assert.ok(stats.engineCalls <= 192);
  return { action, stats };
}
function oldPosition(id, turn) {
  const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-after/' + id + '.json.gz')));
  return structuredClone(d.samples.find(c => c.turn === turn && c.reason === 'extreme-wealth-with-legal-spending').state);
}
check('Cash costs of two independent 100-sun builds add without a multi-purchase discount', () => {
  const s = newState({ laps: 3 }); s.phase = 'action';
  Object.assign(s.players[0], { gold: 251, items: {}, recharge: Object.fromEntries(D.FORTRESSES
    .filter(d => !['pea', 'witch'].includes(d.id)).map(d => [d.id, 50])) });
  const { stats } = decide(s);
  const first = stats.trace.candidates.find(c => c.action.typeId === 'pea');
  const pair = stats.trace.followUps.find(c => c.first.typeId === 'pea' && c.action.typeId === 'witch');
  assert.ok(first && pair, 'Both real accepted transactions must be present in the trace');
  assert.ok(Math.abs(pair.components.stateAndSun - 2 * first.components.stateAndSun) < 1e-9,
    'Spending 200 must not be charged less than two independent expenses of 100');
});
check('A rich full-board actor funds a useful replacement instead of retaining every farm', () => {
  const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-map/work-race-4-702-AB.json.gz')));
  let s = structuredClone(d.samples.find(c => c.turn === 717 && c.reason === 'extreme-wealth-with-legal-spending').state);
  const r = decide(s);
  assert.notEqual(r.action.type, 'endTurn');
  assert.ok(r.stats.trace.replacementPlans.some(p => p.score > 0) || r.action.type !== 'shovel');
  const openedPlot = r.action.type === 'shovel' ? s.fortresses.find(f => f.id === r.action.fortressId).plotId : null;
  let completed = false;
  for (let step = 0; step < 8; step++) {
    const action = decide(s).action, next = AI.apply(s, action);
    assert.notEqual(next, s);
    assert.notEqual(action.type, 'endTurn', 'Do not dig, abandon the replacement and pass');
    if (action.type === 'build') {
      assert.ok(!E.fortDef(action.typeId).income, 'Do not clear a farm just to rebuild another farm');
      if (openedPlot) assert.equal(action.plotId, openedPlot);
      completed = true; break;
    }
    if (!openedPlot && action.type === 'useItem') { completed = true; break; }
    s = next;
  }
  assert.ok(completed, 'A real follow-through action is required, not only a positive hypothetical score');
});
check('Clears a short Frost to use the last useful site, without buying another unneeded Twin', () => {
  let s = oldPosition('work-race-4-704-AB', 661);
  assert.deepEqual(decide(s).action, { type: 'buyItem', itemId: 'antidote' });
  s = AI.apply(s, decide(s).action);
  assert.deepEqual(decide(s).action, { type: 'useItem', itemId: 'antidote', target: { effect: 'buildlock' } });
  s = AI.apply(s, decide(s).action);
  let opened, built = false;
  for (let step = 0; step < 3; step++) {
    const next = decide(s).action;
    if (next.type === 'shovel') {
      assert.equal(opened, undefined, 'Do not keep digging instead of completing a replacement');
      opened = s.fortresses.find(f => f.id === next.fortressId).plotId;
    } else {
      assert.equal(next.type, 'build');
      assert.ok(!E.fortDef(next.typeId).income, 'Extra farm income must not outrank a useful action at 17k cash/885 income');
      if (opened) assert.equal(next.plotId, opened);
      built = true;
    }
    const result = AI.apply(s, next); assert.notEqual(result, s); s = result;
    if (built) break;
  }
  assert.ok(built, 'A better excavation is allowed only if its real follow-up is built promptly');
});
check('Does not buy a Frost cure simply to accelerate a quiet early farm by one turn', () => {
  let s = newState({ laps: 3 }); s.phase = 'action'; s = E.buyShop(s);
  Object.assign(s.players[0], { gold: 300, items: {} });
  E.addEffect(s, s.players[0], 'buildlock', 1);
  assert.notEqual(decide(s).action.itemId, 'antidote');
});
check('Finds useful map-ranked directions in the actual 17k position with thirty free plots', () => {
  const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-objectives/work-race-2-702-AB.json.gz')));
  let s = structuredClone(d.samples.find(x => x.reason === 'extreme-wealth-with-legal-spending').state);
  assert.equal(s.map.plots.length - s.fortresses.length, 30);
  assert.deepEqual(control.AI.decide(s, { experimentalHard: true }), { type: 'endTurn' });
  const first = decide(s).action;
  assert.notEqual(first.type, 'endTurn');
  let built = false;
  for (let i = 0; i < 4; i++) {
    const a = decide(s).action, next = AI.apply(s, a);
    assert.notEqual(a.type, 'endTurn'); assert.notEqual(next, s);
    if (a.type === 'build' && !E.fortDef(a.typeId).income && E.fortDef(a.typeId).category !== 'decoy') built = true;
    s = next; if (built) break;
  }
  assert.ok(built);
});
check('Replaces a useful farm even with 24 empty plots that cannot fire the only ready gun', () => {
  const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-objectives/work-race-2-702-AB.json.gz')));
  let s = structuredClone(d.samples.find(x => x.reason === 'extreme-wealth-with-legal-spending').state);
  const actor = s.players[s.current];
  Object.assign(actor, { hp: actor.maxHp, effects: [], items: {}, usedItemThisTurn: true,
    recharge: Object.fromEntries(D.FORTRESSES.filter(d => d.id !== 'repeater').map(d => [d.id, 99])) });
  const maxRange = E.fortDef('repeater').range + E.fortDef('torch').buff.range;
  const empty = s.map.plots.filter(p => {
    return !D.FACING_ORDER.some(facing =>
      s.map.tiles.some(t => E.coversTile({ ...p, type: 'repeater', facing }, t.x, t.y, maxRange)));
  }).slice(0, 24);
  assert.equal(empty.length, 24, 'Constructed broad-map counterexample needs 24 unusable empty plots');
  const open = new Set(empty.map(p => p.id));
  s.fortresses = s.fortresses.filter(f => !open.has(f.plotId));
  const occupied = new Set(s.fortresses.map(f => f.plotId));
  for (const p of s.map.plots) if (!open.has(p.id) && !occupied.has(p.id)) s.fortresses.push({
    id: 'inert-' + p.id, plotId: p.id, x: p.x, y: p.y, type: 'puff', owner: 1,
    facing: 'N', cooldownLeft: 0, disabledTurns: 99, usesLeft: 0, lifeLeft: 99, shieldLeft: 0 });
  assert.equal(s.map.plots.length - s.fortresses.length, 24);
  assert.deepEqual(control.AI.decide(s, { experimentalHard: true }), { type: 'endTurn' });
  const first = decide(s).action;
  assert.equal(first.type, 'shovel');
  const plot = s.fortresses.find(f => f.id === first.fortressId).plotId;
  s = AI.apply(s, first);
  const build = decide(s).action;
  assert.equal(build.type, 'build'); assert.equal(build.typeId, 'repeater'); assert.equal(build.plotId, plot);
  assert.notEqual(AI.apply(s, build), s);
});
const report = { source: archiveRules(), control: previous, checks,
  scope: 'Includes an actual 30-free-plot position and a separate explicitly constructed 24-free-plot counterexample with only Repeater ready and no empty plot in its range. The constructed case changes occupancy/status/readiness and is not a replayed human or benchmark action.' };
fs.writeFileSync('docs/ai/hard/cash-flow-regressions.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
