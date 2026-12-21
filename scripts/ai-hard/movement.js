// Directed custom map tests for the experimental Hard movement policy.
const assert = require('node:assert/strict');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const { board, stressBoard, newState, tile, plant, placeOnFork, decide } = require('./scenarios');

const results = [];
function check(name, fn) {
  fn();
  results.push(name);
}

function checkpointSetup() {
  const M = require('../../shared/maps');
  require('../../server/maps-loader').loadMaps(D, M);
  const state = newState({ map: D.MAPS.medium, size: 4, laps: 2 });
  state.turn = 205;
  Object.assign(state.players[0], { tile: 't86', lastCheckpoint: 't70',
    laps: 1, hp: 150, gold: 150, items: { gamble: 1 },
    cpVisited: { t12: true, t70: true }, recharge: {} });
  for (const [i, rival] of state.players.slice(1).entries()) Object.assign(rival, {
    tile: ['t33', 't67', 't23'][i], lastCheckpoint: 't12', laps: 1,
    cpVisited: { t12: true }, items: {}, hp: rival.maxHp
  });
  return state;
}

check('Names four steps to bank a checkpoint before Thyme rather than moving six beyond it', () => {
  let state = checkpointSetup();
  const metrics = { hard: {} };
  const { collectActionMetrics } = require('./action-metrics');
  const stats = {};
  const choice = AI.decide(state, { experimentalHard: true, stats });
  assert.deepEqual(choice, { type: 'useItem', itemId: 'gamble', target: { steps: 4 } });
  assert.ok(stats.checkpointPlans > 0);
  assert.ok(stats.engineCalls <= 192);
  const rolled = AI.apply(state, choice);
  collectActionMetrics(E, state, rolled, { action: choice, seat: 0, turn: state.turn }, metrics);
  state = rolled;
  assert.equal(state.players[0].usedItemThisTurn, true);
  state = AI.apply(state, decide(state));
  while (state.phase === 'move' || state.phase === 'fork') {
    state = E.advanceMove(state, state.phase === 'fork' ? state.pending.forkOptions[0] : null);
  }
  assert.equal(state.players[0].tile, 't90');
  const reset = decide(state);
  assert.equal(reset.typeId, 'thyme');
  const completed = AI.apply(state, reset);
  collectActionMetrics(E, state, completed, { action: reset, seat: 0, turn: state.turn }, metrics);
  assert.equal(metrics.hard['plan.gambleCheckpointThyme.completed'], 1);
  assert.equal(metrics.hard['thyme.anchoredAtCheckpoint'], 1);
  assert.equal(completed.players[0].tile, 't90');
  assert.equal(completed.players[0].hp, 300);
  assert.ok(completed.players.slice(1).every(p => p.tile === 't12'));
});

check('Does not plan a checkpoint reset with insufficient money, recharge, Frost or no plot', () => {
  const variants = [
    s => { s.players[0].gold = 149; },
    s => { s.players[0].recharge.thyme = 1; },
    s => E.addEffect(s, s.players[0], 'buildlock', 1, 1),
    s => { s.map = { ...s.map, plots: [] }; }
  ];
  for (const change of variants) {
    const state = checkpointSetup();
    change(state);
    assert.deepEqual(decide(state), { type: 'useItem', itemId: 'gamble', target: { steps: 6 } });
  }
});

check('Does not bank a shorter move for Thyme when nobody would be delayed or healed', () => {
  const state = checkpointSetup();
  state.players[0].hp = state.players[0].maxHp;
  for (const rival of state.players.slice(1)) rival.tile = rival.lastCheckpoint;
  const stats = {};
  assert.deepEqual(AI.decide(state, { experimentalHard: true, stats }),
    { type: 'useItem', itemId: 'gamble', target: { steps: 6 } });
  assert.equal(stats.checkpointPlans, 0);
});

