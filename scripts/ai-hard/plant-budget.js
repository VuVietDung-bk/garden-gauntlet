const assert = require('node:assert/strict');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const { newState, plant, tile, decide } = require('./scenarios');
const { collectActionMetrics } = require('./action-metrics');

function fixture(mode, hp = 240, gold = 300) {
  let state = newState({ mode, laps: 3 });
  state.phase = 'action';
  state = E.buyShop(state);
  Object.assign(state.players[0], { hp, gold, items: {},
    recharge: Object.fromEntries(D.FORTRESSES.filter(def => !['sunbud', 'twinsun'].includes(def.id)).map(def => [def.id, 50])) });
  return state;
}
const checks = [];
function check(name, run) { run(); checks.push(name); }

for (const mode of ['race', '2v2']) {
  check(mode + ': pays for a farm instead of buying routine medicine on a quiet early board', () => {
    const state = fixture(mode);
    const stats = { trace: true };
    const action = AI.decide(state, { experimentalHard: true, stats });
    assert.equal(action.type, 'build');
    assert.ok(['sunbud', 'twinsun'].includes(action.typeId));
    assert.ok(stats.trace.candidates.every(row => row.action.type !== 'buyItem' ||
      !['heal', 'antidote'].includes(row.action.itemId)));
  });
  check(mode + ': keeps Antidote through a short early Slow and mild Poison', () => {
    const state = fixture(mode);
    state.players[0].items.antidote = 1;
    E.addEffect(state, state.players[0], 'slow', 1, 2);
    E.addEffect(state, state.players[0], 'poison', 3, 10);
    const action = decide(state);
    assert.notEqual(action.itemId, 'antidote');
    state.phase = 'roll';
    assert.notEqual(decide(state).itemId, 'antidote');
  });
  check(mode + ': uses the held cure for Root and a finishing Slow', () => {
    const root = fixture(mode);
    root.phase = 'roll'; root.players[0].items.antidote = 1;
    E.addEffect(root, root.players[0], 'root', 1);
    assert.deepEqual(decide(root), { type: 'useItem', itemId: 'antidote', target: { effect: 'root' } });
    const slow = fixture(mode);
    slow.phase = 'roll'; slow.players[0].laps = 2; slow.players[0].tile = tile(slow, 0, 4);
    slow.players[0].items.antidote = 1;
    E.addEffect(slow, slow.players[0], 'slow', 1, 2);
    const action = decide(slow);
    if (action.type === 'buyItem' && action.itemId === 'gamble') {
      // A named roll can guarantee the finish, while clearing Slow first still
      // leaves faces 1/2 short. Verify the win rather than prescribing the cure.
      let prepared = AI.apply(slow, action);
      prepared = AI.apply(prepared, decide(prepared));
      assert.equal(prepared.chosenRoll, true);
      prepared = AI.apply(prepared, decide(prepared));
      for (let step = 0; prepared.phase === 'move' && step < 10; step++) prepared = E.advanceMove(prepared, null);
      assert.equal(prepared.winner, slow.current);
    } else assert.deepEqual(action, { type: 'useItem', itemId: 'antidote', target: { effect: 'slow' } });
  });
  check(mode + ': purchases the missing cure for a blocked finishing move', () => {
    let state = fixture(mode);
    state.phase = 'roll'; state.players[0].laps = 2; state.players[0].tile = tile(state, 0, 4);
    E.addEffect(state, state.players[0], 'root', 1);
    assert.deepEqual(decide(state), { type: 'buyItem', itemId: 'antidote' });
    state = AI.apply(state, decide(state));
    assert.deepEqual(decide(state), { type: 'useItem', itemId: 'antidote', target: { effect: 'root' } });
  });
  check(mode + ': cures a lethal poison instead of investing through the next upkeep', () => {
    const state = fixture(mode, 20, 125);
    state.players[0].items.antidote = 1;
    E.addEffect(state, state.players[0], 'poison', 3, 30);
    const action = decide(state);
    assert.equal(action.itemId, 'antidote');
    assert.equal(E.hasEffect(AI.apply(state, action).players[0], 'poison'), null);
  });
  check(mode + ': still buys a Berry that crosses actual Launcher damage', () => {
    let state = fixture(mode, 80, 75);
    state.players[0].laps = 2; state.players[0].tile = tile(state, 0, 4);
    state = plant(state, 'cactus', -2, -2, 'N', 1);
    assert.deepEqual(decide(state), { type: 'buyItem', itemId: 'heal' });
    state = AI.apply(state, decide(state));
    assert.deepEqual(decide(state), { type: 'useItem', itemId: 'heal', target: null });
  });
}

check('Spending instrumentation observes paid costs without changing gameplay', () => {
  const state = fixture('race');
  const counts = { hard: {}, medium: {} }, action = decide(state);
  const after = AI.apply(state, action), beforeJSON = JSON.stringify(state), afterJSON = JSON.stringify(after);
  collectActionMetrics(E, state, after, { action, seat: 0, turn: state.turn }, counts);
  assert.equal(counts.hard['sun.plants.' + action.typeId], state.players[0].gold - after.players[0].gold);
  assert.equal(counts.hard['turns.played'], 1);
  assert.equal(JSON.stringify(state), beforeJSON); assert.equal(JSON.stringify(after), afterJSON);
});

console.log(JSON.stringify({ checks: checks.length, results: checks }, null, 2));
