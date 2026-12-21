const assert = require('node:assert/strict');
const { randomStream, hashState } = require('./runtime');

const MODES = ['race', '2v2', 'survival'];
const LEVELS = ['easy', 'hard'];
const CASE_SEED = 202612151;
const AI_SEED = 6;

function game({ D, E }, mode) {
  const seats = D.PLAYERS.map(p => ({ ...p, kind: 'ai', aiLevel: 'hard' }));
  return E.runUpkeep(E.createGame('tiny', seats, 3, { seed: CASE_SEED, gameMode: mode }));
}

function place(E, game, owner, type, plot, facing) {
  const { current, phase } = game;
  const staged = { ...game, current: owner, phase: 'action' };
  const player = game.players[owner];
  staged.players = game.players.slice();
  staged.players[owner] = { ...player, gold: 1000, recharge: { ...player.recharge, [type]: 0 } };
  const next = E.buildFortress(staged, plot.id, type, facing);
  assert.notEqual(next, staged);
  return { ...next, current, phase };
}

function cases(runtime, mode) {
  const { D, E } = runtime;
  const roll = game(runtime, mode);
  roll.players[0].hp = 90;
  roll.players[0].items.aegis = 1;

  const initial = game(runtime, mode);
  const start = initial.map.tiles.find(tile => tile.id === initial.map.start);
  const nextId = start.out[0];
  let aimed;
  for (const plot of initial.map.plots) {
    const facing = D.FACING_ORDER.find(direction => E.previewCoverage(initial, plot, 'pea', direction, 1).includes(nextId));
    if (facing) {
      aimed = { plot, facing };
      break;
    }
  }
  assert(aimed, 'Tiny should let an enemy cover the first step');
  const danger = place(E, initial, 1, 'pea', aimed.plot, aimed.facing);
  danger.players[0].hp = 10;
  danger.tileType[nextId] = 'blank';
  const rolled = E.rollDice(danger, 1);

  const atFork = game(runtime, mode);
  const junction = atFork.map.tiles.find(tile => tile.out.length === 2);
  atFork.players[0].tile = junction.id;
  const byId = new Map(atFork.map.tiles.map(tile => [tile.id, tile]));
  for (const [i, exit] of junction.out.entries()) {
    let tile = byId.get(exit);
    for (let step = 0; step < 8; step++) {
      atFork.tileType[tile.id] = i === 0 ? 'gift' : 'debuff';
      tile = byId.get(tile.out[0]);
    }
  }
  const fork = E.advanceMove(E.commitMove(E.rollDice(atFork, 2)), null);
  assert.equal(fork.phase, 'fork');

  let sniper = game(runtime, mode);
  sniper = place(E, sniper, 0, 'cactus', sniper.map.plots[0], 'N');
  sniper.phase = 'action';
  sniper.players[1].laps = 2;
  sniper.players[1].hp = 220;
  sniper.players[2].hp = 20;
  sniper.players[3].laps = 1;
  sniper.players[3].hp = mode === '2v2' ? 5 : 180;

  const spend = game(runtime, mode);
  spend.phase = 'action';
  spend.players[0].gold = 180;
  spend.players[0].items = {};

  const expected = {
    aegis: { easy: { type: 'roll' }, hard: { type: 'useItem', itemId: 'aegis', target: null } },
    'lethal-roll': { easy: { type: 'move' }, hard: { type: 'reroll' } },
    'branch-choice': { easy: { type: 'fork', tileId: junction.out[1] }, hard: { type: 'fork', tileId: junction.out[0] } }
  };

  return [
    { name: 'aegis', state: roll },
    { name: 'lethal-roll', state: rolled },
    { name: 'branch-choice', state: fork },
    { name: 'sniper-target', state: sniper },
    { name: 'build', state: spend }
  ].flatMap(({ name, state: base }) => LEVELS.map(level => {
    const state = structuredClone(base);
    state.players[state.current].aiLevel = level;
    const target = mode === 'survival' ? 2 : 1;
    return { id: `${mode}/${level}/${name}`, mode, level, state,
      expected: expected[name]?.[level] ?? (name === 'sniper-target' && level === 'hard' ?
        { type: 'fireSniper', fortressId: state.fortresses[0].id, targetPlayerId: target } : null) };
  }));
}

function execute(runtime, state, sample) {
  const before = hashState(state);
  const action = structuredClone(runtime.ai.decide(state, sample));
  assert.equal(hashState(state), before, 'AI.decide changed its input');
  const next = runtime.ai.apply(state, action);
  assert.notEqual(next, state, 'fixture decision was rejected');
  assert.equal(hashState(state), before, 'AI.apply changed its input');
  return { action, afterHash: runtime.baselineHash(next), after: { phase: next.phase, current: next.current,
    turn: next.turn, rng: next.rng, hp: next.players.map(p => p.hp), alive: next.players.map(p => p.alive) } };
}

function captureFixtures(runtime) {
  const manifest = [];
  const inputs = {};
  for (const mode of MODES) {
    for (const { id, level, state, expected } of cases(runtime, mode)) {
      const rng = randomStream(AI_SEED);
      const samples = [];
      const result = execute(runtime, state, () => {
        const draw = rng();
        samples.push(draw);
        return draw;
      });
      if (expected) assert.deepEqual(result.action, expected, id);
      if (id === 'survival/hard/sniper-target') assert.equal(result.after.alive[2], false, id);
      inputs[id] = state;
      manifest.push({ id, mode, level, phase: state.phase, engineSeed: CASE_SEED, aiSeed: AI_SEED,
        inputHash: hashState(state), samples, ...result });
    }
  }
  verifyFixtures(runtime, manifest, inputs);
  return { manifest, inputs };
}

function verifyFixtures(runtime, manifest, inputs) {
  for (const { id, inputHash, samples, aiSeed, action, afterHash, after } of manifest) {
    const state = inputs[id];
    assert.equal(hashState(state), inputHash, id + ' input');
    const rng = randomStream(aiSeed);
    let i = 0;
    const result = execute(runtime, runtime.fromBaseline(state), () => {
      assert(i < samples.length, id + ' consumed an extra draw');
      const value = samples[i++];
      assert.equal(value, rng(), id + ' sample');
      return value;
    });
    assert.equal(i, samples.length, id + ' consumed fewer draws');
    assert.deepEqual(result, { action, afterHash, after }, id);
  }
}

module.exports = { captureFixtures, verifyFixtures, MODES };
