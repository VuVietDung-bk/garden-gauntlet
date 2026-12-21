// Fresh pre/post cache decisions under today's engine. Historical B03 hashes
// predate fortress identity/refund metadata and are not today's state hashes.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { withRuntime, hashState, randomStream } = require('../ai-baseline/runtime');
const { schedule, runMatch } = require('../ai-baseline/matches');
const control = require('../../docs/ai/hard/income-experiment.json').source;
const old = loadReplayRules({ schema: 1, ...control }, { preferArchive: true });
const source = archiveRules(), rows = [], fixtures = [];
assert.equal(source.hard, control.hard);
assert.deepEqual(Object.keys(source.rules).filter(f => source.rules[f] !== control.rules[f]), ['shared/ai.js']);
withRuntime(true, runtime => {
  const manifest = require('../../docs/baselines/B03/decisions.json');
  const inputs = JSON.parse(gunzipSync(fs.readFileSync('docs/baselines/B03/inputs.json.gz')));
  for (const fixture of manifest) {
    const s = runtime.fromBaseline(inputs[fixture.id]), actions = [];
    const untouched = hashState(s), draws = [0, 0];
    for (const [i, policy] of [old.AI, AI].entries()) {
      const random = randomStream(fixture.aiSeed);
      actions.push(policy.decide(s, { random: () => { draws[i]++; return random(); } }));
    }
    assert.deepEqual(actions[1], actions[0], fixture.id);
    assert.deepEqual(actions[1], fixture.action, 'Original B03 action changed');
    assert.equal(draws[0], draws[1]);
    assert.equal(draws[1], fixture.samples.length);
    assert.equal(hashState(s), untouched);
    fixtures.push({ id: fixture.id, action: actions[1], draws: draws[1] });
  }
  const stripTime = events => events.map(({ decisionUs, ...e }) => e);
  for (const setup of schedule(runtime)) {
    const before = runMatch({ ...runtime, ai: { decide: (s, random) => old.AI.decide(s, { random }), apply: AI.apply } }, setup);
    const after = runMatch(runtime, setup);
    assert.deepEqual(stripTime(after.events), stripTime(before.events), setup.id + ' decisions');
    assert.deepEqual(after.outcome, before.outcome, setup.id + ' outcome and final state');
    assert.notEqual(after.outcome.status, 'ai-error');
    rows.push({ id: setup.id, outcome: after.outcome, eventsHash: hashState(stripTime(after.events)) });
    if (rows.length % 12 === 0) console.log('Verified ' + rows.length + '/72');
  }
});
const out = 'docs/ai/hard/cache-legacy-game-parity.json';
fs.writeFileSync(out, JSON.stringify({ source, control, fixtures, rows,
  scope: 'All 30 original B03 decisions/random counts plus 72 fresh pre/post-cache paired games using the unchanged current engine on both sides. Tiny/Medium historical compatibility matrix, not the roomy-map Hard strength acceptance. Original historical after-state hashes have additional metadata differences and were not silently rewritten.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, fixtures: fixtures.length, games: rows.length }));
