// Tactical lane regressions use public information and real engine actions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const M = require('../../shared/maps');
const AI = require('../../shared/ai');
const { newState, tile, plant } = require('./scenarios');

function position({ enemy = [6, 0], types = ['cattail'], gold = 1000, laps = 2 } = {}) {
  const map = M.buildMap({ id: 'strategic-lane-test', name: 'Strategic lanes', start: [0, 0],
    checkpoints: [[10, 0]], requireCheckpoints: true,
    paths: [{ waypoints: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }] });
  D.MAPS[map.id] = map;
  const state = newState({ map, laps });
  state.phase = 'action';
  for (const player of state.players) { player.items = {}; player.gold = gold; player.shopOwned = true; }
  state.players[0].recharge = Object.fromEntries(D.FORTRESSES.filter(def => !types.includes(def.id)).map(def => [def.id, 50]));
  state.players[0].usedItemThisTurn = true;
  state.players[1].tile = tile(state, ...enemy);
  return state;
}
function inspect(state) {
  // Isolate map formations from the new economy scheduler and checkpoint
  // reset plans. The plant helper may have cleared the owner's recharge.
  state.players[state.current].recharge.sunbud = 50;
  state.players[state.current].recharge.twinsun = 50;
  state.players[state.current].recharge.thyme = 50;
  const stats = { trace: true, placementRankings: true };
  const before = JSON.stringify(state);
  const action = AI.decide(state, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(state), before);
  assert.ok(stats.engineCalls <= 192);
  assert.notEqual(AI.apply(state, action), state);
  const alternative = AI.decide({ ...state, rng: (state.rng + 76543) >>> 0,
    config: { ...state.config, seed: 7 } }, { experimentalHard: true });
  assert.deepEqual(alternative, action, 'Strategy must not read future game RNG');
  return { action, stats };
}
const checks = [];
function check(name, run) { const evidence = run(); checks.push({ name, ...evidence }); }
function offered(result, type) { return result.stats.trace.candidates.find(candidate => candidate.action.typeId === type); }
function strategic(result, type) { return offered(result, type)?.components.strategicGarden || 0; }

check('Bamboo retains a permanent checkpoint approach candidate without chasing the nearby runner', () => {
  const state = position();
  const result = inspect(state);
  assert.equal(result.action.typeId, 'cattail');
  assert.ok(strategic(result, 'cattail') > 0);
  const beforeCheckpoint = state.map.tiles.filter(t => t.y === 0 && t.x >= 8 && t.x <= 9);
  const checkpointOffer = result.stats.trace.placements.find(o => o.threatClass === 'permanent' &&
    o.action.typeId === 'cattail' && beforeCheckpoint.some(t => {
      const plot = state.map.plots.find(p => p.id === o.action.plotId);
      const fort = { ...plot, type: 'cattail', owner: 0, facing: o.action.facing };
      return E.coversTile(fort, t.x, t.y, E.effRange(state, fort));
    }));
  assert.ok(checkpointOffer, 'Keep a candidate for the checkpoint even if another map objective ranks above it');
  return { action: result.action, strategicValue: strategic(result, 'cattail') };
});

check('A permanent checkpoint approach survives a runner banking it on this lap', () => {
  const state = position();
  const original = inspect(state);
  state.players[1].cpVisited = { [state.map.checkpoints[0]]: true };
  const result = inspect(state);
  assert.deepEqual(result.stats.trace.lanes, original.stats.trace.lanes);
  assert.ok(result.stats.trace.lanes.some(lane => lane.entries.some(e => e.checkpoint)));
});

check('Witch chooses the approach to a public Hazard/Mixed sequence', () => {
  const state = position({ types: ['witch'], enemy: [2, 0] });
  state.players[1].cpVisited = { [state.map.checkpoints[0]]: true };
  for (let x = 5; x <= 9; x++) state.tileType[tile(state, x, 0)] = x % 2 ? 'mixed' : 'debuff';
  const result = inspect(state);
  assert.equal(result.action.typeId, 'witch');
  assert.ok(strategic(result, 'witch') > 0);
  const quiet = structuredClone(state);
  for (const id of Object.keys(quiet.tileType)) quiet.tileType[id] = 'blank';
  const withoutHazards = inspect(quiet);
  assert.equal(strategic(withoutHazards, 'witch'), 0);
  const cured = structuredClone(state); cured.players[1].items.antidote = 1;
  const withCure = inspect(cured);
  assert.ok(strategic(withCure, 'witch') < strategic(result, 'witch'));
  return { action: result.action, strategicValue: strategic(result, 'witch'), withCure: strategic(withCure, 'witch') };
});

