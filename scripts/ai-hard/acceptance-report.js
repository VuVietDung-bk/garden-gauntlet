// Fixed-denominator and conditional results from a complete registered batch.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { randomStream } = require('../ai-baseline/runtime');
const P = require('./evaluation-protocol'), D = require('../../shared/data'), M = require('../../shared/maps');
require('../../server/maps-loader').loadMaps(D, M);
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const reportFile = flags.report || 'docs/ai/hard/evaluation-shared-battery-holdout.json';
const report = JSON.parse(fs.readFileSync(reportFile));
const manifest = JSON.parse(fs.readFileSync(flags.manifest || 'docs/ai/hard/shared-battery-holdout-experiment.json'));
assert.deepEqual(report.source, manifest.benchmarkSource || manifest.afterBenchmarkSource);
const expected = manifest.matrix;
for (const key of ['suite', 'offset', 'pairs', 'budget', 'protocol']) assert.equal(report[key], expected[key]);
assert.equal(report.ffaPairs, expected.ffaPairs); assert.equal(report.targetLaps, expected.laps);
assert.equal(report.incomePolicy, expected.income); assert.equal(report.audit, true);
assert.equal(report.observationProtocol, expected.durationWindow);
if (manifest.sampleList) assert.deepEqual(report.sampleList, manifest.sampleList);
if (manifest.sampleList) assert.deepEqual(report.rows.map(row => {
  assert.equal(row.matches.length, 2);
  assert.ok(row.matches[0].id.endsWith('-AB') && row.matches[1].id.endsWith('-BA'));
  const indices = row.matches.map(m => Number(m.id.split('-')[3]) - 1);
  assert.equal(indices[0], indices[1]);
  return { mode: row.mode, size: row.size, index: indices[0], map: row.map };
}), manifest.sampleList.pairs, 'Reported games differ from the registered random sample');
function interval(pairs, numerator, denominator) {
  const random = randomStream(172219), samples = [];
  for (let draw = 0; draw < 5000; draw++) {
    let n = 0, d = 0;
    for (let i = 0; i < pairs.length; i++) { const p = pairs[Math.floor(random() * pairs.length)]; n += numerator(p); d += denominator(p); }
    if (d) samples.push(n / d);
  }
  samples.sort((a, b) => a - b);
  return samples.length ? [samples[Math.floor(samples.length * .025)], samples[Math.min(samples.length - 1, Math.floor(samples.length * .975))]] : null;
}
function summarize(rows) {
  const survival = rows[0]?.mode === 'survival';
  const pairs = rows.map(row => row.matches.map(m => ({ ...m,
    windowClass: survival ? 'not-applicable' : m.duration?.classification ||
      P.classify(m.turns, P.durationWindow(D, row.map, row.size, report.targetLaps)) })));
  const matches = pairs.flat(), wins = pair => pair.filter(m => m.winner === 'hard').length;
  const accepted = pair => pair.filter(m => m.windowClass === 'accepted');
  const sum = (f, values = pairs) => values.reduce((n, p) => n + f(p), 0);
  const allWins = sum(wins), acceptedCount = sum(p => accepted(p).length), acceptedWins = sum(p => wins(accepted(p)));
  const all95 = interval(pairs, wins, p => p.length), within95 = interval(pairs, p => wins(accepted(p)), p => accepted(p).length);
  const acceptedMatches = matches.filter(m => m.windowClass === 'accepted');
  const illegal = matches.reduce((n, m) => n + m.hardRejections + m.mediumRejections + m.invalidMineTargets, 0);
  const winningSeats = selected => selected.reduce((counts, m) => {
    if (m.winnerSeat === null || m.winnerSeat === undefined) return counts;
    const seat = counts[m.winnerSeat] ??= { hard: 0, medium: 0 };
    if (m.winner) seat[m.winner]++;
    return counts;
  }, {});
  const orderCounts = suffix => {
    const selected = matches.filter(m => m.id.endsWith('-' + suffix)), within = selected.filter(m => m.windowClass === 'accepted');
    return { games: selected.length, wins: selected.filter(m => m.winner === 'hard').length,
      acceptedGames: within.length, acceptedWins: within.filter(m => m.winner === 'hard').length,
      unresolved: selected.filter(m => m.status !== 'won').length };
  };
  return { pairs: pairs.length, games: matches.length, wins: allWins,
    fraction: allWins / matches.length, paired95: all95,
    durationFiltering: survival ? 'not-applicable-to-survival' : 'human-window-v1',
    accepted: survival ? null : { games: acceptedCount, wins: acceptedWins, fraction: acceptedCount ? acceptedWins / acceptedCount : null,
      paired95: within95, winsPerScheduledGame: acceptedWins / matches.length,
      unresolved: acceptedMatches.filter(m => m.status !== 'won').length,
      illegal: acceptedMatches.reduce((n, m) => n + m.hardRejections + m.mediumRejections + m.invalidMineTargets, 0),
      winsPerScheduledPaired95: interval(pairs, p => wins(accepted(p)), p => p.length) },
    short: matches.filter(m => m.windowClass === 'short').length, long: matches.filter(m => m.windowClass === 'long').length,
    unresolved: matches.filter(m => m.status !== 'won').length, illegal,
    statuses: matches.reduce((counts, m) => { counts[m.status] = (counts[m.status] || 0) + 1; return counts; }, {}),
    byOrder: { AB: orderCounts('AB'), BA: orderCounts('BA') },
    winningSeats: { all: winningSeats(matches), accepted: winningSeats(matches.filter(m => m.windowClass === 'accepted')) },
    turnCaps: matches.reduce((n, m) => n + m.turnCaps, 0),
    engineBudgetCaps: matches.reduce((n, m) => n + m.decisionCaps, 0),
    alerts: matches.reduce((counts, m) => { for (const [k, n] of Object.entries(m.observations?.counts || {})) counts[k] = (counts[k] || 0) + n; return counts; }, {}),
    strengthGate: { enoughPairs: pairs.length >= 100,
      all: allWins / matches.length >= .7 && all95?.[0] > .5,
      acceptedConditional: survival ? null : acceptedCount > 0 && acceptedWins / acceptedCount >= .7 && within95?.[0] > .5,
      acceptedLegalAndResolved: survival ? null : acceptedCount > 0 && acceptedMatches.every(m => m.status === 'won' &&
        m.hardRejections === 0 && m.mediumRejections === 0 && m.invalidMineTargets === 0),
      legalAndResolved: illegal === 0 && matches.every(m => m.status === 'won') } };
}
const groups = {};
for (const group of new Set(report.rows.map(r => r.mode + '-' + r.size))) {
  const rows = report.rows.filter(r => r.mode + '-' + r.size === group);
  assert.equal(rows.length, rows[0].size === 4 && rows[0].mode !== '2v2' ? report.ffaPairs : report.pairs);
  const summary = summarize(rows);
  groups[group] = { ...summary, byMap: Object.fromEntries([...new Set(rows.map(r => r.map))].map(map =>
    [map, summarize(rows.filter(r => r.map === map))])) };
}
const out = flags.out || 'docs/ai/hard/shared-battery-holdout-summary.json';
fs.writeFileSync(out, JSON.stringify({ source: manifest.source || manifest.afterSource, benchmarkSource: report.source,
  report: reportFile, protocol: report.protocol, suite: report.suite, offset: report.offset, groups,
  releaseDecision: 'Numeric evidence only; see release-review.json for the separate activation decision, source bridge, scope and remaining UI checks.',
  scope: 'Every scheduled game remains in the full-batch denominator, including unresolved/outliers. Both conditional accepted rates and conservative accepted-wins/all-scheduled rates reported. Bootstrap resamples paired seeds5000 times; within-pair outcomes stay together. Order/seat counts are descriptive; no independent-game CI is substituted for the paired result. Engine-budget caps mean bounded192-call search, separately from the40-action turn guard. Original-RNG diagnostics with fewer than100pairs cannot pass the strength acceptance.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, groups: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, {
  wins: g.wins, games: g.games, paired95: g.paired95, accepted: g.accepted, long: g.long, short: g.short,
  illegal: g.illegal, unresolved: g.unresolved, gates: g.strengthGate }])) }, null, 2));
