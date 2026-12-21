const assert = require('node:assert/strict');
const fs = require('node:fs');
const controlFile = 'docs/ai/hard/strategic-clusters-control-600.json';
const candidateFile = process.argv.find(arg => arg.startsWith('--candidate='))?.slice(12) ||
  'docs/ai/hard/strategic-clusters-work-600-v2.json';
const control = JSON.parse(fs.readFileSync(controlFile));
const candidate = JSON.parse(fs.readFileSync(candidateFile));
for (const [file, hash] of Object.entries(control.source.rules)) {
  if (file !== 'shared/ai-hard.js') assert.equal(candidate.source.rules[file], hash, 'Changed comparison rules: ' + file);
}
assert.equal(candidate.source.harness, control.source.harness, 'Different benchmark harnesses');
assert.deepEqual(candidate.maps, control.maps);
assert.equal(candidate.budget, control.budget);
const key = row => row.matches[0].id;
const previous = new Map(control.rows.map(row => [key(row), row]));
assert.equal(previous.size, candidate.rows.length);
const groups = {};
for (const row of candidate.rows) {
  const old = previous.get(key(row));
  assert.ok(old);
  const group = groups[row.mode + '-' + row.size] ??= { sample: 0,
    candidate: { wins: 0, unresolved: 0, illegal: 0, totalTurns: 0, builds: {} },
    control: { wins: 0, unresolved: 0, illegal: 0, totalTurns: 0, builds: {} },
    gainedWins: [], lostWins: [] };
  for (let i = 0; i < row.matches.length; i++) {
    const current = row.matches[i], before = old.matches[i];
    assert.equal(current.id, before.id); assert.equal(current.seed, before.seed);
    group.sample++;
    for (const [side, match] of [['candidate', current], ['control', before]]) {
      const counts = group[side];
      counts.wins += Number(match.winner === 'hard');
      counts.unresolved += Number(!match.winner);
      counts.illegal += match.hardRejections + match.mediumRejections + match.invalidMineTargets;
      counts.totalTurns += match.turns;
      for (const [type, amount] of Object.entries(match.metrics.hard.builds)) {
        counts.builds[type] = (counts.builds[type] || 0) + amount;
      }
    }
    if (current.winner === 'hard' && before.winner === 'medium') group.gainedWins.push(current.id);
    if (current.winner === 'medium' && before.winner === 'hard') group.lostWins.push(current.id);
  }
}
const result = { candidateFile, controlFile, source: candidate.source, groups,
  classification: 'Small, read Work calibration. It does not establish a statistically reliable gain or qualify A07.' };
const output = process.argv.find(arg => arg.startsWith('--out='))?.slice(6);
if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, {
  sample: value.sample, wins: [value.control.wins, value.candidate.wins], unresolved: value.candidate.unresolved,
  illegal: value.candidate.illegal, gained: value.gainedWins.length, lost: value.lostWins.length
}])), null, 2));
