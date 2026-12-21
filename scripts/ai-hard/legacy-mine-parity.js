// Exercise the legacy proposal's mine search with dense recorded boards.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { randomStream, hashState } = require('../ai-baseline/runtime');
const control = require('../../docs/ai/hard/income-experiment.json').source;
const old = loadReplayRules({ schema: 1, ...control }, { preferArchive: true });
const source = archiveRules();
assert.equal(source.hard, control.hard);
assert.deepEqual(Object.keys(source.rules).filter(f => source.rules[f] !== control.rules[f]), ['shared/ai.js']);
const selected = [], counts = new Map();
for (const name of fs.readdirSync('docs/ai/hard/observations-before').filter(n => n.endsWith('.json.gz'))) {
  const data = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-before/' + name)));
  for (const sample of data.samples) {
    const s = sample.state, key = [s.map.id, s.gameMode, s.players.length].join(':');
    if (s.phase !== 'action' || s.fortresses.length < 480 || (counts.get(key) || 0) >= 5) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
    selected.push({ origin: name + ':' + sample.turn, state: s });
  }
}
assert.ok(selected.length >= 15);
const rows = [];
for (const { origin, state } of selected) for (const variant of ['recorded', 'mine-ready', 'rocket-ready']) {
  const s = structuredClone(state), actor = s.players[s.current];
  if (variant !== 'recorded') {
    Object.assign(actor, { items: { [variant === 'mine-ready' ? 'mine' : 'rocket']: 1 },
      effects: [], usedItemThisTurn: false });
    s.fortresses = s.fortresses.map(f => f.owner === actor.id && E.fortDef(f.type).global
      ? { ...f, cooldownLeft: Math.max(1, f.cooldownLeft) } : f);
  }
  const untouched = hashState(s), draws = [0, 0], actions = [];
  for (const [i, policy] of [old.AI, AI].entries()) {
    const stream = randomStream(191219);
    actions.push(policy.decide(s, { level: 'medium', random: () => { draws[i]++; return stream(); } }));
  }
  assert.deepEqual(actions[1], actions[0], origin + ':' + variant);
  assert.equal(draws[0], draws[1], 'Random consumption changed');
  assert.equal(hashState(s), untouched, 'Decision mutated its input');
  assert.notEqual(AI.apply(s, actions[1]), s, 'Action rejected');
  rows.push({ origin, variant, plants: s.fortresses.length, action: actions[1], draws: draws[1] });
}
assert.ok(rows.filter(r => r.variant === 'mine-ready' && r.action.itemId === 'mine').length >= 10,
  'Need positive mine selections, not just paths that return earlier');
const out = 'docs/ai/hard/cache-legacy-medium-parity.json';
fs.writeFileSync(out, JSON.stringify({ source, control, verified: rows.length, rows,
  scope: 'Medium exact action/random-consumption/purity on recorded dense Action boards plus explicitly modified Mine/Rocket-ready variants. Synthetic variants remove statuses and defer own global shots to exercise item decisions. Not a strength benchmark.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, verified: rows.length,
  positiveMines: rows.filter(r => r.variant === 'mine-ready' && r.action.itemId === 'mine').length }));
