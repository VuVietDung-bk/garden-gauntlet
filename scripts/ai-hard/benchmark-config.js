const assert = require('node:assert/strict');
const { makeJobs, job, incomeLimitForMap } = require('./benchmark');
const D = require('../../shared/data');
const E = require('../../shared/engine');
require('../../server/maps-loader').loadMaps(D, require('../../shared/maps'));

const historical = makeJobs('work', 'full', ['race'], 5, 0, 350);
assert.deepEqual(historical.map(p => p.map), ['tiny', 'small', 'medium', 'large', 'hard-negative']);
const mapChoices = { race: ['medium', 'large', 'hard-negative'], '2v2': ['medium', 'large', 'hard-negative'],
  survival: ['tiny', 'small', 'medium', 'large', 'hard-negative'] };
const jobs = makeJobs('holdout', 'full', ['race', '2v2', 'survival'], 100, 10, 430, mapChoices);
assert.equal(jobs.length, 320);
for (const mode of ['race', '2v2']) {
  const selected = jobs.filter(p => p.mode === mode);
  assert.ok(selected.every(p => !['tiny', 'small'].includes(p.map)));
  const normal = selected.filter(p => p.size === (mode === '2v2' ? 4 : 2));
  assert.equal(normal.length, 100);
  for (const map of mapChoices[mode]) assert.ok([33, 34].includes(normal.filter(p => p.map === map).length));
}
assert.deepEqual(new Set(jobs.filter(p => p.mode === 'survival').map(p => p.map)), new Set(mapChoices.survival));
const ffaOnly = makeJobs('holdout', 'full', ['race'], 0, 10, 530, mapChoices);
assert.equal(ffaOnly.length, 10);
assert.ok(ffaOnly.every(pair => pair.size === 4 && pair.mode === 'race'));
for (const size of [2, 4]) {
  const pair = { suite: 'work', mode: 'race', index: 400, size, map: 'medium' };
  assert.equal(job(D, pair, false).limits.turns, 800, 'Historical jobs retain the old total-turn budget');
  const normalized = job(D, { ...pair, budget: 'per-seat' }, false);
  assert.equal(normalized.limits.turns, size * 400);
  assert.equal(normalized.limits.steps, size * 10000);
  assert.equal(normalized.limits.actionsPerTurn, 40);
}
const longer = makeJobs('work', 'full', ['race'], 2, 0, 0, ['tiny', 'small'], 8);
assert.equal(incomeLimitForMap(D, 'map', 'medium'), 300);
assert.equal(incomeLimitForMap(D, 'map', 'large'), 350);
assert.equal(incomeLimitForMap(D, 'none', 'medium'), 0);
assert.throws(() => incomeLimitForMap(D, 'unregistered', 'medium'));
for (const pair of longer) for (const swapped of [false, true]) {
  const setup = job(D, pair, swapped);
  assert.equal(setup.targetLaps, 8);
  const game = E.createGame(setup.map, setup.seats.map(s => s.player), setup.targetLaps, setup.config);
  assert.equal(game.targetLaps, 8);
}
console.log('Benchmark configuration passed: legacy replay maps, 100 pairs per mode, strategy maps, Survival coverage and optional eight-lap maps.');
const sampled = [
  { mode: 'race', size: 2, index: 9071, map: 'medium' },
  { mode: 'race', size: 4, index: 13574, map: 'large' },
  { mode: '2v2', size: 4, index: 55401, map: 'medium' }
];
const sampledJobs = () => makeJobs('holdout', 'full', ['race', '2v2'], 1, 1, 0,
  { race: ['medium', 'large'], '2v2': ['medium', 'large'] }, 2, 'per-seat', sampled);
assert.deepEqual(sampledJobs().map(({ mode, size, index, map }) => ({ mode, size, index, map })), sampled);
const originalIndex = sampled[1].index; sampled[1].index = sampled[0].index;
assert.throws(sampledJobs, /Duplicate sampled/); sampled[1].index = originalIndex;
sampled[2].map = 'tiny'; assert.throws(sampledJobs, /Unexpected sampled map/); sampled[2].map = 'medium';
sampled.pop(); assert.throws(sampledJobs, /Sample count differs/);
console.log('Random sample manifests retain exact indices/maps and reject duplicates, missing groups and excluded maps.');
