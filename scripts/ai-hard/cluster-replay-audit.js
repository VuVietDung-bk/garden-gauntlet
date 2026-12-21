// Inspect the actual human formations under both old and experimental policies.
// Suggestions are counterfactual, never presented as actions from the replay.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules, archiveRules } = require('./replay-rules');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');

const input = process.argv.find(arg => arg.startsWith('--replay='))?.slice(9) ||
  'server/.data/study/nguyenlong-20261217T132936Z.jsonl';
const [header, ...events] = fs.readFileSync(input, 'utf8').trimEnd().split('\n').map(JSON.parse);
const historical = loadReplayRules(header, { preferArchive: true });
// Current rules include the fortress identity fix; select its trusted bundle.
const currentSource = archiveRules();
const accepted = loadReplayRules({ schema: 1, rules: currentSource.rules,
  hard: 'b5484bae899a80ceeee87d7557aaf257d59daa8cabb2392f45fda9c274368682' }, { preferArchive: true });
const picks = new Set(['cattail:p361', 'chard:p291', 'witch:p434', 'torch:p146', 'repeater:p161', 'cattail:p413']);
const rows = [];
let state = header.initial;
for (const event of events) {
  if (event.kind === 'human' && event.action.a === 'build' && picks.has(event.action.typeId + ':' + event.action.plotId)) {
    const position = E.normalizeFortressIds(structuredClone(state));
    position.players[position.current].aiLevel = 'hard';
    const stats = { trace: true };
    const suggestion = AI.decide(position, { experimentalHard: true, stats });
    const previous = accepted.AI.decide(position, { experimentalHard: true });
    rows.push({ turn: state.turn, seq: event.seq, recordedHumanAction: event.action,
      candidateSuggestion: suggestion, acceptedSuggestion: previous, gold: position.players[position.current].gold,
      publicPlayers: position.players.map(player => ({ id: player.id, tile: player.tile, laps: player.laps,
        cpVisited: player.cpVisited, shopOwned: player.shopOwned, gold: player.gold, items: player.items })),
      lanes: stats.trace.lanes,
      clusterPlans: stats.trace.clusterPlans,
      candidates: stats.trace.candidates.map(row => ({ action: row.action, score: row.score,
        preference: row.preference, strategicGarden: row.components.strategicGarden || 0 })),
      calls: stats.engineCalls });
  }
  state = event.kind === 'human' ? historical.G.applyIntent(state, event.action) : event.kind === 'walk' ?
    historical.E.advanceMove(state, null) : historical.AI.apply(state, event.action);
  assert.equal(hashState(state), event.hash, 'Replay divergence ' + event.seq);
}
assert.equal(rows.length, picks.size);
const result = { source: currentSource, controlHard: accepted.hard,
  replay: input, transitionsVerified: events.length, counterfactual: true, rows };
const output = process.argv.find(arg => arg.startsWith('--out='))?.slice(6);
if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ transitionsVerified: events.length, rows: rows.map(row => ({
  turn: row.turn, human: row.recordedHumanAction, candidate: row.candidateSuggestion,
  previous: row.acceptedSuggestion, lanes: row.lanes.length,
  strategicCandidates: row.candidates.filter(candidate => candidate.strategicGarden > 0) })) }, null, 2));
