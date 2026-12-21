// Report the whole paired batch and classify every sampled detector alert.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const E = require('../../shared/engine'), AI = require('../../shared/ai');
const { archiveRules } = require('./replay-rules');
const directory = 'docs/ai/hard/';
const read = name => JSON.parse(fs.readFileSync(directory + name + '.json'));
const experiment = read('shop-experiment'), control = read('evaluation-shop-control');
const after = read('evaluation-shop-after'), paired = read('evaluation-shop-comparison');
const source = archiveRules(); assert.deepEqual(source, experiment.afterSource);
assert.deepEqual(control.source, experiment.beforeBenchmarkSource);
assert.deepEqual(after.source, experiment.afterBenchmarkSource);
assert.equal(paired.dice.mismatches, 0);
const historical = read('evaluation-income-400');
for (const row of control.rows) for (const match of row.matches) {
  const old = historical.rows.flatMap(r => r.matches).find(m => m.id === match.id);
  for (const key of ['winner', 'turns', 'steps', 'status']) assert.equal(match[key], old[key]);
}
const groups = {};
for (const [name, comparison] of Object.entries(paired.groups)) {
  const [mode, size] = name.split('-');
  const rows = after.rows.filter(r => r.mode === mode && r.size === Number(size));
  const matches = rows.flatMap(r => r.matches), actions = {};
  for (const m of matches) for (const [key, value] of Object.entries(m.tactics.hard)) {
    if (key.startsWith('shop.fallback.') || key.startsWith('ordnance.fallback.') || key.startsWith('plan.mineDenial.build.'))
      actions[key] = (actions[key] || 0) + value;
  }
  assert.equal(matches.length, 12);
  assert.equal(comparison.after.illegal, 0);
  assert.equal(comparison.after.unresolved, 0);
  assert.equal(comparison.after.economy.capViolations, 0);
  assert.equal(matches.reduce((n, m) => n + m.turnCaps, 0), 0);
  const buys = data => data.rows.filter(r => r.mode === mode && r.size === Number(size))
    .flatMap(r => r.matches).reduce((n, m) => n + (m.metrics.hard.itemsBought.mine || 0), 0);
  groups[name] = { games: 12, wins: [comparison.before.wins, comparison.after.wins],
    acceptedWins: [comparison.before.acceptedWins, comparison.after.acceptedWins],
    long: [comparison.before.long, comparison.after.long],
    minePurchases: [buys(control), buys(after)], actions,
    spendPerOwnTurn: Object.fromEntries(['before', 'after'].map(side => [side,
      Object.fromEntries(Object.entries(comparison[side].sunPer100OwnTurns).map(([k, v]) => [k, v / 100]))])) };
}
const alerts = [];
for (const name of fs.readdirSync(directory + 'observations-shop-after').filter(n => n.endsWith('.json.gz'))) {
  const d = JSON.parse(gunzipSync(fs.readFileSync(directory + 'observations-shop-after/' + name)));
  for (const sample of d.samples) {
    assert.equal(sample.reason, 'ending-before-lethal-poison-with-remedy', 'New alert needs an explicit review');
    const s = sample.state, actor = s.players[s.current], stats = { trace: true };
    assert.deepEqual(AI.decide(s, { experimentalHard: true, stats }), { type: 'endTurn' });
    const ended = E.endTurn({ ...s, rng: 191219, simulatedKnockouts: {}, log: [] });
    assert.ok(!E.hasEffect(ended.players[actor.id], 'poison'), 'Poison expires at this end turn');
    const next = E.endTurn({ ...ended, phase: 'action' });
    assert.equal(next.current, actor.id);
    assert.equal(next.players[actor.id].hp, actor.hp);
    assert.ok(!next.simulatedKnockouts[actor.id]);
    alerts.push({ match: d.setup.id, turn: sample.turn, reason: sample.reason,
      classification: 'false-positive-expiring-poison', hp: actor.hp, effect: E.hasEffect(actor, 'poison'),
      nextOwnHpWithRivalPassing: next.players[actor.id].hp,
      scope: 'Engine expiry/upkeep isolated with public RNG. Actual reviewed replay also keeps15 HP through turn130; this does not predict arbitrary rival attacks.' });
  }
}
assert.equal(alerts.length, 1);
const out = directory + 'shop-audit.json';
fs.writeFileSync(out, JSON.stringify({ source, pairedDice: paired.dice, groups, alerts,
  controlParity: 'All36 pre/post legacy-cache Work outcomes, turns, steps and statuses match the original400 arm.',
  acceptance: 'Work only. FFA accepted wins5/12 and five total long games remain. Detector samples reviewed, not an exhaustive professional-play audit or holdout/mobile/performance acceptance.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, groups, alerts }, null, 2));
