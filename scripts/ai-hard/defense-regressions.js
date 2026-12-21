// Save each source's regression evidence without overwriting historical reports.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { archiveRules } = require('./replay-rules');
const source = archiveRules(), temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-defense-regressions-'));
const fixed = name => 'docs/ai/hard/' + name + '.json';
const entries = [
  ['actions'], ['planning-regressions', fixed('planning-regressions')],
  ['strategic-clusters', path.join(temporary, 'clusters.json')],
  ['cash-flow-regressions', fixed('cash-flow-regressions')], ['income-limit', fixed('income-limit-checks')],
  ['map-ranking-diagnostic', fixed('late-placement-diagnostic')], ['finish-funding', fixed('finish-funding-checks')],
  ['mine-puff-study', fixed('mine-puff-study')], ['shop-fallback', fixed('shop-fallback-checks')],
  ['ordnance-formation', fixed('ordnance-formation-checks')], ['simulation', fixed('simulation-checks')],
  ['immediate-defense', fixed('immediate-defense-checks')], ['shared-battery', fixed('shared-battery-checks')]
];
const results = [];
try {
  for (const [script, report] of entries) {
    const file = 'scripts/ai-hard/' + script + '.js';
    const previous = report && fs.existsSync(report) ? fs.readFileSync(report) : null;
    const args = script === 'strategic-clusters' ? ['--out=' + report]
      : script === 'map-ranking-diagnostic' ? ['--assert-static'] : [];
    try {
      const run = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', maxBuffer: 2e6 });
      assert.equal(run.status, 0, script + ' failed: ' + run.stderr.slice(-2000));
      const result = { script, scriptSha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), exit: run.status,
        ...(report ? { report: JSON.parse(fs.readFileSync(report)) } : { stdout: run.stdout }) };
      if (result.report?.source) assert.deepEqual(result.report.source, source, script + ' changed rules');
      results.push(result);
    } finally {
      if (report) { if (previous) fs.writeFileSync(report, previous); else fs.rmSync(report, { force: true }); }
    }
  }
  assert.deepEqual(archiveRules(), source, 'Source changed during regression group');
  const out = process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'docs/ai/hard/shared-battery-regressions.json.gz';
  fs.writeFileSync(out, gzipSync(JSON.stringify({ source, results,
    scope: 'Functional/regression evidence, not full-game strength or performance. Original per-script reports restored after capture.' })));
  console.log(JSON.stringify({ out, groups: results.length, hard: source.hard }));
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
