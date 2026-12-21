// Consolidate paired Work comparisons. Preserve the full runs alongside the totals.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { randomStream } = require('../ai-baseline/runtime');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function totals(reports) {
  const result = {};
  for (const report of reports) for (const row of report.rows) {
    const group = result[row.mode + '-' + row.size] ??= {
      games: 0, wins: { hard: 0, medium: 0 }, unresolved: 0,
      hardRejections: 0, mediumRejections: 0, invalidMineTargets: 0, turnCaps: 0,
      metrics: { hard: { builds: {}, itemsUsed: {}, itemsBought: {} }, medium: { builds: {}, itemsUsed: {}, itemsBought: {} } },
      tactics: { hard: {}, medium: {} }, pairScores: []
    };
    if (row.matches.every(match => match.winner)) {
      group.pairScores.push(row.matches.filter(match => match.winner === 'hard').length / 2);
    }
    for (const match of row.matches) {
      group.games++;
      if (match.winner) group.wins[match.winner]++;
      else group.unresolved++;
      for (const key of ['hardRejections', 'mediumRejections', 'invalidMineTargets', 'turnCaps']) group[key] += match[key];
      for (const level of ['hard', 'medium']) {
        for (const kind of ['builds', 'itemsUsed', 'itemsBought']) for (const [key, value] of Object.entries(match.metrics[level][kind])) {
          group.metrics[level][kind][key] = (group.metrics[level][kind][key] || 0) + value;
        }
        for (const [key, value] of Object.entries(match.tactics?.[level] || {})) {
          group.tactics[level][key] = (group.tactics[level][key] || 0) + value;
        }
      }
    }
  }
  for (const group of Object.values(result)) {
    const scores = group.pairScores;
    group.completePairs = scores.length;
    group.fractionHard = scores.reduce((a, b) => a + b, 0) / scores.length;
    const rng = randomStream(1333001), samples = [];
    for (let i = 0; i < 3000; i++) samples.push(scores.reduce(sum => sum + scores[Math.floor(rng() * scores.length)], 0) / scores.length);
    samples.sort((a, b) => a - b);
    group.interval95 = [samples[74], samples[2924]];
    delete group.pairScores;
  }
  return result;
}

function main() {
  const [control350, control360, output] = process.argv.slice(2);
  assert.ok(output, 'Usage: node milestone-report.js control350.json control360.json output.json');
  const control = [read(control350), read(control360)];
  const trial = [read('docs/ai/hard/milestone-work-350.json'), read('docs/ai/hard/milestone-work-360.json')];
  const freeze = read('docs/ai/hard/milestone-freeze.json');
  for (const report of control) assert.equal(report.source.rules['shared/ai-hard.js'], freeze.control.hardSha256);
  for (const report of trial) assert.equal(report.source.rules['shared/ai-hard.js'], freeze.trial.hardSha256);
  assert.equal(control[0].source.harness, trial[0].source.harness, 'Controls must use the same action collector');
  const matched = [];
  for (const [i, run] of control.entries()) for (const row of run.rows) {
    const other = trial[i].rows.find(r => row.mode === r.mode && row.size === r.size && row.matches[0].seed === r.matches[0].seed);
    assert.ok(other, 'Missing paired trial');
    for (const [direction, match] of row.matches.entries()) {
      const next = other.matches[direction];
      assert.equal(match.seed, next.seed);
      matched.push({ id: match.id, seed: match.seed, mode: row.mode, map: row.map, size: row.size,
        control: match.winner, trial: next.winner, changed: match.winner !== next.winner });
    }
  }
  fs.writeFileSync(output, JSON.stringify({ kind: 'Calibration only; not acceptance evidence',
    source: freeze, controlTotals: totals(control), trialTotals: totals(trial), matched, control, trial }, null, 2) + '\n');
  console.log(output);
}

module.exports = { totals };
if (require.main === module) main();