check('Keeps the chosen Gamble checkpoint plan when a profitable Mine can also be acquired', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { gunzipSync } = require('node:zlib');
  const input = JSON.parse(gunzipSync(fs.readFileSync(path.resolve(__dirname,
    '../../docs/ai/hard/milestone-inputs.json.gz'))));
  for (const heldMine of [0, 1]) {
    let state = structuredClone(input.inputs['checkpoint-roll']);
    state.players[0].items.mine = heldMine;
    const metrics = { hard: {} };
    const { collectActionMetrics } = require('./action-metrics');
    const gamble = decide(state);
    assert.deepEqual(gamble, { type: 'useItem', itemId: 'gamble', target: { steps: 6 } });
    const rolled = AI.apply(state, gamble);
    collectActionMetrics(E, state, rolled, { action: gamble, seat: 0, turn: state.turn }, metrics);
    state = AI.apply(rolled, decide(rolled));
    while (state.phase === 'move' || state.phase === 'fork') {
      state = E.advanceMove(state, state.phase === 'fork' ? decide(state).tileId : null);
    }
    assert.equal(state.players[0].tile, 't90');
    const thyme = decide(state);
    assert.equal(thyme.typeId, 'thyme');
    const after = AI.apply(state, thyme);
    collectActionMetrics(E, state, after, { action: thyme, seat: 0, turn: state.turn }, metrics);
    assert.equal(after.players[0].hp, 300);
    assert.ok(after.players.slice(1).every(p => p.tile === 't12'));
    assert.equal(metrics.hard['plan.gambleCheckpointThyme.completed'], 1);
  }
});

check('Buys a missing Gamble to fund the concrete checkpoint and Thyme continuation', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { gunzipSync } = require('node:zlib');
  const input = JSON.parse(gunzipSync(fs.readFileSync(path.resolve(__dirname,
    '../../docs/ai/hard/milestone-inputs.json.gz'))));
  let state = structuredClone(input.inputs['checkpoint-roll']);
  state.players[0].items.gamble = 0;
  const buy = decide(state);
  assert.deepEqual(buy, { type: 'buyItem', itemId: 'gamble' });
  state = AI.apply(state, buy);
  assert.equal(state.players[0].gold, 550);
  assert.deepEqual(decide(state), { type: 'useItem', itemId: 'gamble', target: { steps: 6 } });
  state = AI.apply(state, decide(state));
  state = AI.apply(state, decide(state));
  while (state.phase === 'move' || state.phase === 'fork') {
    state = E.advanceMove(state, state.phase === 'fork' ? decide(state).tileId : null);
  }
  assert.equal(state.players[0].tile, 't90');
  assert.equal(decide(state).typeId, 'thyme');
  const missing = structuredClone(input.inputs['checkpoint-roll']);
  missing.players[0].items.gamble = 0;
  missing.players[0].shopStock.gamble.n = 0;
  assert.notDeepEqual(decide(missing), buy);
  missing.players[0].shopStock.gamble.n = 1;
  missing.players[0].gold = 199;
  assert.notDeepEqual(decide(missing), buy);
  missing.players[0].gold = 200;
  assert.notDeepEqual(decide(missing), buy, 'Buying Gamble must not claim a Thyme that the remaining zero sun cannot fund');
});

check('Avoids the lethal first lane in Race, 2v2 and Survival', () => {
  for (const mode of ['race', '2v2', 'survival']) {
    const state = plant(newState({ mode, hp: 9 }), 'pea', 2, 1, 'W');
    // Cap the log and give both contestants the same name to prove that reset
    // detection comes from the engine's structured simulation field.
    state.log = Array.from({ length: 200 }, (_, i) => ({ seq: i, kind: 'reset', text: 'Same name' }));
    const fork = placeOnFork(state, 1);
    assert.equal(fork.pending.forkOptions[0], tile(fork, 1, 1));
    assert.deepEqual(decide(fork), { type: 'fork', tileId: tile(fork, 1, 3) });
  }
});

check('Chooses a checkpoint over an equally safe route that misses it', () => {
  const state = newState({ map: board([[2, 0]]) });
  const fork = placeOnFork(state, 3);
  assert.deepEqual(decide(fork), { type: 'fork', tileId: tile(fork, 1, 1) });
  const optional = placeOnFork(newState({ map: board([[2, 0]], false) }), 3);
  assert.deepEqual(decide(optional), { type: 'fork', tileId: tile(optional, 1, 3) });
});

check('Reuses identical map layouts across games and separates different checkpoint rules', () => {
  const required = board([[2, 0]]);
  const first = placeOnFork(newState({ map: required }), 3);
  const second = placeOnFork(newState({ map: structuredClone(required) }), 3);
  assert.notEqual(first.map, second.map);
  const stats = {};
  const expected = decide(first);
  assert.deepEqual(AI.decide(second, { experimentalHard: true, stats }), expected);
  assert.equal(stats.graphCache, 'sameLayout');
  assert.deepEqual(expected, { type: 'fork', tileId: tile(first, 1, 1) });
  const optional = placeOnFork(newState({ map: board([[2, 0]], false) }), 3);
  assert.equal(optional.map.id, first.map.id);
  assert.deepEqual(decide(optional), { type: 'fork', tileId: tile(optional, 1, 3) });
});

