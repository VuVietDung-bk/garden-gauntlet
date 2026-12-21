const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const { newState } = require('./scenarios');
const { archiveRules } = require('./replay-rules');
const saved = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/plant-budget-decision-inputs.json.gz')));
const checks = [], traces = [];
function check(name, run) { run(); checks.push(name); }
function decide(s) {
  const before = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before);
  assert.ok(stats.engineCalls <= 192);
  assert.deepEqual(AI.decide({ ...s, rng: 42, config: { ...s.config, seed: 7 } }, { experimentalHard: true }), action);
  assert.notEqual(AI.apply(s, action), s);
  traces.push({ turn: s.turn, seat: s.current, gold: s.players[s.current].gold, action, stats });
  return action;
}
const copy = key => structuredClone(saved.inputs[key].state);

check('Builds and fires a legal Banana before the second rival can finish', () => {
  let s = copy('work-2v2-4-625-AB:2651');
  const build = decide(s);
  assert.equal(build.type, 'build'); assert.equal(build.typeId, 'cactus');
  s = AI.apply(s, build);
  const shot = decide(s);
  assert.equal(shot.type, 'fireSniper'); assert.equal(shot.targetPlayerId, 2);
  s = AI.apply(s, shot);
  assert.equal(s.players[2].tile, 't106'); assert.equal(s.players[0].gold, 501);
});
check('Stops the actual 25-HP finisher even when a distant teammate acts before that rival', () => {
  const data = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-finance/work-2v2-4-704-BA.json.gz')));
  let s = structuredClone(data.samples.find(x => x.reason === 'ending-with-available-lethal-shot-on-finisher').state);
  const g = require('./geometry').geometry(s.map), actor = s.current;
  assert.equal(actor, 1); assert.equal(s.turn, 374);
  assert.equal(s.players[2].team, s.players[actor].team);
  assert.equal(g.toWin(s, s.players[2]), 133);
  assert.equal(g.toWin(s, s.players[3]), 4);
  const build = decide(s);
  assert.equal(build.type, 'build'); assert.equal(build.typeId, 'cactus');
  s = AI.apply(s, build);
  const shot = decide(s);
  assert.equal(shot.type, 'fireSniper'); assert.equal(shot.targetPlayerId, 3);
  s = AI.apply(s, shot);
  assert.equal(s.players[3].tile, 't153'); assert.equal(g.toWin(s, s.players[3]), 16);
});
check('Keeps the finishing-shot purchase legal under Fog, recharge and insufficient funds', () => {
  for (const condition of ['fog', 'recharge', 'funds']) {
    const s = copy('work-2v2-4-625-AB:2651'), actor = s.players[s.current];
    if (condition === 'fog') E.addEffect(s, actor, 'nosniper', 3);
    if (condition === 'recharge') actor.recharge.cactus = 3;
    if (condition === 'funds') actor.gold = 399;
    const action = decide(s);
    assert.ok(action.type !== 'build' || action.typeId !== 'cactus');
  }
});
check('Buys and executes a useful Warp in the 17,533-sun 2v2 position', () => {
  let s = copy('work-2v2-4-631-BA:4800');
  const buy = decide(s); assert.deepEqual(buy, { type: 'buyItem', itemId: 'swap' });
  s = AI.apply(s, buy);
  const use = decide(s); assert.equal(use.itemId, 'swap'); assert.equal(use.target.playerId, 0);
  const exchanged = AI.apply(s, use);
  assert.equal(exchanged.players[1].tile, 't102'); assert.equal(exchanged.players[1].gold, 17033);
});
check('Buys one Berry and clears Root while retaining the actual Snow/Puff budget', () => {
  let s = copy('work-race-2-622-AB:714');
  const buy = decide(s); assert.deepEqual(buy, { type: 'buyItem', itemId: 'heal' });
  s = AI.apply(s, buy);
  assert.deepEqual(decide(s), { type: 'useItem', itemId: 'heal', target: null });
  s = AI.apply(s, decide(s));
  assert.deepEqual(decide(s), { type: 'useItem', itemId: 'antidote', target: { effect: 'root' } });
  s = AI.apply(s, decide(s));
  assert.equal(s.players[0].hp, 95); assert.equal(s.players[0].gold, 147);
  s = E.buildFortress(s, 'p451', 'snow', 'S');
  s = E.buildFortress(s, 'p439', 'puff', 'N');
  assert.equal(s.players[0].gold, 17);
});
check('Has a concrete reclamation plan when all plots are filled and Warp is immune', () => {
  const s = copy('work-2v2-4-631-BA:4800');
  const occupied = new Set(s.fortresses.map(f => f.plotId));
  for (const p of s.map.plots.filter(p => !occupied.has(p.id))) s.fortresses.push({
    id: 'late-fixture-' + p.id, plotId: p.id, x: p.x, y: p.y, type: 'sunbud', owner: 0,
    facing: 'N', cooldownLeft: 0, disabledTurns: 0, shieldLeft: 0 });
  for (const p of s.players.filter(p => p.team !== s.players[s.current].team))
    p.cpVisited = Object.fromEntries(s.map.checkpoints.map(id => [id, true]));
  const action = decide(s);
  assert.ok(action.type === 'shovel' || action.type === 'buyItem' && ['rocket', 'mine'].includes(action.itemId),
    'Full board requires opening a useful plot, not a pass or unrelated medicine');
});

