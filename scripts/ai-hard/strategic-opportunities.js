// Actual finance-cohort omissions: a discarded global map winner and two
// generic farm locations must not erase useful remaining strategic objectives.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const control = JSON.parse(fs.readFileSync('docs/ai/hard/cash-flow-runtime-freeze.json')).source;
const old = loadReplayRules({ schema: 1, ...control }, { preferArchive: true });
const rows = [];
function inspect(state) {
  const before = JSON.stringify(state), stats = { trace: true };
  const action = AI.decide(state, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(state), before); assert.ok(stats.engineCalls <= 192);
  return { action, stats };
}
function outcomes(board, target, face) {
  const events = [], queue = [E.commitMove({ ...board, current: target, phase: 'rolled', dice: face,
    rng: 19122026, log: [], simulatedKnockouts: {} })], results = [];
  for (let i = 0; i < queue.length; i++) {
    assert.ok(i < 2000);
    const s = queue[i], p = s.players[target];
    if (!['move', 'fork'].includes(s.phase)) {
      results.push({ tile: p.tile, hp: p.hp, remaining: geometry(s.map).toWin(s, p),
        knockout: s.simulatedKnockouts[target] || 0, winner: s.winner, effects: p.effects });
    } else for (const option of s.phase === 'fork' ? s.pending.forkOptions : [null])
      queue.push(E.observeCombat(event => events.push(event), () => E.advanceMove(s, option)));
  }
  return { results, events };
}
for (const [id, turn] of [['work-2v2-4-704-BA', 582], ['work-2v2-4-704-BA', 591], ['work-race-4-704-AB', 776]]) {
  const file = 'docs/ai/hard/observations-finance/' + id + '.json.gz';
  const d = JSON.parse(gunzipSync(fs.readFileSync(file)));
  const s = d.samples.find(x => x.turn === turn && x.reason === 'extreme-wealth-with-legal-spending').state;
  assert.deepEqual(old.AI.decide(s, { experimentalHard: true }), { type: 'endTurn' });
  let current = s, completed, excavated, sequence = [];
  for (let step = 0; step < 3; step++) {
    const r = inspect(current), a = r.action;
    assert.notEqual(a.type, 'endTurn', 'Do not abandon the actual construction');
    if (a.type === 'shovel') {
      assert.equal(excavated, undefined);
      excavated = current.fortresses.find(f => f.id === a.fortressId).plotId;
    }
    const next = AI.apply(current, a); assert.notEqual(next, current);
    sequence.push({ action: a, calls: r.stats.engineCalls, replacementSites: r.stats.trace.replacementSites });
    current = next;
    if (a.type === 'build') {
      assert.ok(!E.fortDef(a.typeId).income && E.fortDef(a.typeId).category !== 'decoy');
      if (excavated) assert.equal(a.plotId, excavated);
      completed = current.fortresses.find(f => f.plotId === a.plotId); break;
    }
  }
  assert.ok(completed);
  const counterfactuals = [];
  for (const target of s.players.filter(p => p.alive && p.id !== s.current &&
      (s.gameMode !== '2v2' || p.team !== s.players[s.current].team))) {
    for (let face = 1; face <= 6; face++) {
      const before = outcomes(s, target.id, face), after = outcomes(current, target.id, face);
      counterfactuals.push({ target: target.id, face, before: before.results, after: after.results,
        newPlantEvents: after.events.filter(e => e.fortressId === completed.id) });
    }
  }
  const nextAction = inspect(current).action;
  const entryProbes = [];
  for (const tile of s.map.tiles.filter(t => t.id !== s.map.start &&
      E.coversTile(completed, t.x, t.y, E.effRange(current, completed)))) {
    for (const previous of s.map.tiles.filter(t => t.out.includes(tile.id))) {
      for (const target of s.players.filter(p => p.id !== s.current &&
          (s.gameMode !== '2v2' || p.team !== s.players[s.current].team))) {
        const relocate = board => ({ ...board, players: board.players.map(p => p.id === target.id ?
          { ...p, tile: previous.id } : p) });
        const before = outcomes(relocate(s), target.id, 1), after = outcomes(relocate(current), target.id, 1);
        entryProbes.push({ target: target.id, from: previous.id, entry: tile.id,
          before: before.results, after: after.results,
          newPlantEvents: after.events.filter(e => e.fortressId === completed.id) });
      }
    }
  }
  assert.ok(entryProbes.some(p => p.newPlantEvents.length), 'A permanent emplacement must have an actual engine firing witness');
  rows.push({ input: file, turn, actor: s.current, gold: s.players[s.current].gold,
    controlAction: { type: 'endTurn' }, sequence, plant: completed,
    guarded: E.rocketImpact(current, completed).id !== completed.id,
    nextAction, counterfactuals, entryProbes });
}
const report = { source: archiveRules(), control, rows,
  assumptions: 'Actual recorded states. Counterfactuals use each rival current position and all six dice/forks, a separate fixed public land-event seed, without intervening turns or item purchases. Entry probes explicitly relocate the same rivals immediately upstream of the new firing tiles, keeping HP/effects/board; these are constructed operational witnesses, not predictions of the current next move. These demonstrate local effects, not a whole-game win, optimal investment or guaranteed long-term survival. An unguarded formation is not counted as fortified.' };
const out = 'docs/ai/hard/strategic-opportunities.json';
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, rows: rows.map(r => ({ turn: r.turn, sequence: r.sequence.map(x => x.action),
  guarded: r.guarded, nextAction: r.nextAction, firingCases: r.counterfactuals.filter(c => c.newPlantEvents.length).length,
  entryWitnesses: r.entryProbes.filter(c => c.newPlantEvents.length).length })) }, null, 2));