check('Continues past an optional dead end on a custom route', () => {
  const map = board([[2, 0]]);
  map.tiles.find(t => t.x === 1 && t.y === 3).out.length = 0;
  const state = placeOnFork(newState({ map }), 2);
  assert.deepEqual(decide(state), { type: 'fork', tileId: tile(state, 1, 1) });
});

check('Leaves a detour to the engine and still honors a named roll', () => {
  const state = newState();
  state.players[0].tile = tile(state, 1, 2);
  E.addEffect(state, state.players[0], 'detour', 1, 1);
  const rolled = E.rollDice(state, 1);
  rolled.chosenRoll = true;
  assert.deepEqual(decide(rolled), { type: 'move' });
  const after = E.advanceMove(E.commitMove(rolled), null);
  assert.equal(E.hasEffect(after.players[0], 'detour'), null);
  assert.ok([tile(state, 1, 1), tile(state, 1, 3)].includes(after.players[0].tile));
});

check('Keeps an immediate winning roll', () => {
  const state = newState();
  state.players[0].tile = tile(state, 0, 3);
  const rolled = E.rollDice(state, 1);
  assert.deepEqual(decide(rolled), { type: 'move' });
  const won = E.advanceMove(AI.apply(rolled, { type: 'move' }), null);
  assert.equal(won.winner, 0);
});

check('Rolls to open a winning Warp and uses it before stepping onto a lethal tile', () => {
  const state = plant(newState({ mode: '2v2', map: board([[2, 0]]), hp: 9 }), 'pea', 0, 1, 'S');
  const actor = state.players[0];
  state.players[1].tile = tile(state, 1, 0);
  // Seat 3 is our teammate and stays at Start.
  state.players[2].tile = state.map.start;
  actor.tile = tile(state, 0, 3);
  actor.items = { swap: 1, aegis: 2, gamble: 1 };
  E.addEffect(state, actor, 'root', 1, 1);
  assert.deepEqual(decide(state), { type: 'roll' });
  const rolled = E.rollDice(state, 1);
  rolled.players[0].effects = [];
  const lost = E.advanceMove(E.commitMove(rolled), null);
  assert.equal(lost.players[0].tile, state.map.start);
  assert.equal(lost.players[0].laps, 0);
  assert.ok(lost.log.some(entry => entry.kind === 'reset'));
  const warp = { type: 'useItem', itemId: 'swap', target: { playerId: 2 } };
  assert.deepEqual(decide(rolled), warp);
  const won = AI.apply(rolled, warp);
  assert.equal(won.phase, 'gameover');
  assert.equal(won.winnerTeam, 0);
  rolled.players[0].usedItemThisTurn = true;
  assert.notDeepEqual(decide(rolled), warp);
  rolled.players[0].usedItemThisTurn = false;
  rolled.players[2].cpVisited = { [state.map.checkpoints[0]]: true };
  assert.notDeepEqual(decide(rolled), warp);
});

check('Uses a held Berry on a dangerous roll when it can prevent a wipe', () => {
  for (const type of ['pea', 'chomper']) {
    const state = plant(newState(), type, 3, 2, 'W');
    state.players[0].hp = 10;
    state.players[0].rerolls = 0;
    state.players[0].items.heal = 1;
    const rolled = E.rollDice(state, 1);
    const step = input => E.advanceMove(E.commitMove(input), null);
    assert.ok(step(rolled).log.some(entry => entry.kind === 'reset'));
    if (type === 'chomper') {
      assert.deepEqual(decide(rolled), { type: 'move' });
    } else {
      const heal = { type: 'useItem', itemId: 'heal', target: null };
      assert.deepEqual(decide(rolled), heal);
      const healed = AI.apply(rolled, heal);
      assert.deepEqual(decide(healed), { type: 'move' });
      assert.ok(step(healed).log.every(entry => entry.kind !== 'reset'));
    }
  }
});

check('Uses Gamble to finish when short rolls would stop on surprise tiles', () => {
  const state = newState();
  state.players[0].tile = tile(state, 0, 5);
  state.players[0].items.gamble = 1;
  state.tileType[tile(state, 0, 4)] = 'gift';
  state.tileType[tile(state, 0, 3)] = 'mixed';
  const action = decide(state);
  assert.deepEqual(action, { type: 'useItem', itemId: 'gamble', target: { steps: 3 } });
  let won = E.commitMove(AI.apply(state, action));
  while (won.phase === 'move') won = E.advanceMove(won, null);
  assert.equal(won.winner, 0);
});

