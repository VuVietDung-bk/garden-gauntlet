// Keep two real abnormal states visible across policy revisions.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const { archiveRules } = require('./replay-rules');
const cases = [
  ['work-race-4-702-AB', 632], ['work-race-4-704-AB', 661]
];
function inspect(s) {
  const before = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before);
  assert.ok(stats.engineCalls <= 192);
  return { action, stats };
}
const rows = cases.map(([id, turn]) => {
  const data = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-after/' + id + '.json.gz')));
  const s = data.samples.find(sample => sample.turn === turn && sample.reason === 'extreme-wealth-with-legal-spending').state;
  const actual = inspect(s), alternatives = [];
  if (E.hasEffect(s.players[s.current], 'buildlock') && !E.itemBuyBlock(s, 'antidote')) {
    const bought = AI.apply(s, { type: 'buyItem', itemId: 'antidote' });
    const cleared = AI.apply(bought, { type: 'useItem', itemId: 'antidote', target: { effect: 'buildlock' } });
    assert.notEqual(bought, s); assert.notEqual(cleared, bought);
    alternatives.push({ sequence: [{ type: 'buyItem', itemId: 'antidote' },
      { type: 'useItem', itemId: 'antidote', target: { effect: 'buildlock' } }], after: inspect(cleared) });
  }
  return { id, turn, seat: s.current, gold: s.players[s.current].gold, actual, alternatives,
    verdict: 'needs-review', note: 'Legal actions and model scores only; do not clear the whole long-match behavior from one different action.' };
});
const report = { source: archiveRules(), rows };
const out = process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'docs/ai/hard/late-economy-current.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(rows.map(r => ({ id: r.id, turn: r.turn, action: r.actual.action,
  fortification: r.actual.stats.trace.fortification, conversions: r.actual.stats.trace.replacementPlans.map(p => ({ sequence: p.sequence, score: p.score })),
  afterCure: r.alternatives.map(a => a.after.action) })), null, 2));
