// A real staged plan that looked profitable, then abandoned its second purchase.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { loadReplayRules } = require('./replay-rules');
const input = 'docs/ai/hard/race-705-map-review.json.gz';
const replay = JSON.parse(gunzipSync(fs.readFileSync(input)));
const old = loadReplayRules({ schema: 1, ...replay.source }, { preferArchive: true }), E = old.E;
const c = replay.captures.find(c => c.reason === 'requested-turn' && c.turn === 112 && c.action.typeId === 'pea');
assert.ok(c);
const plan = c.trace.followUps.find(p => JSON.stringify(p.first) === JSON.stringify(c.action) && p.action.typeId === 'witch');
assert.ok(plan && plan.score > 0);
const first = old.AI.apply(c.state, c.action), pair = old.AI.apply(first, plan.action);
assert.notEqual(first, c.state); assert.notEqual(pair, first);
const stats = { trace: true }, next = old.AI.decide(first, { experimentalHard: true, stats });
assert.equal(next.type, 'endTurn');
const gold = s => s.players[s.current].gold;
const cost1 = gold(c.state) - gold(first), cost2 = gold(first) - gold(pair);
assert.equal(cost1, 100); assert.equal(cost2, 100);
const clipped = cost => -5 * Math.min(1, cost / 104);
const coupon = clipped(cost1 + cost2) - clipped(cost1) - clipped(cost2);
assert.ok(plan.score - coupon < 0);
const oldIds = new Set(c.state.fortresses.map(f => f.id)), added = pair.fortresses.filter(f => !oldIds.has(f.id));
function endpoints(start, face) {
  const s = E.endTurn({ ...start, rng: 17032026, log: [], simulatedKnockouts: {} });
  assert.equal(s.current, 0);
  const queue = [E.commitMove(E.rollDice(s, face))], results = [];
  for (let i = 0; i < queue.length; i++) {
    assert.ok(i < 1000);
    const current = queue[i], p = current.players[0];
    if (!['move', 'fork'].includes(current.phase)) {
      results.push({ tile: p.tile, laps: p.laps, hp: p.hp, effects: p.effects, winner: current.winner,
        newPlants: added.map(f => ({ type: f.type, cooldown: current.fortresses.find(x => x.id === f.id)?.cooldownLeft })) });
    } else for (const choice of current.phase === 'fork' ? current.pending.forkOptions : [null]) queue.push(E.advanceMove(current, choice));
  }
  return results;
}
const probes = [1, 2, 3, 4, 5, 6].map(face => ({ face, plain: endpoints(c.state, face), pair: endpoints(pair, face) }));
for (const p of probes) {
  assert.deepEqual(p.pair.map(({ newPlants, ...state }) => state), p.plain.map(({ newPlants, ...state }) => state));
  assert.ok(p.pair.every(e => e.newPlants.every(f => f.cooldown === 0)), 'Neither added plant should fire in this final approach');
}
const report = { source: replay.source, input, turn: c.turn, first: c.action, second: plan.action,
  costs: [cost1, cost2], predictedPairScore: plan.score, actualNext: next,
  priceCouponFromClipping: coupon, pairScoreWithoutCoupon: plan.score - coupon, probes,
  assumptions: 'Exact archived policy on the recorded public state. Engine probes enumerate six dice/all selectable forks, with a separate fixed land-event seed and no rival purchases/item uses. They prove this pair adds no effect on that next move, not that passing could win the already losing whole match.' };
fs.writeFileSync('docs/ai/hard/plan-accounting-proof.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ first: report.first, second: report.second, next, cost1, cost2,
  predictedPairScore: plan.score, coupon, correctedPair: report.pairScoreWithoutCoupon,
  engineCounterfactual: 'Same rival endpoints on all six dice; neither new plant fires' }, null, 2));