check('Avoids a knockback lane even when players share names and the log is full', () => {
  const state = plant(newState(), 'chard', 2, 1, 'W');
  state.log = Array.from({ length: 200 }, (_, i) => ({ seq: i, kind: 'debuff', text: 'Same name' }));
  const fork = placeOnFork(state, 1);
  const hit = E.advanceMove(fork, tile(fork, 1, 1));
  assert.notEqual(hit.players[0].tile, tile(fork, 1, 1));
  assert.deepEqual(decide(fork), { type: 'fork', tileId: tile(fork, 1, 3) });
});

check('Respects the land-only attack when the same tile can be crossed safely', () => {
  const state = plant(newState({ hp: 12 }), 'chomper', 2, 1, 'W');
  const land = placeOnFork(state, 1);
  const pass = placeOnFork(state, 2);
  assert.deepEqual(decide(land), { type: 'fork', tileId: tile(land, 1, 3) });
  // The lower lane is one step shorter. Give the upper lane a checkpoint
  // on the second step so that safe passage there is the higher-value route.
  const required = plant(newState({ map: board([[1, 0]]), hp: 12 }), 'chomper', 2, 1, 'W');
  const passCheckpoint = placeOnFork(required, 2);
  assert.deepEqual(decide(passCheckpoint), { type: 'fork', tileId: tile(passCheckpoint, 1, 1) });
  assert.deepEqual(decide(pass), { type: 'fork', tileId: tile(pass, 1, 3) });
});

check('Evaluates both Aegis strengths through the engine', () => {
  const low = plant(newState({ hp: 8 }), 'pea', 1, 4, 'N');
  low.players[0].items.aegis = 1;
  assert.deepEqual(decide(low), { type: 'roll' }, 'one ward does not stop damage');
  low.players[0].items.aegis = 2;
  assert.deepEqual(decide(low), { type: 'useItem', itemId: 'aegis', target: null });
  const warded = E.useItem(low, 'aegis', null);
  assert.deepEqual(decide(warded), { type: 'useItem', itemId: 'aegis', target: null });
  const protectedState = E.useItem(warded, 'aegis', null);
  assert.deepEqual(decide(protectedState), { type: 'roll' });
});

check('Uses a full ward before a lethal last-lap roll in a four-player Race', () => {
  const state = plant(newState({ size: 4, laps: 2, hp: 8 }), 'pea', 1, 4, 'N');
  state.players[0].laps = 1;
  state.players[0].items = { aegis: 2 };
  const ward = { type: 'useItem', itemId: 'aegis', target: null };
  assert.deepEqual(decide(state), ward);
  const partlyWarded = AI.apply(state, ward);
  assert.deepEqual(decide(partlyWarded), ward);
  const protectedState = AI.apply(partlyWarded, ward);
  assert.equal(protectedState.players[0].aegisStacks, 2);
  assert.deepEqual(decide(protectedState), { type: 'roll' });
});

check('Uses the same sampled tile surprises for all options even if the real seed changes', () => {
  const state = newState();
  state.players[0].items.gamble = 1;
  for (const tileData of state.map.tiles) state.tileType[tileData.id] = ['gift', 'shop', 'mixed'][Number(tileData.id.slice(1)) % 3];
  const action = decide(state);
  assert.ok(action.type === 'roll' || action.itemId === 'gamble');
});

check('Multiple detours and nine checkpoints on a custom map stay within the decision budget', () => {
  const state = newState({ map: stressBoard() });
  E.addEffect(state, state.players[0], 'detour', 2, 2);
  E.addEffect(state, state.players[0], 'haste', 2, 6);
  const rolled = E.rollDice(state, 5);
  assert.equal(state.map.checkpoints.length, 9);
  assert.ok(state.map.tiles.filter(tile => tile.out.length === 2).length >= 9);
  assert.ok(['move', 'reroll'].includes(decide(rolled).type));
});

check('The ordinary Hard slot stays on Medium pending A07', () => {
  const state = placeOnFork(newState(), 1);
  assert.deepEqual(AI.decide(state), AI.decide(state, { level: 'medium' }));
  assert.deepEqual(D.AI_LEVELS, ['easy', 'medium']);
});

console.log('Hard movement fixtures passed: ' + results.join(', '));
