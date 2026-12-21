const assert = require('node:assert/strict');
const D = require('../../shared/data'), E = require('../../shared/engine'), AI = require('../../shared/ai');
const P = require('./evaluation-protocol');
const { newState } = require('./scenarios');
require('../../server/maps-loader').loadMaps(D, require('../../shared/maps'));
const replay = require('../../docs/ai/hard/nguyenlong-plans.json');
assert.equal(P.REFERENCE.turns, replay.endTurn);
assert.equal(P.REFERENCE.map, replay.map);
const medium = P.durationWindow(D, 'medium', 4);
assert.equal(medium.center, 253);
assert.equal(medium.min, 126.5);
assert.equal(medium.max, 506);
assert.equal(P.durationWindow(D, 'medium', 2).center, 126.5);
assert.equal(P.classify(126, medium), 'short');
assert.equal(P.classify(253, medium), 'accepted');
assert.equal(P.classify(506, medium), 'accepted');
assert.equal(P.classify(507, medium), 'long');
const large = P.durationWindow(D, 'large', 4);
assert.ok(large.center > medium.center);

const setup = { engineSeed: 21008190, size: 4 };
const a = P.chanceController(E, setup), b = P.chanceController(E, setup);
const initial = newState({ mode: '2v2' });
const original = JSON.stringify(initial);
for (let turn = 1; turn <= 1600; turn++) {
  const state = { ...initial, current: (turn - 1) % 4, turn, phase: 'roll' };
  // Different historical RNG consumption cannot shift this seat's next dice.
  const x = a.apply(state, { type: 'roll' }, AI.apply);
  const y = b.apply({ ...state, rng: (state.rng + turn * 1793) >>> 0 }, { type: 'roll' }, AI.apply);
  assert.equal(x.dice, y.dice);
  assert.equal(x.dice, a.summary().dice.at(-1).face);
  // An extra reroll is local to this own turn and its namespace.
  b.apply({ ...y, players: y.players.map(p => ({ ...p, rerolls: 1 })) }, { type: 'reroll' }, AI.apply);
}
assert.equal(JSON.stringify(initial), original);
assert.deepEqual(a.summary().dice, b.summary().dice);
assert.equal(a.summary().counts.reroll, undefined);
assert.equal(b.summary().counts.reroll, 1600);
const fork = newState();
fork.players[0].tile = fork.map.tiles.find(t => t.x === 1 && t.y === 2).id;
fork.phase = 'move'; fork.pending = { stepsLeft: 3, forkOptions: null };
const presented = P.chanceController(E, { ...setup, size: 2 });
const direct = P.chanceController(E, { ...setup, size: 2 });
const waiting = presented.advanceMove(fork, null);
assert.equal(waiting.phase, 'fork');
const choice = waiting.pending.forkOptions[0];
const withPrompt = presented.advanceMove(waiting, choice), withoutPrompt = direct.advanceMove(fork, choice);
assert.deepEqual(withPrompt, withoutPrompt, 'Showing the fork must not shift chance for the actual step');
assert.deepEqual(presented.advanceMove(withPrompt, null), direct.advanceMove(withoutPrompt, null));
console.log(JSON.stringify({ checks: 'Reference, boundaries, seat/map scaling, 1600 paired dice, reroll isolation and state purity',
  medium, large }, null, 2));
