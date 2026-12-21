// Independent engine continuations for every saved detector sample in a run.
// Exhaust forks within the documented bound; do not infer safety from a score.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const reportFile = flags.report || 'docs/ai/hard/evaluation-shared-battery-after.json';
const report = JSON.parse(fs.readFileSync(reportFile));
const frozen = JSON.parse(fs.readFileSync(flags.manifest || 'docs/ai/hard/shared-battery-experiment.json')).afterSource;
const { E } = loadReplayRules({ schema: 1, ...frozen }, { preferArchive: true });
const { createHash } = require('node:crypto');
const bundle = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/rules/' + frozen.bundle + '.json.gz')));
for (const file of ['shared/engine.js', 'shared/ai-hard.js']) assert.equal(report.source.rules[file],
  createHash('sha256').update(bundle.files[file]).digest('hex'));
function until(state, id) {
  for (let n = 0; state.current !== id && state.winner === null; n++) {
    assert.ok(n < state.players.length); state = E.endTurn(state);
  }
  return state;
}
function prepare(state, ward) {
  function use(id, target) {
    if (!state.players[state.current].items[id]) {
      if (E.itemBuyBlock(state, id)) return false;
      state = E.buyItem(state, id);
    }
    if (!E.canUseItem(state, id)) return false;
    const next = E.useItem(state, id, target);
    if (next === state) return false;
    state = next; return true;
  }
  if (ward) while ((state.players[state.current].aegisStacks || 0) < 2 && use('aegis', null)) {}
  if (!state.players[state.current].aegisStacks) for (const effect of ['root', 'slow'])
    if (E.hasEffect(state.players[state.current], effect)) use('antidote', { effect });
  while (state.players[state.current].hp < state.players[state.current].maxHp && use('heal', null)) {}
  return state;
}
function crossing(input, rival, face) {
  const outcomes = [], queue = [[E.commitMove(E.rollDice(input, face)), 0]];
  let nodes = 0, capped = false;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const [state, steps] = queue[cursor]; nodes++;
    if (state.winner !== null || !['move', 'fork'].includes(state.phase)) {
      outcomes.push({ winner: state.winner, tile: state.players[rival].tile, hp: state.players[rival].hp }); continue;
    }
    if (steps >= 32 || queue.length > 2048) { capped = true; continue; }
    for (const tile of state.phase === 'fork' ? state.pending.forkOptions : [null])
      queue.push([E.advanceMove(state, tile), steps + 1]);
  }
  return { face, nodes, capped, outcomes };
}
const cases = [];
for (const m of report.rows.flatMap(r => r.matches).filter(m => m.observations?.samples.length)) {
  const observation = JSON.parse(gunzipSync(fs.readFileSync(m.observations.observationFile)));
  for (const sample of observation.samples) {
    const state = sample.state, actor = state.players[state.current], graph = geometry(state.map);
    const row = { id: m.id, turn: state.turn, seat: state.current, reason: sample.reason,
      inputHash: hashState(state), gold: actor.gold, classification: 'unresolved' };
    if (sample.reason === 'ending-before-lethal-poison-with-remedy') {
      const after = until(E.endTurn(state), actor.id), player = after.players[actor.id];
      row.upkeep = { hp: player.hp, maxHp: player.maxHp, tile: player.tile, effects: player.effects };
      if (!E.hasEffect(player, 'poison') && player.hp === actor.hp && player.maxHp === actor.maxHp && player.tile === actor.tile) {
        row.classification = 'false-positive-effect-expires-before-upkeep';
      }
    } else if (sample.reason === 'ending-with-available-lethal-shot-on-finisher') {
      const enemies = state.players.filter(p => p.alive && p.id !== actor.id &&
        (state.gameMode !== '2v2' || p.team !== actor.team) && p.laps + 1 === state.targetLaps &&
        E.pastLastCheckpoint(state, p) && graph.toWin(state, p) <= 6 +
          (E.hasEffect(p, 'haste')?.power || 0) + (E.hasEffect(p, 'extramove')?.power || 0));
      row.continuations = [];
      for (const enemy of enemies) for (const seed of [101, 123]) {
        const incoming = until(E.endTurn({ ...state, rng: seed }), enemy.id);
        for (const ward of [false, true]) {
          const prepared = prepare(incoming, ward), p = prepared.players[enemy.id];
          const outcomes = Array.from({ length: 6 }, (_, i) => crossing(prepared, enemy.id, i + 1));
          row.continuations.push({ enemy: enemy.id, seed, ward, hp: p.hp, stacks: p.aegisStacks || 0,
            results: outcomes });
        }
      }
      const paths = row.continuations.flatMap(c => c.results);
      if (paths.length && paths.every(p => !p.capped && p.outcomes.every(o => o.winner === null ||
          !enemies.some(e => e.id === o.winner)))) row.classification = 'no-immediate-win-in-tested-defensive-replies';
    }
    cases.push(row);
  }
}
const out = flags.out || 'docs/ai/hard/defense-alert-audit.json';
fs.writeFileSync(out, JSON.stringify({ source: frozen, report: reportFile, cases,
  unresolved: cases.filter(c => c.classification === 'unresolved').length,
  scope: 'Every saved detector sample; samples are not every alert occurrence. Known upkeep, two explicit event seeds, six faces, exhaustive forks up to32 transitions/2048 queued states, legal heal/cure/ward. Other seats pass; enemy offensive purchases, Warp, destruction and later turns are outside this counterfactual. No claim that a non-immediate Launcher shot is always useless.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, cases: cases.length, unresolved: cases.filter(c => c.classification === 'unresolved').length }));
