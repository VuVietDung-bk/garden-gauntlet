// Consolidate every preregistered arm, including losing variants and outliers.
const assert = require('node:assert/strict'), fs = require('node:fs');
const directory = 'docs/ai/hard/';
const freeze = require('../../docs/ai/hard/income-experiment.json');
const arms = {};
for (const policy of ['none', '400', '300', 'map']) {
  const measured = JSON.parse(fs.readFileSync(directory + 'evaluation-income-' + policy + '.json'));
  assert.deepEqual(measured.source, freeze.benchmarkSource);
  assert.equal(measured.incomePolicy, policy);
  const comparison = policy === 'none' ? null : JSON.parse(fs.readFileSync(directory +
    'evaluation-income-' + policy + '-comparison.json'));
  assert.ok(!comparison || comparison.dice.mismatches === 0);
  const groups = {};
  for (const [mode, size] of [['race', 2], ['race', 4], ['2v2', 4]]) {
    const matches = measured.rows.filter(r => r.mode === mode && r.size === size).flatMap(r => r.matches);
    assert.equal(matches.length, 12);
    const tactics = matches.map(m => m.tactics.hard);
    const sum = key => tactics.reduce((n, t) => n + (t[key] || 0), 0);
    const spending = prefix => tactics.reduce((n, t) => n + Object.entries(t)
      .filter(([k]) => k.startsWith(prefix)).reduce((n, [, v]) => n + v, 0), 0);
    const turns = sum('turns.played');
    const counts = prefix => Object.fromEntries([...new Set(matches.flatMap(m => Object.keys(m.metrics.hard[prefix])))]
      .map(k => [k, matches.reduce((n, m) => n + (m.metrics.hard[prefix][k] || 0), 0)]));
    const group = { games: matches.length, wins: matches.filter(m => m.winner === 'hard').length,
      accepted: matches.filter(m => m.duration.classification === 'accepted').length,
      acceptedWins: matches.filter(m => m.winner === 'hard' && m.duration.classification === 'accepted').length,
      long: matches.filter(m => m.duration.classification === 'long').length,
      short: matches.filter(m => m.duration.classification === 'short').length,
      unresolved: matches.filter(m => m.status !== 'won').length,
      illegal: matches.reduce((n, m) => n + m.hardRejections + m.mediumRejections, 0),
      turnCaps: matches.reduce((n, m) => n + m.turnCaps, 0), capViolations: sum('economy.capViolations'),
      maxCapacity: Math.max(...tactics.map(t => t['economy.maxCapacity'] || 0)),
      ownTurns: turns, plantsPerOwnTurn: spending('sun.plants.') / turns,
      shopItemsPerOwnTurn: spending('sun.shopItems.') / turns,
      builds: counts('builds'), itemsBought: counts('itemsBought'), itemsUsed: counts('itemsUsed'),
      changedOutcomes: comparison?.groups[mode + '-' + size].changedOutcomes || [] };
    assert.equal(group.illegal, 0); assert.equal(group.turnCaps, 0); assert.equal(group.capViolations, 0);
    groups[mode + '-' + size] = group;
  }
  arms[policy] = { groups, sharedDiceWithUncapped: comparison?.dice || null };
}
const out = directory + 'income-results.json';
fs.writeFileSync(out, JSON.stringify({ source: freeze.source, benchmarkSource: freeze.benchmarkSource,
  arms, scope: '144 Work games from the preregistered four arms. Accepted wins retain all 12 scheduled games as denominator. Spending rates pool own turns and include long games, so they are descriptive and duration/composition-confounded. No holdout, native-RNG or release acceptance.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, arms: Object.fromEntries(Object.entries(arms).map(([p, arm]) => [p,
  Object.fromEntries(Object.entries(arm.groups).map(([k, g]) => [k,
    { wins: g.wins, acceptedWins: g.acceptedWins, long: g.long, maxCapacity: g.maxCapacity }]))])) }, null, 2));
