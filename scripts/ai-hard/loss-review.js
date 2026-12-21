// Read specific losses before changing policy. All alternatives use public state.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const forcedKeys = new Set((flags['capture-keys'] || '').split(',').filter(Boolean));
const frozen = require('../../docs/ai/hard/plant-budget-final-freeze.json');
const reference = require('../../docs/ai/hard/strategic-clusters-v2-freeze.json');
const source = archiveRules();
assert.equal(source.hard, frozen.source.hard, 'Review must reproduce the measured policy');
const previous = loadReplayRules({ schema: 1, rules: reference.source.rules, hard: reference.source.hard }, { preferArchive: true });
const measured = require('../../docs/ai/hard/plant-budget-final-work-620.json');
const expected = new Map(measured.rows.flatMap(row => row.matches.map(match => [match.id, match])));
const selected = (flags.cases || 'race:621:AB:2,2v2:630:BA:4,2v2:621:BA:4,2v2:624:AB:4').split(',').map(value => {
  const [mode, index, order, size] = value.split(':');
  return { mode, index: Number(index), swapped: order === 'BA', size: Number(size) };
});
const rows = [], inputs = {};

function geometry(map) {
  const byId = new Map(map.tiles.map((tile, index) => [tile.id, index]));
  const checkpoints = map.requireCheckpoints ? map.checkpoints : [];
  const full = (1 << checkpoints.length) - 1;
  const bit = new Map(checkpoints.map((id, index) => [id, 1 << index]));
  const cache = new Map();
  function remaining(tileId, visited) {
    const mask = checkpoints.reduce((mask, id) => mask | (visited[id] ? bit.get(id) : 0), 0);
    const key = tileId + ':' + mask;
    if (cache.has(key)) return cache.get(key);
    const queue = [[tileId, mask, 0]], seen = new Set([key]);
    for (let scan = 0; scan < queue.length; scan++) {
      const [id, held, steps] = queue[scan];
      for (const next of map.tiles[byId.get(id)].out) {
        const banked = held | (bit.get(next) || 0);
        if (next === map.start && banked === full) { cache.set(key, steps + 1); return steps + 1; }
        const nextKey = next + ':' + banked;
        if (!seen.has(nextKey)) { seen.add(nextKey); queue.push([next, banked, steps + 1]); }
      }
    }
    return Infinity;
  }
  const lap = remaining(map.start, {});
  return { remaining, toWin: (state, player) => player.laps >= state.targetLaps ? 0 :
    remaining(player.tile, player.cpVisited) + (state.targetLaps - player.laps - 1) * lap };
}

