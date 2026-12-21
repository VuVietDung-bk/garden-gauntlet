// Prove the precise harness change before reusing measured gameplay outcomes.
// Reconstructing the old source must match its recorded complete harness hash.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { hashState } = require('../ai-baseline/runtime');
const files = ['scripts/ai-hard/benchmark.js', 'scripts/ai-hard/action-metrics.js',
  'scripts/ai-baseline/matches.js', 'scripts/ai-baseline/runtime.js',
  'scripts/ui-fixtures/custom-negative.json', 'scripts/ai-hard/evaluation-protocol.js',
  'scripts/ai-hard/abnormal-audit.js'];
const current = files.map(file => fs.readFileSync(file, 'utf8'));
let priorAudit = current.at(-1);
assert.ok(priorAudit.includes('function distanceToStart('));
priorAudit = priorAudit.split('\n')[0] + '\n' + priorAudit.slice(priorAudit.indexOf('function createAudit('));
priorAudit = priorAudit.replace('distanceToStart(state.map, p.tile)', 'state.distToStart[p.tile]')
  .replace('module.exports = { createAudit, distanceToStart };', 'module.exports = { createAudit };');
const prior = [...current.slice(0, -1), priorAudit];
const measured = require('../../docs/ai/hard/evaluation-after.json');
assert.equal(hashState(prior), measured.source.harness, 'Another harness change prevents this narrow compatibility proof');
const proof = { priorHarness: hashState(prior), currentHarness: hashState(current),
  changedFile: files.at(-1), reconstructedPriorMatchesRecordedHarness: true,
  scope: 'Only the read-only finisher distance audit changed. Game/chance/driver and other audit paths are byte-identical.',
  nonComparableAlerts: ['ending-with-available-lethal-shot-on-finisher'],
  tests: 'node scripts/ai-hard/abnormal-audit-test.js verifies a real lethal finish, a distant counterexample and state purity.' };
fs.writeFileSync('docs/ai/hard/audit-geometry-compatibility.json', JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify(proof, null, 2));
