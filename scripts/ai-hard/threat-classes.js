// Inspect the user's actual immediate Chard opportunity, preserving replay truth.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gzipSync } = require('node:zlib');
const E = require('../../shared/engine'), AI = require('../../shared/ai');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules, archiveRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const file = 'server/.data/study/nguyenlong-20261217T132936Z.jsonl';
const [header, ...events] = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
const historical = loadReplayRules(header, { preferArchive: true });
let state = header.initial, capture;
for (const event of events) {
  if (event.kind === 'human' && event.action.a === 'build' && event.action.typeId === 'chard' && event.action.plotId === 'p291') {
    const input = E.normalizeFortressIds(structuredClone(state)), actor = input.players[input.current];
    actor.aiLevel = 'hard';
    const stats = { trace: true }, before = JSON.stringify(input);
    const action = AI.decide(input, { experimentalHard: true, stats });
    assert.equal(JSON.stringify(input), before);
    assert.ok(stats.engineCalls <= 192);
    capture = { state: input, recorded: event.action, proposed: action, stats };
  }
  state = event.kind === 'human' ? historical.G.applyIntent(state, event.action) : event.kind === 'walk'
    ? historical.E.advanceMove(state, null) : historical.AI.apply(state, event.action);
  assert.equal(hashState(state), event.hash, 'Replay divergence at ' + event.seq);
}
assert.ok(capture);
const immediate = capture.stats.trace.placements.find(p => p.threatClass === 'immediate' && p.action.typeId === 'chard');
assert.deepEqual(immediate.action, { type: 'build', typeId: 'chard', plotId: 'p291', facing: 'N' });
assert.ok(immediate.opportunity.targets.some(t => t.playerId === 1 && t.hitChance === 1 && t.meanLostSteps === 5));
const moved = structuredClone(capture.state), movedStats = { trace: true };
moved.players[1].tile = 't70';
AI.decide(moved, { experimentalHard: true, stats: movedStats });
assert.ok(!movedStats.trace.placements.some(p => p.threatClass === 'immediate' && p.action.plotId === 'p291' &&
  p.opportunity.targets.some(t => t.playerId === 1)), 'The Chard interception must expire when its target leaves the window');
function endpoints(start, face) {
  const queue = [E.commitMove(E.rollDice({ ...start, rng: 17032026, log: [], simulatedKnockouts: {} }, face))], ends = [];
  for (let i = 0; i < queue.length; i++) {
    assert.ok(i < 1000);
    const s = queue[i];
    if (!['move', 'fork'].includes(s.phase)) {
      const p = s.players[1];
      ends.push({ tile: p.tile, remaining: geometry(s.map).toWin(s, p), hp: p.hp, gold: p.gold, effects: p.effects,
        knockedOut: s.simulatedKnockouts[1] || 0 });
    } else for (const choice of s.phase === 'fork' ? s.pending.forkOptions : [null]) queue.push(E.advanceMove(s, choice));
  }
  return ends;
}
const plain = E.endTurn(capture.state), built = E.endTurn(AI.apply(capture.state, immediate.action));
assert.equal(plain.current, 1); assert.equal(built.current, 1);
const probes = [1, 2, 3, 4, 5, 6].map(face => ({ face, plain: endpoints(plain, face), chard: endpoints(built, face) }));
for (const p of probes) for (const a of p.plain) for (const b of p.chard) {
  assert.equal(b.remaining - a.remaining, 5, 'Actual retraversal must preserve the five-step delay');
  if (p.face >= 3) {
    assert.equal(a.hp - b.hp, 15);
    assert.ok(b.effects.some(e => e.effect === 'root') && b.effects.some(e => e.effect === 'poison'));
  }
}
const report = { source: archiveRules(), transitionsVerified: events.length, capture, probes,
  negativeControl: { movedPlayer: 1, destination: 't70', placements: movedStats.trace.placements },
  probeAssumptions: 'Engine counterfactual: all six dice and selectable forks, fixed separate public land-event seed, next rival makes no purchases or item uses. Endpoint progress can differ from the initial five-step push because the remaining move retraverses guns and events.',
  note: 'AI suggestions and opportunity scores are counterfactual on the actual public position, not recorded human actions. The original replay is independently hash-verified.' };
fs.writeFileSync('docs/ai/hard/threat-classes-human.json.gz', gzipSync(JSON.stringify(report)));
console.log(JSON.stringify({ turn: capture.state.turn, recorded: capture.recorded, proposed: capture.proposed,
  calls: capture.stats.engineCalls,
  chard: capture.stats.trace.placements.filter(p => p.action.typeId === 'chard'),
  probes: probes.map(p => ({ face: p.face, plain: p.plain.map(e => [e.tile, e.hp, e.remaining]),
    chard: p.chard.map(e => [e.tile, e.hp, e.remaining]) })) }, null, 2));
