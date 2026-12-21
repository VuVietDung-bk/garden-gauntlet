// Review covered alert categories on the frozen random population, without tuning.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const { hashState, randomStream } = require('../ai-baseline/runtime');
const manifest = require('../../docs/ai/hard/random-evaluation-experiment.json');
const report = JSON.parse(fs.readFileSync('docs/ai/hard/evaluation-random-native.json'));
assert.deepEqual(report.source, manifest.benchmarkSource);
const { E, AI, D } = loadReplayRules({ schema: 1, ...manifest.source }, { preferArchive: true });
const rows = [];
for (const group of report.rows) for (const match of group.matches) {
  if (!match.observations.samples.length) continue;
  const observation = JSON.parse(gunzipSync(fs.readFileSync(match.observations.observationFile)));
  for (const sample of observation.samples) {
    const state = sample.state, p = state.players[state.current], before = hashState(state), stats = { trace: true };
    const action = AI.decide(state, { experimentalHard: true, random: randomStream(20261220), stats });
    assert.equal(hashState(state), before);
    const graph = geometry(state.map), friendly = q => q.id === p.id || state.gameMode === '2v2' && q.team === p.team;
    const poison = E.hasEffect(p, 'poison');
    let upkeep;
    if (sample.reason === 'ending-before-lethal-poison-with-remedy') {
      let next = E.endTurn(state);
      for (let n = 0; next.current !== p.id && next.winner === null; n++) {
        assert.ok(n < state.players.length); next = E.endTurn(next);
      }
      const after = next.players[p.id];
      upkeep = { poisonBefore: poison, hp: after.hp, maxHp: after.maxHp, tile: after.tile,
        poisonAfter: E.hasEffect(after, 'poison') || null,
        expiredWithoutDamage: after.hp === p.hp && after.maxHp === p.maxHp && !E.hasEffect(after, 'poison'),
        resetDistance: after.maxHp > p.maxHp ? graph.toWin(state, { ...p, tile: p.lastCheckpoint }) - graph.toWin(state, p) : 0 };
    }
    const defense = stats.trace?.immediateDefense;
    rows.push({ id: match.id, map: group.map, mode: group.mode, size: group.size,
      classification: match.duration.classification, outcome: match.winner, reason: sample.reason,
      turn: state.turn, seat: p.id, inputHash: before, gold: p.gold, hp: p.hp, shopOwned: p.shopOwned,
      ownSteps: graph.toWin(state, p), income: stats.economy, items: p.items,
      otherPlayers: state.players.filter(q => q.id !== p.id).map(q => ({ id: q.id, friendly: friendly(q),
        steps: graph.toWin(state, q), hp: q.hp })),
      freePlots: sample.freePlots, buildable: sample.buildable, buyable: sample.buyable,
      rerunAction: action, rerunMatchedRecorded: JSON.stringify(action) === JSON.stringify(sample.action),
      calls: stats.engineCalls, capped: !!stats.capped, upkeep,
      defense: defense && { targets: defense.targets, forecasts: defense.forecasts, selected: defense.selected,
        inconclusive: defense.inconclusive, alternativesCapped: defense.alternativesCapped },
      finishFunding: stats.trace?.finishFunding,
      topCandidates: stats.trace?.candidates?.slice().sort((a,b) => b.score-a.score).slice(0,5)
        .map(c => ({ action: c.action, score: c.score })) });
  }
}
const totals = report.rows.flatMap(r => r.matches).reduce((counts, m) => {
  for (const [k,n] of Object.entries(m.observations.counts)) counts[k] = (counts[k] || 0) + n;
  return counts;
}, {});
const out = 'docs/ai/hard/random-behavior-review.json';
fs.writeFileSync(out, JSON.stringify({ source: manifest.source, totals, savedSamples: rows.length, rows,
  scope: 'Every saved sample from covered detector categories; repeated occurrences are counted but not all have separate snapshots. Reruns are diagnostic at the saved public state with a fixed policy-random stream, not a replay of the entire native game. Poison check applies known end-turn expiry/upkeeps while other seats pass. No weights, policy, seeds or outcomes changed. Absence of covered alerts is not perfect-play proof.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, samples: rows.length, matched: rows.filter(r=>r.rerunMatchedRecorded).length,
  poison: rows.filter(r=>r.upkeep).map(r=>({id:r.id,turn:r.turn,upkeep:r.upkeep})),
  wealth: rows.filter(r=>r.reason.includes('wealth')).map(r=>({id:r.id,turn:r.turn,gold:r.gold,ownSteps:r.ownSteps,
    others:r.otherPlayers,items:r.items,buyable:r.buyable,top:r.topCandidates?.slice(0,2),funding:r.finishFunding})) }, null, 2));
