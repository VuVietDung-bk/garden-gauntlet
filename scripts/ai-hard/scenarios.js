const assert = require('node:assert/strict');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const M = require('../../shared/maps');
const AI = require('../../shared/ai');

function board(checkpoints = [], requireCheckpoints = true) {
  const map = M.buildMap({
    id: 'hard-test', name: 'Hard Route Test', start: [0, 2], checkpoints, requireCheckpoints,
    paths: [
      { waypoints: [[0, 2], [1, 2]] },
      { waypoints: [[1, 2], [1, 0], [4, 0], [4, 2]] },
      { waypoints: [[1, 2], [1, 3], [4, 3], [4, 2]] },
      { waypoints: [[4, 2], [5, 2], [5, 5], [0, 5], [0, 2]] }
    ]
  });
  D.MAPS[map.id] = map;
  return map;
}

function stressBoard() {
  const paths = [{ waypoints: [[-16, 0], [20, 0], [20, 5], [-16, 5], [-16, 0]] }];
  const checkpoints = [];
  for (let x = -15; x <= 17; x += 4) {
    const y = x % 8 === 1 || x % 8 === -7 ? -2 : 2;
    paths.push({ waypoints: [[x, 0], [x, y], [x + 2, y], [x + 2, 0]] });
    checkpoints.push([x + 1, y]);
  }
  const { ok, built, error } = M.validateMap({ id: 'hard-forks', name: 'Nine Forks', start: [-16, 0], checkpoints, paths });
  assert.ok(ok, error);
  D.MAPS[built.id] = built;
  return built;
}

function newState({ mode = 'race', map = board(), seed = 55, hp = 300, laps = 1, size = mode === '2v2' ? 4 : 2 } = {}) {
  const seats = D.PLAYERS.slice(0, size)
    .map((seat, index) => ({ ...seat, name: 'Same name', kind: 'ai', aiLevel: index === 0 ? 'hard' : 'medium' }));
  const state = E.createGame(map.id, seats, laps, {
    seed, gameMode: mode, startGold: 1000, startRerolls: 1, maxHp: hp, deathHpBonus: 0
  });
  for (const tile of state.map.tiles) state.tileType[tile.id] = 'blank';
  return state;
}

function tile(state, x, y) {
  return state.map.tiles.find(t => t.x === x && t.y === y).id;
}

function plant(state, type, x, y, facing, owner = 1) {
  const plot = state.map.plots.find(p => p.x === x && p.y === y);
  assert.ok(plot, 'fixture plant must stand on a plot');
  const stage = { ...state, current: owner, phase: 'action' };
  stage.players = stage.players.map((player, i) => i === owner ? { ...player, recharge: {} } : player);
  const planted = E.buildFortress(stage, plot.id, type, facing);
  assert.notEqual(planted, stage, 'fixture plant must be legal');
  planted.fortresses.at(-1).cooldownLeft = 0;
  return { ...planted, current: state.current, phase: state.phase };
}

function placeOnFork(state, steps) {
  state.players[0].tile = tile(state, 1, 2);
  const moved = E.commitMove(E.rollDice(state, steps));
  const fork = E.advanceMove(moved, null);
  assert.equal(fork.phase, 'fork');
  return fork;
}

function decide(state) {
  const before = JSON.stringify(state);
  const stats = {};
  const action = AI.decide(state, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(state), before, 'Hard changed the official state');
  assert.ok(stats.engineCalls <= 192 && stats.engineCalls >= 0);
  const altered = { ...state, config: { ...state.config, seed: 11 }, rng: (state.rng + 13934) >>> 0 };
  const alternative = AI.decide(altered, { experimentalHard: true });
  assert.deepEqual(alternative, action, 'Hard decision used hidden game RNG');
  assert.notEqual(AI.apply(state, action), state, 'movement decision must be accepted by the engine');
  return action;
}

module.exports = { board, stressBoard, newState, tile, plant, placeOnFork, decide };
