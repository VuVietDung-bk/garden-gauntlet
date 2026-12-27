const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { hashState } = require('../ai-baseline/runtime');
const E = require('../../shared/engine');
const D = require('../../shared/data');
const M = require('../../shared/maps');
require('../../server/maps-loader').loadMaps(D, M);

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-rule-bundle-'));
const checks = [];
try {
  const meta = archiveRules(path.resolve(__dirname, '../..'), directory);
  const header = { schema: 1, rules: meta.rules, hard: meta.hard };
  assert.equal(loadReplayRules(header).mode, 'current');
  const old = loadReplayRules(header, { preferArchive: true, directory });
  assert.equal(old.mode, 'archived');
  assert.notStrictEqual(old.E, E);
  old.D.MAPS.medium = D.MAPS.medium;
  const setup = engine => {
    const state = engine.createGame('medium', [{ name: 'A' }, { name: 'B' }], 2, { seed: 15, startGold: 1000 });
    state.phase = 'action';
    return engine.buildFortress(state, state.map.plots[0].id, 'sunbud', 'N');
  };
  assert.deepEqual(setup(old.E), setup(E));
  checks.push('Current rules and an isolated archived module tree apply the same actions identically');
  assert.deepEqual(archiveRules(path.resolve(__dirname, '../..'), directory), meta);
  checks.push('Archiving unchanged sources reuses the same immutable bundle');

  const destination = path.join(directory, meta.bundle + '.json.gz');
  const bytes = fs.readFileSync(destination);
  const corrupt = JSON.parse(gunzipSync(bytes));
  corrupt.files['shared/engine.js'] += '\n// tampered source\n';
  fs.writeFileSync(destination, gzipSync(JSON.stringify(corrupt)));
  assert.throws(() => loadReplayRules(header, { preferArchive: true, directory }), /Archived source digest differs/);
  checks.push('Modified archived source is rejected before any module is evaluated');
  fs.writeFileSync(destination, bytes);

  const foreign = { ...header, rules: { ...header.rules, '../injected.js': '0'.repeat(64) } };
  assert.throws(() => loadReplayRules(foreign), /Unknown replay rule files/);
  assert.throws(() => loadReplayRules({ ...header, hard: '../source.js' }), /Invalid replay source digest/);
  assert.throws(() => loadReplayRules({ ...header, hard: '0'.repeat(64) }, { preferArchive: true, directory }), /Missing trusted rule bundle/);
  checks.push('Unknown files, invalid hashes and missing trusted bundles fail closed');

  const replay = process.argv.find(arg => arg.startsWith('--replay='))?.slice(9);
  let replayEvidence;
  if (replay) {
    const { report } = require('./study');
    const { analysePlacement } = require('./study-placement');
    const analysis = report(replay);
    const placement = analysePlacement(replay);
    const reference = require('../../docs/ai/hard/nguyenlong-plans.json');
    const {createHash}=require('node:crypto');
    assert.equal(createHash('sha256').update(JSON.stringify(placement,null,2)+'\n').digest('hex'), reference.placementReportSha256, 'Historical spatial evidence changed');
    assert.equal(analysis.ruleMode, 'archived');
    assert.ok(analysis.verifiedHardDecisions > 0);
    replayEvidence = { sourceReplay: hashState(fs.readFileSync(replay, 'utf8')),
      ruleMode: analysis.ruleMode, recordedHard: analysis.recordedHard, comparedHard: analysis.comparedHard,
      verifiedHardDecisions: analysis.verifiedHardDecisions,
      transitionsVerified: placement.transitionsVerified, winner: analysis.winner, turn: analysis.turn,
      identicalPlacementReport: true };
    checks.push('NguyenLong replay verifies every historical transition and recorded Hard decision after the live engine fix');
    checks.push('All placement evidence and counterfactual probes reproduce the original report unchanged');
  }
  const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
  const result = { node: process.version, checks, replayEvidence };
  if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
