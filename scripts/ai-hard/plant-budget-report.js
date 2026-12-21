// Compare paid expenditure on the same seeds; normalize for match duration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const candidateFile = flags.candidate || 'docs/ai/hard/plant-budget-work-620.json';
const controlFile = flags.control || 'docs/ai/hard/plant-budget-control-620.json';
const candidate = JSON.parse(fs.readFileSync(candidateFile)), control = JSON.parse(fs.readFileSync(controlFile));
for (const [file, hash] of Object.entries(control.source.rules)) {
  if (file !== 'shared/ai-hard.js') assert.equal(candidate.source.rules[file], hash, file + ' differs');
}
assert.equal(candidate.source.harness, control.source.harness);
for (const key of ['maps', 'budget', 'limits', 'offset', 'pairs', 'ffaPairs']) assert.deepEqual(candidate[key], control[key]);
const old = new Map(control.rows.flatMap(row => row.matches.map(match => [match.id, match])));
const groups = {};
const initial = () => ({ games: 0, wins: 0, unresolved: 0, illegal: 0, turnsPlayed: 0,
  plantSun: 0, itemSun: 0, shopUnlockSun: 0, antidoteSun: 0, berrySun: 0, itemsBought: {}, builds: {} });
const sumPrefix = (object, prefix) => Object.entries(object).reduce((sum, [key, value]) => sum + (key.startsWith(prefix) ? value : 0), 0);
for (const row of candidate.rows) {
  const group = groups[row.mode + '-' + row.size] ??= { candidate: initial(), control: initial(), gainedWins: [], lostWins: [] };
  for (const match of row.matches) {
    const original = old.get(match.id);
    assert.ok(original); assert.equal(match.seed, original.seed);
    for (const [key, value] of [['candidate', match], ['control', original]]) {
      const counts = group[key], tactics = value.tactics.hard;
      counts.games++;
      counts.wins += Number(value.winner === 'hard');
      counts.unresolved += Number(!value.winner);
      counts.illegal += value.hardRejections + value.mediumRejections + value.invalidMineTargets;
      counts.turnsPlayed += tactics['turns.played'] || 0;
      counts.plantSun += sumPrefix(tactics, 'sun.plants.');
      counts.itemSun += sumPrefix(tactics, 'sun.shopItems.');
      counts.shopUnlockSun += tactics['sun.unlockShop'] || 0;
      counts.antidoteSun += tactics['sun.shopItems.antidote'] || 0;
      counts.berrySun += tactics['sun.shopItems.heal'] || 0;
      for (const field of ['builds', 'itemsBought']) for (const [id, amount] of Object.entries(value.metrics.hard[field])) {
        counts[field][id] = (counts[field][id] || 0) + amount;
      }
    }
    if (match.winner === 'hard' && original.winner === 'medium') group.gainedWins.push(match.id);
    if (match.winner === 'medium' && original.winner === 'hard') group.lostWins.push(match.id);
  }
}
const round = value => Number(value.toFixed(2));
for (const group of Object.values(groups)) for (const key of ['candidate', 'control']) {
  const counts = group[key];
  assert.ok(counts.turnsPlayed > 0);
  counts.per100OwnTurns = Object.fromEntries(['plantSun', 'itemSun', 'antidoteSun', 'berrySun'].map(field =>
    [field, round(counts[field] / counts.turnsPlayed * 100)]));
  counts.plantShareOfPlantAndItemSun = round(counts.plantSun / Math.max(1, counts.plantSun + counts.itemSun) * 100);
}
const result = { candidateFile, controlFile, source: candidate.source, groups,
  note: 'Work calibration only. Purchases and actual plant prices observed through resolved actions. Per-100-turn rates include every Hard seat. Plant share excludes shop unlock and tools.' };
if (flags.out) fs.writeFileSync(flags.out, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, {
  games: group.candidate.games, wins: [group.control.wins, group.candidate.wins],
  itemSunPer100Turns: [group.control.per100OwnTurns.itemSun, group.candidate.per100OwnTurns.itemSun],
  plantSunPer100Turns: [group.control.per100OwnTurns.plantSun, group.candidate.per100OwnTurns.plantSun],
  unresolved: group.candidate.unresolved, illegal: group.candidate.illegal
}])), null, 2));
