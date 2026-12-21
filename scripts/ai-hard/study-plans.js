// Reconstruct the context and subsequent use of every action in a study replay.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules } = require('./replay-rules');

function analyse(file) {
  const [header, ...events] = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
  const { E, AI, G } = loadReplayRules(header);
  const humanId = header.initial.players.find(player => player.kind === 'human').id;
  const plants = [];
  const active = new Map();
  const actions = [];
  const turns = [];
  let game = header.initial;
  // Shovelling and building in one turn can reuse an engine ID.
  const plantKey = fort => JSON.stringify([fort.id, fort.plotId, fort.type, fort.owner]);
  const compact = (state, player) => ({
    tile: player.tile, laps: player.laps, hp: player.hp, maxHp: player.maxHp,
    sun: player.gold, items: { ...player.items }, effects: player.effects.map(effect => ({ ...effect })),
    rank: E.rankPlayers(state).findIndex(other => other.id === player.id) + 1,
    lastCheckpoint: player.lastCheckpoint, missingCheckpoints: E.missingCheckpoints(state, player),
    income: state.fortresses.reduce((sum, fort) => sum +
      (fort.owner === player.id && !fort.disabledTurns ? E.fortDef(fort.type).income || 0 : 0),
    state.config.passiveIncome || 0)
  });
  for (const [index, event] of events.entries()) {
    assert.equal(event.seq, index + 1);
    const before = game;
    const combat = [];
    game = E.observeCombat(change => combat.push(change), () =>
      event.kind === 'human' ? G.applyIntent(before, event.action) :
        event.kind === 'walk' ? E.advanceMove(before, null) : AI.apply(before, event.action));
    assert.equal(hashState(game), event.hash, 'Replay diverged at ' + event.seq);
    const oldPlants = new Map(before.fortresses.map(fort => [plantKey(fort), fort]));
    const nextPlants = new Map(game.fortresses.map(fort => [plantKey(fort), fort]));
    for (const fort of game.fortresses) {
      if (oldPlants.has(plantKey(fort))) continue;
      const near = before.fortresses.filter(other =>
        Math.max(Math.abs(other.x - fort.x), Math.abs(other.y - fort.y)) <= 1);
      const row = { id: fort.id, owner: fort.owner, type: fort.type, plot: fort.plotId,
        x: fort.x, y: fort.y, facing: fort.facing, built: event.turn, seq: event.seq,
        cost: fort.paidCost, adjacent: near.map(other => ({ id: other.id, type: other.type, owner: other.owner })),
        guardedOnBuild: E.rocketImpact(game, fort).id !== fort.id,
        shots: [], incomeCollected: 0, absorbed: [], removed: null };
      active.set(plantKey(fort), row);
      plants.push(row);
    }
    for (const shot of combat) {
      const source = before.fortresses.find(fort => fort.id === shot.fortressId &&
        fort.plotId === shot.plotId && fort.type === shot.source);
      if (source) active.get(plantKey(source))?.shots.push({ ...shot, seq: event.seq });
    }
    for (const fort of before.fortresses) {
      const record = active.get(plantKey(fort));
      if (!record) continue;
      const remaining = nextPlants.get(plantKey(fort));
      if (before.turn !== game.turn && fort.owner === game.current && remaining && !remaining.disabledTurns) {
        record.incomeCollected += E.fortDef(fort.type).income || 0;
      }
      if (remaining && remaining.cooldownLeft > fort.cooldownLeft && !E.fortDef(fort.type).global) {
        record.shots.push({ kind: 'activation', turn: event.turn, seq: event.seq, victim: before.current,
          effectsBefore: before.players[before.current].effects, effectsAfter: game.players[before.current].effects });
      }
      if (E.shieldLeftOf(fort) && (!remaining || E.shieldLeftOf(remaining) < E.shieldLeftOf(fort))) {
        record.absorbed.push({ seq: event.seq, turn: event.turn, action: event.action,
          loss: E.shieldLeftOf(fort) - (remaining ? E.shieldLeftOf(remaining) : 0) });
      }
      if (!remaining) {
        record.removed = { seq: event.seq, turn: event.turn, kind: event.kind, action: event.action,
          lifeLeft: fort.lifeLeft };
        active.delete(plantKey(fort));
      }
    }
    if (event.kind !== 'human') continue;
    const actor = before.players[humanId];
    const action = event.action;
    const plot = before.map.plots.find(pl => pl.id === action.plotId);
    const removed = before.fortresses.filter(fort => !nextPlants.has(plantKey(fort)));
    const row = { seq: event.seq, turn: event.turn, phase: event.phase, action,
      before: compact(before, actor), after: compact(game, game.players[humanId]),
      rivalsBefore: before.players.filter(p => p.id !== humanId).map(p => ({ id: p.id, ...compact(before, p) })),
      ...(plot ? { plot: { x: plot.x, y: plot.y } } : {}),
      removed: removed.map(fort => ({ id: fort.id, type: fort.type, owner: fort.owner, plot: fort.plotId })),
      combat
    };
    actions.push(row);
    if (action.a === 'endTurn' || game.winner !== null) {
      turns.push({ turn: event.turn, state: compact(before, actor),
        actions: actions.filter(entry => entry.turn === event.turn).map(entry => entry.seq) });
    }
  }
  const last = actions.at(-1);
  if (last && turns.at(-1)?.turn !== last.turn) {
    turns.push({ turn: last.turn, state: compact(game, game.players[humanId]),
      actions: actions.filter(entry => entry.turn === last.turn).map(entry => entry.seq) });
  }
  return { sourceReplay: hashState(fs.readFileSync(file, 'utf8')), map: game.mapId, seed: game.config.seed,
    winner: game.winner, endTurn: game.turn, humanId, transitionsVerified: events.length, actions, turns,
    finalPlayers: game.players.map(player => ({ id: player.id, ...compact(game, player) })),
    plants: plants.filter(fort => fort.owner === humanId) };
}

module.exports = { analyse };
if (require.main === module) {
  assert.ok(process.argv[2], 'Usage: node scripts/ai-hard/study-plans.js <replay.jsonl>');
  console.log(JSON.stringify(analyse(process.argv[2]), null, 2));
}