check('Finish defense stops at START and remains useful before it', () => {
  const state = position({ enemy: [0, 9], types: ['cattail', 'repeater'], laps: 1 });
  state.players[1].cpVisited = { [state.map.checkpoints[0]]: true };
  const result = inspect(state);
  const entries = result.stats.trace.lanes.flatMap(lane => lane.entries);
  assert.ok(entries.some(entry => entry.finish));
  assert.ok(entries.every(entry => entry.tile !== state.map.start));
  assert.ok(entries.filter(entry => entry.finish).every(entry => state.map.tiles.find(t => t.id === entry.tile).x === 0));
  assert.ok(strategic(result, 'cattail') > 0);
  return { action: result.action };
});

check('Pushing back does not erase checkpoint ownership in the actual engine', () => {
  let state = position({ enemy: [9, 0] });
  state = plant(state, 'cattail', 10, -1, 'S', 0);
  state.current = 1; state.phase = 'rolled'; state.dice = 1;
  const moved = E.advanceMove(E.commitMove(state), null);
  assert.equal(moved.players[1].tile, tile(state, 8, 0));
  assert.equal(moved.players[1].cpVisited[state.map.checkpoints[0]], true);
});

check('Available wards reduce interception value; old stacks cannot protect a future turn', () => {
  const state = position({ enemy: [7, 0] });
  const unwarded = inspect(state);
  state.players[1].aegisStacks = 2;
  const lingering = inspect(state);
  assert.equal(strategic(lingering, 'cattail'), strategic(unwarded, 'cattail'));
  state.players[1].items.aegis = 2;
  const warded = inspect(state);
  assert.ok(strategic(warded, 'cattail') < strategic(unwarded, 'cattail'));
});

check('Bamboo gains value from ready guns on the forced return route, but not a disabled gun', () => {
  const empty = position({ enemy: [7, 0] });
  empty.map = { ...empty.map, plots: empty.map.plots.filter(p => p.y === -1 && [8, 9].includes(p.x)) };
  const bare = inspect(empty);
  let state = plant(empty, 'repeater', 8, -1, 'S', 0);
  const combined = inspect(state);
  const plot = state.map.plots.find(p => p.x === 9 && p.y === -1);
  const value = result => result.stats.trace.placementRankings.cattail.find(o =>
    o.action.plotId === plot.id && o.action.facing === 'S').mapValue;
  assert.ok(value(combined) > value(bare), 'Compare the SAME emplacement, not winners for different map objectives');
  state.fortresses[0].disabledTurns = 30;
  const disabled = inspect(state);
  assert.ok(value(disabled) < value(combined));
  return { bare: value(bare), combined: value(combined), disabled: value(disabled) };
});

check('Permanent finish defense does not depend on a particular Warp target', () => {
  const state = position({ enemy: [1, 0], types: ['repeater'] });
  state.players[0].tile = tile(state, 0, 8);
  state.players[0].laps = 1;
  state.players[1].items.swap = 1;
  const eligible = inspect(state);
  state.players[0].cpVisited = { [state.map.checkpoints[0]]: true };
  const immune = inspect(state);
  assert.deepEqual(eligible.stats.trace.lanes, immune.stats.trace.lanes);
  assert.ok(immune.stats.trace.lanes.some(lane => lane.entries.some(e => e.finish)));
});

