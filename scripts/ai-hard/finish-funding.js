// Real late-game failure plus controls against indiscriminate shop reserves.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const { hashState } = require('../ai-baseline/runtime');
const { archiveRules } = require('./replay-rules');
const replay = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/shop-loss-race-701-review.json.gz')));
const origin = replay.captures.find(c => c.reason === 'requested-turn' && c.turn === 125 && c.action.typeId === 'torch');
assert.ok(origin);
const rows = [];
function inspect(name, input, verify) {
  const before = hashState(input), stats = { trace: true };
  const action = AI.decide(input, { experimentalHard: true, stats });
  assert.equal(hashState(input), before, name + ' mutated input');
  assert.ok(stats.engineCalls <= 192, name + ' exceeded global budget');
  assert.notEqual(AI.apply(input, action), input, name + ' illegal action');
  verify(action, stats);
  rows.push({ name, action, calls: stats.engineCalls, plan: stats.trace.finishFunding,
    candidates: stats.trace.candidates.map(c => ({ action: c.action, score: c.score,
      finishingPurchase: c.components?.finishingPurchase })) });
}
const base = () => structuredClone(origin.state);
inspect('Keep the verified Gamble while still building an affordable useful wall', base(), (action, stats) => {
  assert.equal(stats.trace.finishFunding.face, 5);
  assert.ok(stats.trace.finishFunding.gain > 0);
  assert.equal(action.typeId, 'wallnut');
  const after = AI.apply(origin.state, action);
  assert.ok(after.players[0].gold + stats.trace.finishFunding.income >= 200);
  const torch = stats.trace.candidates.find(c => c.action.typeId === 'torch');
  assert.ok(torch.components.finishingPurchase < -50);
  assert.equal(stats.trace.candidates.find(c => c.action.typeId === 'wallnut').components.finishingPurchase, 0);
});
let current = base();
for (let step = 0; step < 12; step++) {
  const stats = {}, action = AI.decide(current, { experimentalHard: true, stats });
  assert.ok(stats.engineCalls <= 192);
  if (action.type === 'endTurn') break;
  const next = AI.apply(current, action); assert.notEqual(next, current);
  current = next;
  assert.ok(current.players[0].gold + 145 >= 200, 'Repeated builds spent the finishing money');
  assert.ok(step < 11, 'Decision loop never yields');
}
for (const [name, change] of [
  ['No shop', s => { s.players[0].shopOwned = false; }],
  ['Empty shelf not ready next upkeep', s => { s.players[0].shopStock.gamble = { n: 0, cd: 2 }; }],
  ['Insufficient income plus cash', s => { s.players[0].gold = 0; }],
  ['Already holds Gamble', s => { s.players[0].items.gamble = 1; }],
  ['Missing checkpoint is not a five-step finish', s => { s.players[0].cpVisited = {}; }],
  ['Survival has no finishing purchase reserve', s => { s.gameMode = 'survival'; }],
  ['Root persists across the projected move', s => { E.addEffect(s, s.players[0], 'root', 3, 0); }]
]) {
  const s = base(); change(s);
  inspect(name, s, (_action, stats) => assert.ok(!stats.trace.finishFunding?.face, name));
}
const restocking = base(); restocking.players[0].shopStock.gamble = { n: 0, cd: 1 };
inspect('Actual next-upkeep shelf refill can fund the finish', restocking, (_a, stats) =>
  assert.equal(stats.trace.finishFunding.face, 5));
const spentSlot = base(); spentSlot.players[0].usedItemThisTurn = true;
inspect('The spent big-item slot resets at the actual next upkeep', spentSlot, (_a, stats) =>
  assert.equal(stats.trace.finishFunding.face, 5));
const mined = base();
const center = mined.fortresses.filter(f => f.owner === 0).map(f => ({ owner: 1, x: f.x, y: f.y,
  radius: 1, fuse: 1, damage: 60 })).map(mine => ({ mine,
  lostIncome: E.previewMineImpact(mined, mine).removed.filter(f => f.owner === 0)
    .reduce((sum, f) => sum + (E.fortDef(f.type).income || 0), 0) })).find(c => c.lostIncome > 0);
assert.ok(center);
mined.mines = [center.mine];
mined.players[0].gold = 200 - 145 + center.lostIncome - 1;
inspect('A pending enemy Mine removes next income before the proposed purchase', mined, (_a, stats) =>
  assert.ok(!stats.trace.finishFunding?.face));
const marginalFarm = base(); marginalFarm.players[0].gold = 100;
inspect('An extra farm counts its actual extra income instead of a fixed wallet floor', marginalFarm, (_a, stats) => {
  assert.equal(stats.trace.finishFunding.face, 5);
  const farm = stats.trace.candidates.find(c => c.action.typeId === 'sunbud');
  assert.ok(farm);
  assert.equal(farm.components.finishingPurchase, 0, '50 sun plus 155 next income pays Gamble');
});
const poisoned = base(); poisoned.players[0].hp = 10;
inspect('An immediate lethal Poison cure precedes saving for a purchase', poisoned, action =>
  assert.equal(action.itemId, 'antidote'));
const seeded = base(); seeded.rng = 42; seeded.config.seed = 987;
const stats = {}, a = AI.decide(origin.state, { experimentalHard: true, stats });
assert.deepEqual(AI.decide(seeded, { experimentalHard: true }), a, 'Private RNG changed a public-state decision');
const out = 'docs/ai/hard/finish-funding-checks.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), origin: replay.id, turn: 125,
  checks: rows.length + 2, rows, sequentialBuilds: current.fortresses.length - origin.state.fortresses.length,
  scope: 'Recorded built-in Medium position and explicit negative variants. Checks real purchases/upkeep/expiry, six-face movement valuation, legal cheaper construction, state purity and budget. Projected opponents take no actions; the separate full-game replay is required. No whole-match strength claim.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: rows.length + 2 }));
