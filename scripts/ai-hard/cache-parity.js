// Behavioral parity against a frozen policy on actual recorded public states.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { hashState } = require('../ai-baseline/runtime');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const frozen = JSON.parse(fs.readFileSync(flags.control || 'docs/ai/hard/cash-flow-freeze.json'));
const old = loadReplayRules({ schema: 1, ...frozen.source }, { preferArchive: true });
const current = archiveRules();
const changedRules = Object.keys(current.rules).filter(file => current.rules[file] !== frozen.source.rules[file]);
if (Object.hasOwn(flags, 'legacy-mine-cache')) assert.deepEqual(changedRules, ['shared/ai.js'],
  'Only the legacy mine-search implementation may differ in this comparison');
else if (Object.hasOwn(flags, 'simulation-board-sharing')) assert.deepEqual(changedRules, ['shared/engine.js'],
  'Only the engine simulation-copy implementation may differ in this comparison');
else assert.deepEqual(current.rules, frozen.source.rules);
const groups = new Map();
function add(origin, state) {
  if (!state || state.players[state.current].aiLevel !== 'hard') return;
  const key = [state.map.id, state.gameMode, state.players.length, state.phase,
    state.fortresses.length >= 480 ? 'dense' : 'open'].join(':');
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push({ origin, state });
}
for (const directory of ['observations-map', 'observations-before', 'observations-after', 'observations-control']) {
  for (const name of fs.readdirSync('docs/ai/hard/' + directory).filter(n => n.endsWith('.json.gz'))) {
    const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/' + directory + '/' + name)));
    const seen = new Set();
    for (const sample of d.samples) {
      const key = sample.turn + ':' + sample.state.current + ':' + sample.state.phase;
      if (!seen.has(key)) { add(directory + '/' + name + ':' + key, sample.state); seen.add(key); }
    }
  }
}
for (const name of ['race-701-map-review', 'race-704-map-review', 'race-705-map-review']) {
  const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/' + name + '.json.gz')));
  for (const c of d.captures.filter(c => c.reason === 'requested-turn')) add(name + ':' + c.turn + ':' + c.state.phase, c.state);
}
const selected = [], limit = Number(flags.limit || 180);
if (flags.extra) for (const file of flags.extra.split(',')) {
  const d = JSON.parse(gunzipSync(fs.readFileSync(file)));
  for (const entry of [...(d.captures || []), ...(d.samples || [])]) {
    const state = entry.state;
    if (state?.players[state.current].aiLevel === 'hard') selected.push({
      origin: file + ':' + entry.turn + ':' + entry.reason, state });
  }
}
if (fs.existsSync('docs/ai/hard/observations-finance')) {
  for (const name of fs.readdirSync('docs/ai/hard/observations-finance').filter(n => n.endsWith('.json.gz'))) {
    const d = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/observations-finance/' + name)));
    for (const s of d.samples.filter(s => s.reason.includes('extreme') || s.reason.includes('lethal')))
      selected.push({ origin: 'observations-finance/' + name + ':' + s.turn + ':' + s.reason, state: s.state });
  }
}
for (let round = 0; selected.length < limit; round++) {
  let added = 0;
  for (const group of groups.values()) if (group[round] && selected.length < limit) { selected.push(group[round]); added++; }
  if (!added) break;
}
assert.ok(selected.length >= 80);
if (Object.hasOwn(flags, 'uncapped')) for (const sample of selected)
  sample.state = { ...sample.state, config: { ...sample.state.config, aiHardIncomeLimit: 0 } };
const rows = [];
for (const { origin, state } of selected) {
  const untouched = hashState(state), a = { trace: true }, b = { trace: true };
  const before = old.AI.decide(state, { experimentalHard: true, stats: a });
  const after = AI.decide(state, { experimentalHard: true, stats: b });
  assert.equal(hashState(state), untouched, origin + ' mutated');
  assert.deepEqual(after, before, origin + ' action');
  assert.equal(b.engineCalls, a.engineCalls, origin + ' engine budget');
  assert.equal(b.capped, a.capped, origin + ' budget cap');
  assert.deepEqual(b.trace, a.trace, origin + ' candidate scores or plans');
  assert.notEqual(AI.apply(state, after), state);
  rows.push({ origin, phase: state.phase, plants: state.fortresses.length, action: after, calls: b.engineCalls });
}
const report = { source: current, control: frozen.source, verified: rows.length, rows,
  changedRules,
  incomeOverride: Object.hasOwn(flags, 'uncapped') ? 0 : null,
  scope: 'Round-robin real recorded states across map/mode/size/phase and density; exact action, engine-call, trace score/plan and state-purity parity. This is a regression corpus, not proof of equivalence on every possible state or a new strength acceptance.' };
const out = flags.out || 'docs/ai/hard/cache-parity.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, verified: rows.length, groups: groups.size, source: current.hard, control: frozen.source.hard }, null, 2));