check('Builds a real Bamboo plus Root cluster through consecutive accepted decisions', () => {
  const state = position({ enemy: [10, 7], types: ['cattail', 'repeater', 'witch', 'goopea', 'bramble', 'torch', 'wallnut', 'tallnut'] });
  E.addEffect(state, state.players[1], 'root', 1);
  const first = inspect(state);
  assert.equal(first.action.typeId, 'cattail');
  const built = AI.apply(state, first.action), firstGuard = inspect(built);
  assert.ok(['wallnut', 'tallnut'].includes(firstGuard.action.typeId));
  const guarded = AI.apply(built, firstGuard.action), second = inspect(guarded);
  assert.equal(second.action.typeId, 'bramble');
  const complete = AI.apply(guarded, second.action);
  assert.equal(complete.fortresses.length, 3);
  let witness;
  for (const start of complete.map.tiles) for (let face = 1; face <= 6 && !witness; face++) {
    let crossing = structuredClone(complete);
    crossing.current = 1; crossing.phase = 'rolled'; crossing.dice = face;
    Object.assign(crossing.players[1], { tile: start.id, effects: [], laps: 0,
      cpVisited: { [crossing.map.checkpoints[0]]: true } });
    crossing = E.commitMove(crossing);
    for (let step = 0; crossing.phase === 'move' && step < 20; step++) crossing = E.advanceMove(crossing, null);
    if (E.hasEffect(crossing.players[1], 'root') && crossing.fortresses.filter(f =>
      E.fortDef(f.type).category !== 'wall').every(f => f.cooldownLeft > 0)) {
      assert.equal(crossing.players[1].hp, 285);
      witness = { start: start.id, face, destination: crossing.players[1].tile, hp: crossing.players[1].hp };
    }
  }
  assert.ok(witness, 'Both accepted plants must actually fire in the same real-engine crossing');
  assert.equal(complete.players[0].gold, state.players[0].gold - E.fortDef('cattail').cost - E.fortDef('bramble').cost -
    E.fortDef(firstGuard.action.typeId).cost);
  for (const f of complete.fortresses.filter(f => E.fortDef(f.type).category !== 'wall')) assert.notEqual(E.rocketImpact(complete, f), f);
  assert.equal(firstGuard.stats.trace.fortification.threatClass, 'permanent');
  const threatened = structuredClone(complete);
  threatened.players[1].items.mine = 1;
  const blastGuard = inspect(threatened);
  assert.equal(blastGuard.action.typeId, 'tallnut', 'One Wall charge does not protect both core plants from a Mine');
  const reinforced = AI.apply(threatened, blastGuard.action);
  const wall = reinforced.fortresses.at(-1);
  assert.ok(complete.fortresses.filter(f => E.fortDef(f.type).category !== 'wall').every(f => E.shieldCovers(wall, f)));
  return { sequence: [first.action, firstGuard.action, second.action], witness,
    fortification: firstGuard.stats.trace.fortification, mineResponse: blastGuard.action };
});

check('Cannot promise a companion plant with missing money or recharge', () => {
  const poor = position({ types: ['cattail', 'bramble'], gold: 275 });
  assert.equal(inspect(poor).stats.trace.clusterPlans.length, 0);
  const recharging = position({ types: ['cattail'] });
  assert.equal(inspect(recharging).stats.trace.clusterPlans.length, 0);
});

check('Survival does not inherit finish and checkpoint objectives', () => {
  const state = position();
  state.gameMode = state.config.gameMode = 'survival';
  const result = inspect(state);
  assert.equal(result.stats.trace.lanes.length, 0);
  assert.equal(result.stats.trace.clusterPlans.length, 0);
});

check('A map without checkpoint rules never creates a Warp contingency', () => {
  const state = position({ enemy: [1, 0] });
  state.map = { ...state.map, requireCheckpoints: false };
  state.players[0].tile = tile(state, 0, 8); state.players[0].laps = 1;
  state.players[1].items.swap = 1;
  const result = inspect(state);
  assert.ok(result.stats.trace.lanes.every(lane => lane.entries.every(e => !e.checkpoint)));
});

check('Medium may propose a plant type, but its sampled plot gets normalized to a Hard candidate', () => {
  const state = position({ types: ['cattail', 'repeater', 'bramble', 'goopea', 'snow'] });
  const result = inspect(state);
  const normalized = result.stats.trace.proposalPlacement;
  assert.ok(normalized && normalized.normalized);
  assert.ok(result.stats.trace.candidates.some(candidate =>
    candidate.action.typeId === normalized.normalized.typeId && candidate.action.plotId === normalized.normalized.plotId &&
    candidate.action.facing === normalized.normalized.facing && candidate.preference > 0));
});

if (require.main === module) {
  const report = { source: require('./replay-rules').archiveRules(), checks: checks.length, results: checks };
  const output = process.argv.find(arg => arg.startsWith('--out='))?.slice(6);
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
module.exports = { position, inspect, strategic };
