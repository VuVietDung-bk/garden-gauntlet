const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { geometry } = require('./geometry');
const { loadReplayRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const saved = JSON.parse(gunzipSync(fs.readFileSync(flags.input || 'docs/ai/hard/race-705-finishing-inputs.json.gz')));
const { E } = loadReplayRules({ schema: 1, ...saved.source }, { preferArchive: true });
const inputs = saved.captures.filter(c => c.reason === 'requested-turn' && c.state.phase === 'roll');
const rows = [];
function apply(s, action, ...args) {
  const next = E[action](s, ...args);
  assert.notEqual(next, s, action + ' rejected');
  return next;
}
function walk(s, face) {
  const branches = [{ state: E.commitMove(E.rollDice(s, face)), path: [] }], results = [];
  for (let i = 0; i < branches.length; i++) {
    assert.ok(i < 1000);
    const { state, path } = branches[i];
    if (!['move', 'fork'].includes(state.phase)) {
      const p = state.players[state.current];
      results.push({ face, path, win: state.winner === p.id, tile: p.tile, hp: p.hp,
        remaining: geometry(state.map).toWin(state, p),
        knockedOut: state.simulatedKnockouts[p.id] || 0 });
      continue;
    }
    for (const choice of state.phase === 'fork' ? state.pending.forkOptions : [null])
      branches.push({ state: E.advanceMove(state, choice), path: choice ? [...path, choice] : path });
  }
  return results;
}
for (const capture of inputs) {
  const start = { ...structuredClone(capture.state), rng: 17032026, log: [], simulatedKnockouts: {} };
  const actor = start.players[start.current];
  const variants = [];
  for (const wards of [0, 1, 2]) {
    let state = start;
    for (let i = 0; i < wards; i++) {
      state = apply(state, 'buyItem', 'aegis');
      state = apply(state, 'useItem', 'aegis', null);
    }
    const outcomes = [1, 2, 3, 4, 5, 6].flatMap(face => walk(state, face));
    const summary = { wards, paid: actor.gold - state.players[actor.id].gold, outcomes,
      wins: outcomes.filter(o => o.win).length, branches: outcomes.length,
      meanRemaining: outcomes.reduce((n, o) => n + o.remaining, 0) / outcomes.length };
    variants.push(summary);
  }
  if (Object.hasOwn(flags, 'cures')) for (const effect of ['root', 'slow']) {
    if (!E.hasEffect(actor, effect) || E.itemBuyBlock(start, 'antidote')) continue;
    let state = apply(start, 'buyItem', 'antidote');
    state = apply(state, 'useItem', 'antidote', { effect });
    const outcomes = [1, 2, 3, 4, 5, 6].flatMap(face => walk(state, face));
    variants.push({ cure: effect, paid: actor.gold - state.players[actor.id].gold, outcomes,
      wins: outcomes.filter(o => o.win).length, branches: outcomes.length,
      meanRemaining: outcomes.reduce((n, o) => n + o.remaining, 0) / outcomes.length });
  }
  rows.push({ turn: start.turn, tile: actor.tile, hp: actor.hp, gold: actor.gold,
    actualAction: capture.action, variants });
}
const report = { source: saved.executedHardSource, rows,
  assumptions: 'Counterfactuals on recorded public positions. Enumerates all six dice and selectable forks with a separate fixed public event seed. Opponents do not act during this current move. Branch means are descriptive, not full-game win probabilities.' };
assert.ok(!flags.input || flags.out, 'Custom inputs require a separate output');
fs.writeFileSync(flags.out || 'docs/ai/hard/race-705-finishing-probes.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(rows.map(row => ({ turn: row.turn, tile: row.tile,
  variants: row.variants.map(({ wards, cure, paid, wins, branches, meanRemaining }) => ({ wards, cure, paid, wins, branches, meanRemaining })) })), null, 2));