check('Buys one finishing Aegis to stop five lost steps, without paying for an unnecessary second layer', () => {
  const inputs = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/race-705-finishing-inputs.json.gz')));
  let s = structuredClone(inputs.captures.find(c => c.reason === 'requested-turn' && c.turn === 110 && c.state.phase === 'roll').state);
  assert.deepEqual(decide(s), { type: 'buyItem', itemId: 'aegis' });
  s = AI.apply(s, decide(s));
  assert.deepEqual(decide(s), { type: 'useItem', itemId: 'aegis', target: null });
  s = AI.apply(s, decide(s));
  assert.deepEqual(decide(s), { type: 'roll' }, 'The second layer adds no useful movement on this low-damage lane');
  assert.equal(s.players[s.current].gold, 172);
});

check('Does not buy a finishing ward when the current gun cooldowns make it useless', () => {
  const inputs = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/race-705-finishing-inputs.json.gz')));
  const s = structuredClone(inputs.captures.find(c => c.reason === 'requested-turn' && c.turn === 106 && c.state.phase === 'roll').state);
  assert.deepEqual(decide(s), { type: 'roll' });
});

check('Escapes a control corridor before the final checkpoint instead of gating protection by distance', () => {
  const inputs = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/race-701-stall-inputs.json.gz')));
  let s = structuredClone(inputs.captures.find(c => c.reason === 'requested-turn' && c.turn === 119 && c.state.phase === 'roll').state);
  assert.deepEqual(decide(s), { type: 'buyItem', itemId: 'aegis' });
  s = AI.apply(s, decide(s));
  assert.deepEqual(decide(s), { type: 'useItem', itemId: 'aegis', target: null });
});

check('Uses the cheaper purchased Root cure when it provides the same movement as an Aegis', () => {
  let s = newState({ laps: 2 });
  s = E.buyShop(s);
  Object.assign(s.players[0], { gold: 300, items: {} });
  E.addEffect(s, s.players[0], 'root', 1);
  assert.deepEqual(decide(s), { type: 'buyItem', itemId: 'antidote' });
  s = AI.apply(s, decide(s));
  assert.deepEqual(decide(s), { type: 'useItem', itemId: 'antidote', target: { effect: 'root' } });
});

const matrix = [];
for (const file of fs.readdirSync('docs/ai/hard/observations-before').filter(f => f.endsWith('.json.gz'))) {
  const d = JSON.parse(gunzipSync(fs.readFileSync(path.join('docs/ai/hard/observations-before', file))));
  for (const sample of d.samples.filter(s => s.reason === 'extreme-wealth-with-legal-spending')) {
    const s = sample.state, stats = { trace: true };
    const action = AI.decide(s, { experimentalHard: true, stats });
    assert.notEqual(AI.apply(s, action), s);
    matrix.push({ match: d.setup.id, turn: s.turn, seat: s.current, tail: sample.tail,
      gold: sample.gold, freePlots: sample.freePlots, previousAction: sample.action, action,
      stillPasses: action.type === 'endTurn', calls: stats.engineCalls,
      selectedWarpPlan: stats.trace.warpPurchases, replacementPlans: stats.trace.replacementPlans });
  }
}
const report = { source: archiveRules(), checks, traces, matrix,
  note: 'Recorded-position regressions and a diagnostic matrix, not a full-match strength or professional-play acceptance.' };
fs.writeFileSync('docs/ai/hard/late-game-regressions.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks: checks.length, matrix: matrix.length,
  stillPasses: matrix.filter(r => r.stillPasses).length, checksPassed: checks }, null, 2));
