const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomStream } = require('../ai-baseline/runtime');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const before = JSON.parse(fs.readFileSync(flags.before || 'docs/ai/hard/evaluation-before.json'));
const after = JSON.parse(fs.readFileSync(flags.after || 'docs/ai/hard/evaluation-after.json'));
const selectedGroups = flags.groups ? new Set(flags.groups.split(',')) : null;
for (const key of ['protocol', 'reference', 'suite', 'offset', 'pairs', 'budget', 'limits'])
  assert.deepEqual(after[key], before[key], key + ' differs');
if (selectedGroups) {
  for (const mode of new Set([...selectedGroups].map(group => group.split('-')[0])))
    assert.deepEqual(after.maps[mode], before.maps[mode], mode + ' maps differ');
} else assert.deepEqual(after.maps, before.maps, 'maps differ');
if (!selectedGroups || selectedGroups.has('race-4')) assert.equal(after.ffaPairs, before.ffaPairs);
let observerCompatibility;
if (flags.compat) {
  observerCompatibility = JSON.parse(fs.readFileSync(flags.compat));
  assert.equal(observerCompatibility.priorHarness, before.source.harness);
  assert.equal(observerCompatibility.currentHarness, after.source.harness);
  assert.equal(observerCompatibility.reconstructedPriorMatchesRecordedHarness, true);
} else assert.equal(after.source.harness, before.source.harness);
for (const [file, hash] of Object.entries(before.source.rules))
  if (file !== 'shared/ai-hard.js') assert.equal(after.source.rules[file], hash, file + ' differs');

