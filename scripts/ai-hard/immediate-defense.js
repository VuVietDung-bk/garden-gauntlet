// Actual loss positions plus legal negative controls for the immediate deadline.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const E = require('../../shared/engine'), AI = require('../../shared/ai');
const { archiveRules } = require('./replay-rules');
const { hashState } = require('../ai-baseline/runtime');
const { geometry } = require('./geometry');
const rows = [];
function origin(id, turn, type) {
  const r = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/funding-reviews/' + id + '.json.gz')));
  const c = r.captures.find(c => c.reason === 'requested-turn' && c.turn === turn && c.action.typeId === type);
  assert.ok(c); return structuredClone(c.state);
}
function decision(s) {
  const before = hashState(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(hashState(s), before);
  assert.ok(stats.engineCalls <= 192);
  assert.notEqual(AI.apply(s, action), s);
  return { action, stats };
}
function check(name, s, verify) {
  const result = decision(s); verify(result, s);
  rows.push({ name, action: result.action, calls: result.stats.engineCalls,
    defense: result.stats.trace.immediateDefense });
  return result;
}
function teamPosition() { return origin('work-2v2-4-704-AB', 413, 'wallnut'); }
check('FFA: sees both rivals behind the harmless next seat and retains the reset fallback',
  origin('work-race-4-701-AB', 201, 'chard'), ({ action, stats }) => {
    assert.equal(action.typeId, 'thyme');
    assert.deepEqual(stats.trace.immediateDefense.targets, [2, 3]);
    assert.ok(stats.trace.immediateDefense.plans.some(p => p.sequence[0].typeId === 'thyme' && p.preventsAll));
    assert.ok(stats.trace.immediateDefense.plans.some(p => p.sequence[0].typeId === 'chard' && !p.preventsAll &&
      p.forecasts.some(f => f.ward && f.stacks === 1 && f.canWin)));
  });
check('FFA: one-step START victory gets Thyme rather than guns firing after victory',
  origin('work-race-4-703-AB', 221, 'pea'), ({ action, stats }) => {
    assert.equal(action.typeId, 'thyme');
    assert.deepEqual(stats.trace.immediateDefense.targets, [1, 2]);
  });
const base = teamPosition();
const first = check('2v2: pays for nonlethal Launcher plus existing approach fire before a Wall', base,
  ({ action, stats }) => {
    assert.equal(action.typeId, 'cactus');
    const plan = stats.trace.immediateDefense.plans.find(p => p.preventsAll);
    assert.deepEqual(plan.sequence.map(a => a.type), ['build', 'fireSniper']);
    assert.equal(plan.sequence[1].targetPlayerId, 2);
  });
const built = AI.apply(base, first.action);
const second = check('Immediately completes the paid shot rather than spending the follow-up on fortification', built,
  ({ action }) => { assert.equal(action.type, 'fireSniper'); assert.equal(action.targetPlayerId, 2); });
const shot = { ...AI.apply(built, second.action), simulatedKnockouts: {} };
assert.equal(shot.players[2].hp, 75);
const crossings = [];
for (const ward of [false, true]) for (let face = 1; face <= 6; face++) {
  let s = E.endTurn(E.endTurn(shot)); assert.equal(s.current, 2);
  assert.equal(E.itemBuyBlock(s, 'heal'), 'stock');
  assert.equal(E.itemBuyBlock(s, 'aegis'), 'stock');
  if (ward) { s = E.useItem(s, 'aegis', null); assert.equal(s.players[2].aegisStacks, 1); }
  s = E.commitMove(E.rollDice(s, face));
  for (let step = 0; ['move', 'fork'].includes(s.phase); step++) {
    assert.ok(step < 30);
    const choice = s.phase === 'fork' ? [...s.pending.forkOptions].sort((a, b) => {
      const g = geometry(s.map), p = s.players[2];
      return g.toWin(s, { ...p, tile: a }) - g.toWin(s, { ...p, tile: b });
    })[0] : null;
    s = E.advanceMove(s, choice);
  }
  assert.notEqual(s.winner, 2, 'A shot plus real pre-START damage stops every tested face');
  if (ward && face >= 3) assert.ok(s.simulatedKnockouts[2]);
  crossings.push({ ward, face, winner: s.winner, tile: s.players[2].tile, hp: s.players[2].hp,
    knockedOut: !!s.simulatedKnockouts[2] });
}
for (const [name, modify] of [
  ['A held second Aegis invalidates the proposed damage interception', s => { s.players[2].items.aegis = 2; }],
  ['A held Berry is a real defensive reply, not assumed absent', s => { s.players[2].items.heal = 1; }]
]) {
  const s = teamPosition(); modify(s);
  check(name, s, ({ stats }) => {
    const plans = stats.trace.immediateDefense.plans.filter(p => p.sequence[0].typeId === 'cactus');
    assert.ok(plans.length);
    assert.ok(plans.every(p => !p.preventsAll));
    assert.notEqual(stats.trace.immediateDefense.selected?.typeId, 'cactus');
  });
}
const fog = teamPosition(); E.addEffect(fog, fog.players[0], 'nosniper', 2, 0);
check('Fog does not manufacture a usable Launcher shot', fog, ({ stats }) =>
  assert.ok(stats.trace.immediateDefense.plans.every(p => p.sequence[0].typeId !== 'cactus')));
check('The real 280-sun case does not invent 400 sun or a ready Thyme',
  origin('work-2v2-4-703-AB', 309, 'wallnut'), ({ action, stats }) => {
    assert.notEqual(action.typeId, 'cactus'); assert.notEqual(action.typeId, 'thyme');
    assert.equal(stats.trace.immediateDefense.selected, null);
  });
const friendlyFirst = teamPosition(); friendlyFirst.current = 3; friendlyFirst.turn = 412;
friendlyFirst.players[3].gold = 1000; delete friendlyFirst.players[3].recharge.thyme;
check('An ally acts next: do not reset them for a rival beyond their defensive decision', friendlyFirst,
  ({ stats }) => assert.equal(stats.trace.immediateDefense, undefined));
const rooted = teamPosition();
rooted.players[2].items = {};
for (const id of ['aegis', 'antidote', 'heal']) rooted.players[2].shopStock[id] = { n: 0, cd: 4 };
E.addEffect(rooted, rooted.players[2], 'root', 3, 0);
check('A Root that cannot be removed prevents the threat without another purchase', rooted, ({ stats }) => {
  assert.ok(stats.trace.immediateDefense.forecasts.every(f => !f.canWin));
  assert.equal(stats.trace.immediateDefense.selected, null);
});
function addExisting(s, type, plot, facing = 'N') {
  const stage = structuredClone(s), cash = stage.players[0].gold, recharge = { ...stage.players[0].recharge };
  stage.players[0].gold = 10000; delete stage.players[0].recharge[type];
  const built = E.buildFortress(stage, plot.id, type, facing);
  assert.ok(built !== stage, 'Constructed fixture must use a legal build at ' + plot.id);
  built.players[0].gold = cash; built.players[0].recharge = recharge;
  return built;
}
function removeFriendlyAttacks(s) {
  s.fortresses = s.fortresses.filter(f => s.players[f.owner].team !== s.players[0].team ||
    !E.fortDef(f.type).damage && !E.fortDef(f.type).fx && !E.fortDef(f.type).instakill && !E.fortDef(f.type).global);
  return s;
}
let startOnly = removeFriendlyAttacks(teamPosition());
const start = startOnly.map.tiles.find(t => t.id === startOnly.map.start);
const below = startOnly.map.plots.find(p => p.x === start.x && p.y === start.y + 1);
assert.ok(below);
startOnly.fortresses = startOnly.fortresses.filter(f => f.plotId !== below.id);
startOnly = addExisting(startOnly, 'chomper', below);
check('A lethal plant covering START cannot be credited after the win check', startOnly, ({ stats }) => {
  const plans = stats.trace.immediateDefense.plans.filter(p => p.sequence[0].typeId === 'cactus');
  assert.ok(plans.length); assert.ok(plans.every(p => !p.preventsAll));
});
let two = removeFriendlyAttacks(teamPosition()); two.players[2].hp = 220;
for (let i = 0; i < 2; i++) {
  const plot = two.map.plots.find(p => !two.fortresses.some(f => f.plotId === p.id));
  two = addExisting(two, 'cactus', plot);
}
check('Two already-owned ready Launchers form a legal same-turn interception', two, ({ action, stats }) => {
  assert.equal(action.type, 'fireSniper');
  assert.equal(action.targetPlayerId, 2);
  assert.ok(stats.trace.immediateDefense.plans.some(p => p.preventsAll && p.sequence.length === 2));
  const first = AI.apply(two, action), second = decision(first).action;
  assert.equal(second.type, 'fireSniper');
  assert.equal(second.targetPlayerId, 2);
  const stopped = AI.apply(first, second);
  assert.equal(stopped.players[2].tile, stopped.players[2].lastCheckpoint);
  assert.ok(stopped.players[2].maxHp > two.players[2].maxHp, 'The second accepted shot really caused a reset');
});
const seeded = structuredClone(base); seeded.rng = 42; seeded.config.seed = 987;
assert.deepEqual(decision(seeded).action, first.action, 'Private RNG cannot select a different emergency action');
const out = 'docs/ai/hard/immediate-defense-checks.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), rows, crossings,
  privateRngIndependent: true,
  scope: 'Recorded built-in loss positions plus explicitly constructed negative variants. Real purchases, stock, upkeep, slots, legal builds and engine crossings. Other seats pass in crossing tests; full-match replay/Work comparison is separate. No claim of an exhaustive game-theoretic search.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: rows.length + 1, crossings: crossings.length }));
