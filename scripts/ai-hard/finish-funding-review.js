// Explain a lost finishing purchase using a single, prefix-verified intervention.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const files = {
  original: 'docs/ai/hard/shop-loss-race-701-review.json.gz',
  intervention: 'docs/ai/hard/shop-loss-race-701-pass.json.gz'
};
const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const original = read(files.original), changed = read(files.intervention);
assert.equal(original.id, changed.id);
assert.deepEqual(original.executedHardSource, changed.executedHardSource);
const { E } = loadReplayRules({ schema: 1, ...original.executedHardSource }, { preferArchive: true });
const expected = changed.intervention;
const actual = original.captures.find(c => c.reason === 'requested-turn' && c.turn === expected.turn &&
  JSON.stringify(c.action) === JSON.stringify(expected.expectedAction));
const altered = changed.captures.find(c => c.reason === 'single-action-override');
assert.ok(actual && altered);
assert.equal(hashState(actual.state), hashState(altered.state), 'Exact decision prefix');
assert.deepEqual(altered.action, { type: 'endTurn' });
assert.deepEqual(altered.originalAction, actual.action);
const s = actual.state, actor = s.players[s.current];
assert.equal(geometry(s.map).toWin(s, actor), 5);
const torch = s.map.plots.find(p => p.id === actual.action.plotId);
const partners = s.fortresses.filter(f => f.owner === actor.id && f.type === 'pea' &&
  Math.max(Math.abs(f.x - torch.x), Math.abs(f.y - torch.y)) <= 1);
assert.equal(partners.length, 3, 'This Torch supports a real formation');
const cost = E.fortressCost(s, actor.id, 'torch');
const nextRoll = replay => replay.captures.find(c => c.reason === 'requested-turn' &&
  c.turn === expected.turn + 2 && c.state.phase === 'roll').state;
const a = nextRoll(original), b = nextRoll(changed);
assert.equal(b.players[actor.id].gold - a.players[actor.id].gold, cost);
assert.equal(E.itemBuyBlock(a, 'gamble'), 'sun');
assert.equal(E.itemBuyBlock(b, 'gamble'), null);
const finishActions = changed.decisions.filter(d => d.turn === 127).map(d => d.action);
assert.deepEqual(finishActions, [
  { type: 'buyItem', itemId: 'gamble' },
  { type: 'useItem', itemId: 'gamble', target: { steps: 5 } },
  { type: 'move' }
]);
assert.equal(original.outcome.winnerLevel, 'medium');
assert.equal(original.outcome.turns, 128);
assert.equal(changed.outcome.winnerLevel, 'hard');
assert.equal(changed.outcome.turns, 127);
const scored = actual.trace.candidates.find(c => JSON.stringify(c.action) === JSON.stringify(actual.action));
const report = {
  source: original.executedHardSource, match: original.id, files,
  prefixHash: hashState(s), intervention: expected,
  original: original.outcome, changed: changed.outcome,
  decision: { turn: s.turn, ownTile: actor.tile, stepsToWin: 5, gold: actor.gold, hp: actor.hp,
    torchCost: cost, supportedPeas: partners.map(f => f.plotId), score: scored.score,
    components: scored.components },
  nextOwnTurn: { turn: a.turn, goldAfterTorch: a.players[actor.id].gold,
    goldAfterPass: b.players[actor.id].gold, gambleCost: E.itemDef('gamble').cost,
    originalPurchaseBlock: E.itemBuyBlock(a, 'gamble'), interventionPurchaseBlock: E.itemBuyBlock(b, 'gamble'),
    actions: finishActions },
  diagnosis: 'Torch has real map-formation value, but spending on it removes the next-turn finishing Gamble. A single legal pass with an exact measured prefix reverses this game. Current action scoring lacks that purchase option.',
  scope: 'One measured built-in Medium game, same policy and registered chance controller. The observer verifies the original prefix and every shared die. Opponents respond normally after the intervention. This is a counterexample, not a new win-rate estimate or a guarantee against intervening purchases, damage, Warp or altered random events.',
  nextChecks: [
    'Reserve only for a specific affordable, stock-available, legal finishing sequence verified through engine movement; do not add a generic shop quota.',
    'Allow useful cheaper construction when it preserves that sequence; compare immediate prevention of an enemy win and necessary healing before waiting.',
    'Account for next upkeep, expiring effects, poison/KO, shop recharge, shared big-item slot, allied finisher and paths with knockback or detour.',
    'Add negative fixtures: no shop/stock, insufficient next income, missing checkpoint, blocked or lethal route, held Gamble, Survival and an ally better placed to finish.',
    'Measure a separate frozen candidate against all scheduled Work games, then untouched holdout; do not rewrite the 72-game shop result.'
  ]
};
const trialFile = 'docs/ai/hard/finish-funding-race-701-trial.json.gz';
if (fs.existsSync(trialFile)) {
  const trial = read(trialFile);
  assert.equal(trial.id, original.id);
  assert.deepEqual(trial.executedHardSource.rules, original.executedHardSource.rules);
  const first = trial.captures.find(c => c.reason === 'changed-action');
  assert.equal(first.turn, 125);
  assert.equal(hashState(first.state), hashState(s), 'Candidate first changes the exact diagnosed position');
  assert.equal(first.action.typeId, 'wallnut');
  assert.equal(trial.outcome.winnerLevel, 'hard');
  assert.equal(trial.outcome.turns, 127);
  assert.equal(trial.outcome.rejections, 0);
  assert.equal(trial.outcome.capHits, 0);
  const roll = trial.decisions.find(d => d.turn === 127 && d.phase === 'roll');
  assert.equal(roll.player.gold, 271);
  report.candidate = { source: trial.executedHardSource, file: trialFile,
    firstAction: first.action, firstPositionHash: hashState(first.state),
    nextOwnGold: roll.player.gold, outcome: trial.outcome,
    scope: 'Full candidate-policy replay with no forced action. Same exact original position before the first changed move. This diagnostic game was used in development and is not holdout.' };
}
const out = 'docs/ai/hard/finish-funding-review.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, match: report.match, original: original.outcome.winnerLevel,
  changed: changed.outcome.winnerLevel, nextOwnGold: [a.players[actor.id].gold, b.players[actor.id].gold] }));