function interval(scores) {
  if (scores.length < 2) return null;
  const rand = randomStream(172219), samples = [];
  for (let i = 0; i < 5000; i++) {
    let sum = 0;
    for (let j = 0; j < scores.length; j++) sum += scores[Math.floor(rand() * scores.length)];
    samples.push(sum / scores.length);
  }
  samples.sort((a, b) => a - b);
  return [samples[124], samples[4874]];
}
function summarize(rows) {
  const matches = rows.flatMap(r => r.matches), accepted = matches.filter(m => m.duration.classification === 'accepted');
  const wins = m => Number(m.winner === 'hard');
  const normalized = matches.map(m => m.duration.normalizedFourSeatMediumTurns).sort((a, b) => a - b);
  const sun = prefix => matches.reduce((sum, m) => sum + Object.entries(m.tactics.hard)
    .reduce((n, [key, value]) => n + (key.startsWith(prefix) ? value : 0), 0), 0);
  const ownTurns = matches.reduce((n, m) => n + m.tactics.hard['turns.played'], 0);
  const incomeSamples = sun('economy.endTurns');
  return { games: matches.length, wins: matches.filter(wins).length, unresolved: matches.filter(m => !m.winner).length,
    allWinRate: matches.filter(wins).length / matches.length,
    allPairedInterval95: interval(rows.map(r => r.matches.reduce((n, m) => n + wins(m), 0) / 2)),
    accepted: accepted.length, acceptedWins: accepted.filter(wins).length,
    acceptedWinRate: accepted.length ? accepted.filter(wins).length / accepted.length : null,
    acceptedWinsPerScheduledGame: accepted.filter(wins).length / matches.length,
    acceptedWinsPerScheduledPairedInterval95: interval(rows.map(r => r.matches.reduce((n, m) =>
      n + wins(m) * Number(m.duration.classification === 'accepted'), 0) / 2)),
    short: matches.filter(m => m.duration.classification === 'short').length,
    long: matches.filter(m => m.duration.classification === 'long').length,
    normalizedTurns: { p50: normalized[Math.ceil(normalized.length * .5) - 1], p95: normalized[Math.ceil(normalized.length * .95) - 1] },
    sunPer100OwnTurns: { plants: sun('sun.plants.') / ownTurns * 100, items: sun('sun.shopItems.') / ownTurns * 100 },
    illegal: matches.reduce((n, m) => n + m.hardRejections + m.mediumRejections + m.invalidMineTargets, 0),
    economy: {
      capViolations: incomeSamples ? matches.reduce((n, m) => n + (m.tactics.hard['economy.capViolations'] || 0), 0) : null,
      meanEndCapacity: incomeSamples ? sun('economy.endCapacitySum') / incomeSamples : null,
      maxCapacity: incomeSamples ? Math.max(0, ...matches.map(m => m.tactics.hard['economy.maxCapacity'] || 0)) : null,
      lateEndTurns: incomeSamples ? sun('economy.lateEndTurns') : null,
      decisions: sun('decisions.') || null, engineCalls: sun('engine.calls') || null
    },
    alerts: matches.reduce((counts, m) => {
      for (const [key, value] of Object.entries(m.observations.counts)) counts[key] = (counts[key] || 0) + value;
      return counts;
    }, {}) };
}
const groups = {}, dice = { compared: 0, mismatches: 0 };
for (const group of new Set(before.rows.map(r => r.mode + '-' + r.size))) {
  if (selectedGroups && !selectedGroups.has(group)) continue;
  const selected = data => data.rows.filter(r => r.mode + '-' + r.size === group);
  const previous = selected(before), current = selected(after);
  assert.equal(previous.length, current.length);
  const outcomes = [], deltas = [];
  for (let i = 0; i < previous.length; i++) {
    assert.equal(previous[i].map, current[i].map);
    let delta = 0;
    for (let j = 0; j < 2; j++) {
      const a = previous[i].matches[j], b = current[i].matches[j];
      assert.equal(a.id, b.id); assert.equal(a.seed, b.seed);
      const draws = new Map(a.chance.dice.map(d => [d.seat + ':' + d.ownTurn, d.face]));
      for (const d of b.chance.dice) if (draws.has(d.seat + ':' + d.ownTurn)) {
        dice.compared++; dice.mismatches += Number(draws.get(d.seat + ':' + d.ownTurn) !== d.face);
      }
      delta += (Number(b.winner === 'hard') - Number(a.winner === 'hard')) / 2;
      if (a.winner !== b.winner) outcomes.push({ id: a.id, map: current[i].map, before: a.winner, after: b.winner,
        turns: [a.turns, b.turns], duration: [a.duration.classification, b.duration.classification] });
    }
    deltas.push(delta);
  }
  groups[group] = { before: summarize(previous), after: summarize(current), changedOutcomes: outcomes,
    pairedWinRateDelta: deltas.reduce((n, d) => n + d, 0) / deltas.length,
    pairedWinRateDeltaInterval95: interval(deltas), byMap: Object.fromEntries([...new Set(current.map(r => r.map))]
      .map(map => [map, { before: summarize(previous.filter(r => r.map === map)), after: summarize(current.filter(r => r.map === map)) }])) };
}
assert.equal(dice.mismatches, 0, 'Coupled dice shifted between policies');
const report = { protocol: after.protocol, beforeSource: before.source, afterSource: after.source,
  incomePolicies: { before: before.incomePolicy ?? 'unspecified-historical', after: after.incomePolicy ?? 'unspecified-historical' },
  offset: after.offset, dice, groups, observerCompatibility,
  scope: selectedGroups ? { included: [...selectedGroups], otherGroupsRemainUnaccepted: true } : 'all scheduled groups',
  acceptance: 'Work diagnostics only. Needs tactical review of alerts, native-RNG confirmation and a preregistered holdout before U05.3.' };
const out = flags.out || 'docs/ai/hard/evaluation-comparison.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, dice, groups: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, {
  wins: [g.before.wins, g.after.wins], games: g.after.games, long: [g.before.long, g.after.long],
  acceptedWins: [g.before.acceptedWins, g.after.acceptedWins], illegal: g.after.illegal,
  extremeWealthAlerts: [g.before.alerts['extreme-wealth-with-legal-spending'] || 0, g.after.alerts['extreme-wealth-with-legal-spending'] || 0]
}])) }, null, 2));