withRuntime(true, runtime => {
  const { E, D } = runtime;
  for (const item of selected) {
    const pair = { suite: 'work', policy: 'full', ...item,
      map: ['medium', 'large', 'hard-negative'][item.index % 3], budget: 'per-seat' };
    if (pair.map === 'hard-negative') D.MAPS[pair.map] = require('../../shared/maps').buildMap({
      ...require('../ui-fixtures/custom-negative.json'), id: pair.map });
    const setup = job(D, pair, item.swapped);
    let graph, step = 0, snapshots = 0;
    const actions = [], transitions = [], drawCounts = setup.seats.map(() => 0), savedTurns = new Set();
    const sameSide = (state, a, b) => a === b || state.gameMode === '2v2' && state.players[a].team === state.players[b].team;
    const compact = state => state.players.map(player => ({ id: player.id, level: player.aiLevel,
      team: player.team, tile: player.tile, laps: player.laps, checkpoint: player.lastCheckpoint,
      visited: player.cpVisited, toWin: graph.toWin(state, player), hp: player.hp, maxHp: player.maxHp,
      gold: player.gold, shop: player.shopOwned, items: player.items, effects: player.effects,
      usedItem: player.usedItemThisTurn, stock: Object.fromEntries(['antidote', 'heal', 'aegis', 'swap', 'rocket'].map(id => [id, E.shopStockOf(player, id)])) }));
    const run = runMatch({ ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
      ai: {
        decide(state, random) {
          graph ||= geometry(state.map);
          const actor = state.players[state.current], stats = { trace: actor.aiLevel === 'hard' && state.phase === 'action' };
          const action = AI.decide(state, { experimentalHard: true, stats, random: () => { drawCounts[state.current]++; return random(); } });
          if (actor.aiLevel !== 'hard') return action;
          const old = previous.AI.decide(state, { experimentalHard: true });
          const differs = JSON.stringify(old) !== JSON.stringify(action);
          const warpOptions = [];
          const publicState = { ...state, rng: 173 + state.turn * 31 + actor.id, config: { ...state.config, seed: undefined },
            log: [], simulatedKnockouts: {} };
          if (state.phase === 'action' && !actor.items.swap && !E.itemBuyBlock(state, 'swap')) {
            const beforeHash = hashState(state);
            const purchased = E.buyItem(publicState, 'swap');
            if (E.canUseItem(purchased, 'swap')) for (const rival of state.players) {
              if (sameSide(state, actor.id, rival.id) || E.pastLastCheckpoint(state, rival)) continue;
              const exchanged = E.useItem(purchased, 'swap', { playerId: rival.id });
              if (exchanged === purchased) continue;
              const sideLead = game => Math.min(...game.players.filter(player => sameSide(game, actor.id, player.id)).map(player => graph.toWin(game, player)));
              const rivals = game => Math.min(...game.players.filter(player => !sameSide(game, actor.id, player.id)).map(player => graph.toWin(game, player)));
              const ownGain = sideLead(state) - sideLead(exchanged), enemyLoss = rivals(exchanged) - rivals(state);
              if (ownGain + enemyLoss >= 8 || exchanged.winner !== null) warpOptions.push({ target: rival.id,
                ownDistance: [sideLead(state), sideLead(exchanged)], rivalDistance: [rivals(state), rivals(exchanged)],
                ownGain, enemyLoss, goldAfter: exchanged.players[actor.id].gold, winner: exchanged.winner });
            }
            assert.equal(hashState(state), beforeHash, 'Counterfactual mutated the real game');
          }
          const cureSkipped = state.phase === 'roll' && actor.items.antidote > 0 &&
            ['root', 'slow'].some(id => E.hasEffect(actor, id)) && action.itemId !== 'antidote';
          const key = setup.id + ':' + (step + 1);
          const row = { key, step: step + 1, turn: state.turn, phase: state.phase, seat: actor.id,
            action, previousActionOnSamePosition: old, differs, players: compact(state), warpOptions,
            cureSkipped, candidateHasWarpPurchase: !!(stats.trace && stats.trace.candidates.some(row => row.action.type === 'buyItem' && row.action.itemId === 'swap')) };
          const saveTurn = state.turn + ':' + actor.id;
          if (forcedKeys.has(key) || snapshots < 40 && !savedTurns.has(saveTurn) && (warpOptions.length || cureSkipped || differs && snapshots < 10)) {
            inputs[key] = { state: structuredClone(state), drawCounts: [...drawCounts], setup, row,
              trace: stats.trace || null };
            savedTurns.add(saveTurn); snapshots++;
            row.captured = true;
          }
          actions.push(row);
          return action;
        }, apply: AI.apply
      },
      onTransition(before, after, event) {
        step++;
        if (event.action?.type === 'move' && before.players[before.current].aiLevel === 'hard' || after.winner !== null) {
          transitions.push({ step, turn: before.turn, action: event.action,
            before: compact(before), after: compact(after) });
        }
      }
    }, setup);
    const original = expected.get(run.id);
    assert.notEqual(run.outcome.status, 'ai-error', JSON.stringify(run.events.at(-1)?.error));
    assert.ok(original);
    assert.deepEqual([run.outcome.winnerLevel, run.outcome.turns, run.outcome.steps, run.outcome.status],
      [original.winner, original.turns, original.steps, original.status], 'Did not reproduce ' + run.id);
    rows.push({ id: run.id, map: pair.map, outcome: run.outcome, actions, transitions,
      firstDifference: actions.find(row => row.differs),
      missedWarpTurns: [...new Set(actions.filter(row => row.warpOptions.length).map(row => row.turn))],
      skippedCureTurns: [...new Set(actions.filter(row => row.cureSkipped).map(row => row.turn))] });
  }
});
const report = { source, reference: reference.source, selection: selected,
  note: 'Analysis only. Warp alternatives use public positions, funds and stock; no future dice. Road distances ignore future attacks and events.', rows };
if (flags.out) fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + '\n');
if (flags.inputs) fs.writeFileSync(flags.inputs, gzipSync(JSON.stringify({ source, reference: reference.source, inputs })));
console.log(JSON.stringify(rows.map(row => ({ id: row.id, turns: row.outcome.turns, firstDifference: row.firstDifference,
  missedWarpTurns: row.missedWarpTurns, skippedCureTurns: row.skippedCureTurns })), null, 2));
