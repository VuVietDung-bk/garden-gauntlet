// Reproduce every registered remaining loss/outlier; resume only verified files.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { spawn } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { archiveRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const selection = JSON.parse(fs.readFileSync(flags.selection || 'docs/ai/hard/funding-review-selection.json'));
const indexFile = flags.index || 'docs/ai/hard/funding-reviews/index.json';
const measured = JSON.parse(fs.readFileSync(selection.report));
const observer = createHash('sha256').update(fs.readFileSync('scripts/ai-hard/observe-match.js')).digest('hex');
const rows = [], errors = [];
const cases = [...selection.cases].sort((a, b) => Number(a.reason !== 'loss') - Number(b.reason !== 'loss') || a.turns - b.turns);
let cursor = 0;
function verify(c) {
  const data = JSON.parse(gunzipSync(fs.readFileSync(c.out)));
  assert.deepEqual(data.executedHardSource, selection.source, c.id + ' source');
  assert.equal(data.observer, observer, c.id + ' observer');
  const expected = measured.rows.flatMap(r => r.matches).find(m => m.id === c.id);
  assert.deepEqual([data.outcome.winnerLevel, data.outcome.turns, data.outcome.steps],
    [expected.winner, expected.turns, expected.steps], c.id + ' outcome');
  assert.deepEqual(data.captureSelection, { requestedTurns: c.captureTurns, requestedEndTurns: c.captureEndTurns });
  assert.equal(data.sharedDice.compared, expected.chance.dice.length);
  assert.equal(data.sharedDice.mismatches, 0);
  assert.ok(data.plantEvents.length > 0);
  assert.ok(data.publicEvents.length > 0);
  return { id: c.id, file: c.out, outcome: data.outcome, captures: data.captures.length,
    plantEvents: data.plantEvents.length, combatEvents: data.publicEvents.length,
    sharedDice: data.sharedDice, bytes: fs.statSync(c.out).size };
}
async function worker() {
  while (cursor < cases.length && !errors.length) {
    const c = cases[cursor++];
    try {
      if (!fs.existsSync(c.out)) {
        assert.deepEqual(archiveRules(), selection.source, 'Do not change policy during review');
        fs.mkdirSync(require('node:path').dirname(c.out), { recursive: true });
        console.log(JSON.stringify({ started: c.id }));
        const args = ['scripts/ai-hard/observe-match.js', '--report=' + selection.report,
          '--baseline=' + (selection.baseline || 'docs/ai/hard/shop-audit.json'), '--id=' + c.id,
          '--capture-turns=' + c.captureTurns.join(','), '--capture-end-turns=' + c.captureEndTurns.join(','),
          '--capture-phases=all', '--capture-ordnance', '--capture-plants', '--out=' + c.out];
        await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', chunk => { stderr += chunk; });
          child.once('error', reject);
          child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(c.id + ': ' + signal + '/' + code + '\n' + stderr)));
        });
      }
      const row = verify(c); rows.push(row);
      fs.mkdirSync(require('node:path').dirname(indexFile), { recursive: true });
      fs.writeFileSync(indexFile, JSON.stringify({ source: selection.source,
        observer, complete: rows.length === cases.length, rows }, null, 2) + '\n');
      console.log(JSON.stringify({ completed: c.id, turns: row.outcome.turns, captures: row.captures, bytes: row.bytes }));
    } catch (error) { errors.push(error); }
  }
}
Promise.all([worker(), worker()]).then(() => {
  if (errors.length) throw errors[0];
  assert.equal(rows.length, cases.length);
  console.log('Verified all ' + rows.length + ' registered games');
}).catch(error => { console.error(error); process.exitCode = 1; });
