// Replay the human's two actions, then isolate the denied defensive reply.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { loadReplayRules, archiveRules } = require('./replay-rules');
const { hashState } = require('../ai-baseline/runtime');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const file = 'server/.data/study/nguyenlong-20261217T132936Z.jsonl';
const [header, ...events] = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
const original = loadReplayRules(header, { preferArchive: true });
let state = header.initial, capture, beforePuff;
for (const event of events) {
  if (event.seq === 958) beforePuff = state;
  state = event.kind === 'human' ? original.G.applyIntent(state, event.action) : event.kind === 'walk'
    ? original.E.advanceMove(state, null) : original.AI.apply(state, event.action);
  assert.equal(hashState(state), event.hash, 'Replay ' + event.seq);
  if (event.seq === 959) capture = state;
}
assert.ok(capture && beforePuff);
const input = { ...E.normalizeFortressIds(structuredClone(capture)), rng: 191219, log: [], simulatedKnockouts: {} };
const mine = input.mines.find(m => m.owner === 0), puff = input.fortresses.find(f => f.plotId === 'p67');
assert.ok(mine && puff?.type === 'puff');
const targets = E.previewMineImpact(input, mine).removed.filter(f => f.owner !== 0);
const owner = targets[0].owner;
assert.ok(targets.every(f => f.owner === owner));
const rows = [];
for (const variant of ['with-puff', 'without-puff']) {
  let s = variant === 'with-puff' ? input : { ...input, fortresses: input.fortresses.filter(f => f.id !== puff.id) };
  // Other seats pass; project the target's real upkeep, funds and recharge.
  while (s.current !== owner) s = E.endTurn(s);
  s = { ...s, phase: 'action' };
  const incomeLost = board => E.previewMineImpact(board, mine).removed.filter(f => f.owner === owner)
    .reduce((n, f) => n + (E.fortDef(f.type).income || 0), 0);
  const baseline = incomeLost(s), replies = [];
  for (const plot of s.map.plots) {
    if (!targets.some(f => Math.max(Math.abs(f.x - plot.x), Math.abs(f.y - plot.y)) <= 1)) continue;
    for (const type of ['wallnut', 'tallnut']) {
      const built = E.buildFortress(s, plot.id, type, 'N');
      if (built !== s) replies.push({ plot: plot.id, type, incomeLost: incomeLost(built),
        cost: s.players[owner].gold - built.players[owner].gold });
    }
  }
  rows.push({ variant, defender: owner, gold: s.players[owner].gold, baseline,
    replies: replies.sort((a, b) => a.incomeLost - b.incomeLost),
    bestIncomeLost: Math.min(baseline, ...replies.map(r => r.incomeLost)) });
}
assert.equal(rows[0].bestIncomeLost, 40);
assert.equal(rows[1].bestIncomeLost, 20);
assert.ok(rows[1].replies.some(r => r.plot === 'p67' && r.incomeLost === 20));
let armed = E.normalizeFortressIds(structuredClone(beforePuff));
armed = E.useItem(armed, 'mine', { x: mine.x, y: mine.y });
const initialArmed = structuredClone(armed), learned = [];
for (let step = 0; step < 12; step++) {
  const stats = { trace: true }, untouched = JSON.stringify(armed);
  const action = AI.decide(armed, { level: 'hard', experimentalHard: true, stats });
  assert.equal(JSON.stringify(armed), untouched);
  assert.ok(stats.engineCalls <= 192);
  if (action.type === 'endTurn') break;
  learned.push({ action, mineDenialPlans: stats.trace.mineDenialPlans });
  const next = AI.apply(armed, action); assert.notEqual(next, armed); armed = next;
  if (action.typeId === 'puff') break;
}
assert.ok(learned.some(r => r.action.typeId === 'puff' && r.action.plotId === 'p67'),
  'After arming the human Mine, Hard must claim the defensive gap, not a generic Puff site');
const negative = structuredClone(initialArmed);
negative.fortresses = negative.fortresses.filter(f => f.plotId !== 'p68');
const alternative = { trace: true };
AI.decide(negative, { level: 'hard', experimentalHard: true, stats: alternative });
assert.equal(alternative.trace.mineDenialPlans.length, 0,
  'The recorded 23-sun wallet cannot pay for a second blocking type');
