const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const E = require('../../shared/engine');
const { hashState } = require('../ai-baseline/runtime');
const { archiveRules } = require('./replay-rules');
const { benchmarkSource } = require('./benchmark');
const frozen = require('../../docs/ai/hard/finish-funding-experiment.json');
const before = require('../../docs/ai/hard/evaluation-shop-after.json');
const after = require('../../docs/ai/hard/evaluation-finish-funding-after.json');
const comparison = require('../../docs/ai/hard/evaluation-finish-funding-comparison.json');
const source = archiveRules();
assert.deepEqual(source, frozen.afterSource, 'Candidate changed after registration');
assert.deepEqual(benchmarkSource(), after.source, 'Report is not the current frozen candidate');
assert.deepEqual(after.source, frozen.afterBenchmarkSource);
assert.equal(after.audit, true);
assert.equal(after.source.harness, before.source.harness);
assert.equal(comparison.dice.mismatches, 0);
const old = before.rows.flatMap(r => r.matches), current = after.rows.flatMap(r => r.matches);
assert.equal(current.length, 36);
assert.deepEqual(current.map(m => m.id).sort(), old.map(m => m.id).sort());
const changes = [], alerts = [];
for (const m of current) {
  assert.equal(m.status, 'won', m.id);
  assert.equal(m.hardRejections + m.mediumRejections + m.invalidMineTargets + m.turnCaps, 0, m.id);
  assert.equal(m.tactics.hard['economy.capViolations'] || 0, 0, m.id);
  const b = old.find(o => o.id === m.id);
  if (m.winner !== b.winner || m.turns !== b.turns || m.steps !== b.steps) changes.push({ id: m.id,
    before: { winner: b.winner, turns: b.turns, steps: b.steps },
    after: { winner: m.winner, turns: m.turns, steps: m.steps } });
  if (!m.observations.samples.length) continue;
  const read = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
  const observed = read(m.observations.observationFile), prior = read(b.observations.observationFile);
  for (const sample of observed.samples) {
    const same = prior.samples.find(s => s.turn === sample.turn && s.reason === sample.reason);
    assert.ok(same, 'New alert needs separate review: ' + m.id);
    assert.equal(hashState(sample.state), hashState(same.state), 'Existing alert state changed');
    assert.equal(sample.reason, 'ending-before-lethal-poison-with-remedy');
    const input = sample.state, actor = input.players[input.current], poison = E.hasEffect(actor, 'poison');
    assert.equal(poison.turns, 1);
    assert.ok(poison.appliedTurn < input.turn);
    let next = input;
    for (let seat = 0; seat < input.players.length; seat++) next = E.endTurn(next);
    assert.equal(next.current, actor.id);
    assert.equal(E.hasEffect(next.players[actor.id], 'poison'), null);
    assert.equal(next.players[actor.id].hp, actor.hp);
    alerts.push({ match: m.id, turn: input.turn, reason: sample.reason, stateHash: hashState(input),
      hp: actor.hp, hpAtNextOwnUpkeep: next.players[actor.id].hp,
      classification: 'False positive: Poison expires at End turn; exact prior reviewed state.' });
  }
}
assert.equal(changes.length, 1);
assert.equal(changes[0].id, 'work-race-2-701-AB');
assert.equal(changes[0].after.winner, 'hard');
const out = 'docs/ai/hard/finish-funding-audit.json';
fs.writeFileSync(out, JSON.stringify({ source, beforeSource: frozen.beforeSource,
  games: current.length, commonDice: comparison.dice, changes,
  unchangedOutcomeTurnStepSummaries: current.length - changes.length, alerts,
  groups: Object.fromEntries(Object.entries(comparison.groups).map(([k, g]) => [k, {
    games: g.after.games, wins: [g.before.wins, g.after.wins],
    acceptedWins: [g.before.acceptedWins, g.after.acceptedWins],
    acceptedGames: g.after.accepted, long: g.after.long, short: g.after.short,
    allPairedInterval95: g.after.allPairedInterval95 }])),
  scope: 'Complete previously used Work matrix with unchanged rules, Medium and harness. Equality of outcome/turn/step summaries does not prove all moves were identical. One alert rechecked through the engine on its exact state. No holdout, native-RNG or professional-play acceptance.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, games: current.length, changes: changes.length, reviewedAlerts: alerts.length }));
