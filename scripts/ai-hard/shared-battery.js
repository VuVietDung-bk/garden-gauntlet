// A constructed position on built-in Large: two enemies share a real battery.
// Validate sequential engine outcomes, rather than granting the second enemy
// fresh guns from an independently reset forecast.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const E = require('../../shared/engine'), AI = require('../../shared/ai');
const { hashState } = require('../ai-baseline/runtime');
const { geometry } = require('./geometry');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const fixture = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/shared-battery-input.json.gz')));
const old = loadReplayRules({ schema: 1, ...fixture.source }, { preferArchive: true });
function decide(ai, state) {
  const before = hashState(state), stats = { trace: true };
  const action = ai.decide(state, { experimentalHard: true, stats });
  assert.equal(hashState(state), before, 'Decision must not consume real gun readiness');
  assert.ok(stats.engineCalls <= 192);
  return { action, calls: stats.engineCalls, defense: stats.trace.immediateDefense };
}
function cross(state, id) {
  assert.equal(state.current, id);
  state = E.commitMove(E.rollDice(state, 6));
  for (let n = 0; ['move', 'fork'].includes(state.phase); n++) {
    assert.ok(n < 30);
    const player = state.players[id], graph = geometry(state.map);
    const choice = state.phase === 'fork' ? [...state.pending.forkOptions].sort((a, b) =>
      graph.toWin(state, { ...player, tile: a }) - graph.toWin(state, { ...player, tile: b }))[0] : null;
    state = E.advanceMove(state, choice);
  }
  return state;
}
const previous = decide(old.AI, fixture.state);
assert.equal(previous.action.typeId, 'wallnut');
assert.ok(previous.defense.forecasts.every(f => f.canWin === false));
const first = cross(E.endTurn(old.AI.apply(fixture.state, previous.action)), 1);
assert.equal(first.winner, null);
assert.equal(first.players[1].tile, first.players[1].lastCheckpoint);
const spent = first.fortresses.filter(f => f.cooldownLeft > (fixture.state.fortresses.find(g => g.id === f.id)?.cooldownLeft || 0));
assert.equal(spent.length, 3);
const second = cross(E.endTurn(first), 2);
assert.equal(second.winner, 2, 'The second enemy really crosses the spent battery');
const current = decide(AI, fixture.state);
assert.equal(current.action.typeId, 'thyme');
assert.equal(current.defense.forecasts[0].canWin, false);
assert.equal(current.defense.forecasts[1].canWin, true);
assert.equal(current.defense.forecasts[1].earlierChanges, 3);
let saved = AI.apply(fixture.state, current.action);
saved = cross(E.endTurn(saved), 1);
saved = cross(E.endTurn(saved), 2);
assert.equal(saved.winner, null, 'The paid rewind prevents either immediate crossing');
const controls = [];
for (const reason of ['uncurable-root', 'earlier-runner-far-away']) {
  const state = structuredClone(fixture.state);
  if (reason === 'uncurable-root') E.addEffect(state, state.players[1], 'root', 3, 0);
  else state.players[1].tile = 't153';
  const result = decide(AI, state);
  assert.ok(result.defense.forecasts.every(f => f.canWin === false), reason);
  assert.equal(result.defense.selected, null, reason + ': do not invent spent guns');
  let actual = cross(E.endTurn(state), 1);
  actual = cross(E.endTurn(actual), 2);
  assert.equal(actual.winner, null, 'Fresh guns still stop the later enemy');
  controls.push({ reason, ...result });
}
const seeded = structuredClone(fixture.state); seeded.rng = 999; seeded.config.seed = 987;
assert.deepEqual(decide(AI, seeded).action, current.action);
const out = 'docs/ai/hard/shared-battery-checks.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), fixtureSource: fixture.source,
  previous, actualPrevious: { firstReset: first.players[1].tile, spent: spent.map(f => ({ id: f.id, cooldown: f.cooldownLeft })),
    secondWinner: second.winner, secondHp: second.players[2].hp }, current, controls,
  privateRngIndependent: true,
  scope: 'Constructed built-in Large position, not a measured game. Worst spent readiness across bounded completed continuations is conservative; unknown shared interceptions remain inconclusive. No claim of exhaustive joint search or intervening enemy purchases/attacks.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: 5 }));