const rich = structuredClone(negative), own = rich.players[0];
own.gold = 5000; own.effects = []; own.items = {}; own.usedItemThisTurn = true;
own.recharge = Object.fromEntries(['puff', 'pea'].map(type => [type, 0]));
for (const d of require('../../shared/data').FORTRESSES) if (!['puff', 'pea'].includes(d.id)) own.recharge[d.id] = 99;
const farms = rich.fortresses.filter(f => f.owner === 0).reduce((n, f) => n + (E.fortDef(f.type).income || 0), 0);
rich.config.passiveIncome = 395 - farms;
const multi = [];
for (let i = 0; i < 2; i++) {
  const stats = { trace: true }, action = AI.decide(rich, { level: 'hard', experimentalHard: true, stats });
  assert.ok(stats.trace.mineDenialPlans.length > 0);
  assert.ok(['puff', 'pea'].includes(action.typeId));
  const built = AI.apply(rich, action); assert.notEqual(built, rich);
  multi.push({ action, plans: stats.trace.mineDenialPlans });
  Object.assign(rich, built);
}
assert.deepEqual(new Set(multi.map(r => r.action.plotId)), new Set(['p67', 'p68']));
assert.deepEqual(new Set(multi.map(r => r.action.typeId)), new Set(['puff', 'pea']));
const sacrifices = [];
for (const type of ['sunbud', 'pea']) {
  const fixture = structuredClone(initialArmed), actor = fixture.players[0];
  actor.gold = 5000; actor.effects = []; actor.items = {}; actor.usedItemThisTurn = true;
  actor.recharge = Object.fromEntries(require('../../shared/data').FORTRESSES.map(d => [d.id, d.id === type ? 0 : 99]));
  const stats = { trace: true }, action = AI.decide(fixture, { level: 'hard', experimentalHard: true, stats });
  assert.deepEqual(action, { type: 'build', typeId: type, plotId: 'p67', facing: 'N' });
  assert.notEqual(AI.apply(fixture, action), fixture);
  sacrifices.push({ action, plans: stats.trace.mineDenialPlans });
}
const partial = structuredClone(initialArmed), partialActor = partial.players[0];
partial.fortresses = partial.fortresses.filter(f => !['p88', 'p108'].includes(f.plotId));
partialActor.gold = 5000; partialActor.effects = []; partialActor.items = {}; partialActor.usedItemThisTurn = true;
partialActor.recharge = Object.fromEntries(require('../../shared/data').FORTRESSES.map(d =>
  [d.id, ['puff', 'sunbud'].includes(d.id) ? 0 : 99]));
const partialSteps = [];
for (let i = 0; i < 2; i++) {
  const stats = { trace: true }, action = AI.decide(partial, { level: 'hard', experimentalHard: true, stats });
  assert.ok(['p88', 'p108'].includes(action.plotId));
  assert.ok(stats.trace.mineDenialPlans.some(p => p.gain > 0 && p.defenseAfter < p.unopposed),
    'A useful partial clear is allowed while another defensive site remains');
  partialSteps.push({ action, plans: stats.trace.mineDenialPlans });
  const built = AI.apply(partial, action); assert.notEqual(built, partial); Object.assign(partial, built);
}
let defendedPartial = E.endTurn({ ...partial, rng: 191219, log: [], simulatedKnockouts: {} });
assert.equal(defendedPartial.current, owner);
defendedPartial = { ...defendedPartial, phase: 'action' };
const survivingReply = E.buildFortress(defendedPartial, 'p67', 'tallnut', 'N');
assert.notEqual(survivingReply, defendedPartial, 'The remaining defensive reply is actually legal');
const partialIncomeLost = E.previewMineImpact(survivingReply, mine).removed.filter(f => f.owner === owner)
  .reduce((n, f) => n + (E.fortDef(f.type).income || 0), 0);
assert.equal(partialIncomeLost, 20, 'Accept losing one Twin even though a remaining Nut saves the other');
const out = 'docs/ai/hard/mine-puff-study.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), historicalRules: { rules: header.rules, hard: header.hard },
  transitionsVerified: events.length, recorded: { turn: beforePuff.turn,
    sequence: events.filter(e => [958, 959].includes(e.seq)).map(e => ({ seq: e.seq, action: e.action })),
    mine, puff: { plot: puff.plotId, cost: puff.paidCost, life: puff.lifeLeft },
    targets: targets.map(f => ({ type: f.type, plot: f.plotId, owner: f.owner })) }, rows, learned,
  multipleSites: { change: 'Opened p68, then constructed a separate surplus 5000-sun /395-income case with Puff and Pea ready',
    insufficientFundsPlans: alternative.trace.mineDenialPlans, multi },
  sacrifices, partialClear: { change: 'Opened p88/p108, only Puff and Sun ready; p67 remains a defensive reply',
    steps: partialSteps, legalReply: { type: 'tallnut', plotId: 'p67' }, partialIncomeLost },
  conclusion: 'The human first plants Puff p67, then arms Mine (3,1). With current engine rules, blocking p67 removes the only available new Nut site that can save one Twin. The projected single-Nut response reduces lost income from40 to20 without Puff; Puff preserves40 lost income.',
  scope: 'Original replay fully hash-verified. Defensive replies are counterfactuals under current rules with other seats passing, one defender upkeep and at most one newly built Nut. Does not assume the rival actually intended that reply, and does not exclude Rocket/shovel or multi-action responses.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, transitions: events.length, rows: rows.map(r => ({ variant: r.variant,
  bestIncomeLost: r.bestIncomeLost, replies: r.replies.length })), learned: learned.map(r => r.action) }));
