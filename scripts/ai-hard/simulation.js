// Verify the planner's faster copy against the normal engine with the same RNG.
const assert = require('node:assert/strict');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const fs = require('node:fs');
const { archiveRules } = require('./replay-rules');
const { board, newState, tile, plant, placeOnFork } = require('./scenarios');

function comparable(state) {
  const { log, logSeq, simulatedKnockouts, ...game } = state;
  return game;
}

function compare(state, action) {
  const sim = { ...state, simulatedKnockouts: {} };
  const before = JSON.stringify(sim);
  const result = AI.apply(sim, action);
  assert.equal(JSON.stringify(sim), before, 'a simulated action changed the input');
  const { simulatedKnockouts: previousDebug, ...official } = state;
  const authoritative = AI.apply(official, action);
  assert.notEqual(authoritative, official);
  assert.deepEqual(comparable(result), comparable(authoritative));
  return result;
}

const movement = plant(newState({ map: board([[1, 0]]), hp: 12 }), 'chomper', 2, 1, 'W');
movement.players[0].items.aegis = 2;
E.addEffect(movement, movement.players[0], 'poison', 2, 8);
const fork = placeOnFork(movement, 2);
const firstStep = compare(fork, { type: 'fork', tileId: tile(fork, 1, 1) });
const { simulatedKnockouts, ...resume } = firstStep;
const checkpoint = E.advanceMove(resume, null);
assert.ok(checkpoint.players[0].cpVisited[tile(fork, 1, 0)]);

let shop = newState({ mode: 'survival' });
shop.phase = 'action';
compare(shop, { type: 'buyShop' });
shop = E.buyShop(shop);
shop.players[0].hp = 220;
compare(shop, { type: 'buyItem', itemId: 'heal' });
compare(shop, { type: 'useItem', itemId: 'heal', target: null });
shop = plant(shop, 'cactus', 2, 1, 'N', 0);
shop.players[1].hp = 30;
const won = compare(shop, { type: 'fireSniper', fortressId: shop.fortresses[0].id, targetPlayerId: 1 });
assert.equal(won.simulatedKnockouts[1], 1);
assert.equal(won.winner, 0);

let siblingSource = plant(newState({ map: board([[4, 0]]) }), 'tallnut', 2, 1, 'N');
siblingSource = plant(siblingSource, 'pea', 3, 1, 'W');
siblingSource.phase = 'action';
siblingSource.players[0].items.rocket = 1;
siblingSource.players[0].items.swap = 1;
siblingSource.players[1].tile = tile(siblingSource, 1, 2);
siblingSource.players[1].hp = 240;
Object.freeze(siblingSource.players[1]);
siblingSource.fortresses.forEach(Object.freeze);
Object.freeze(siblingSource.fortresses);
const buildPlot = siblingSource.map.plots.find(plot => !siblingSource.fortresses.some(fort => fort.plotId === plot.id));
const withPlant = compare(siblingSource, { type: 'build', plotId: buildPlot.id, typeId: 'sunbud', facing: 'N' });
assert.equal(withPlant.fortresses.length, siblingSource.fortresses.length + 1);
const sibling = compare(siblingSource, { type: 'buyShop' });
assert.equal(sibling.fortresses.length, siblingSource.fortresses.length);
assert.deepEqual(sibling.fortresses, siblingSource.fortresses, 'Shop leaves every frozen plant unchanged');
const siblingBuild = compare(sibling, { type: 'build', plotId: buildPlot.id, typeId: 'sunbud', facing: 'N' });
assert.notEqual(siblingBuild.fortresses, sibling.fortresses);
assert.equal(sibling.fortresses.length, siblingSource.fortresses.length, 'Building after a read-only copy cannot occupy its sibling');
const struck = compare(sibling, { type: 'useItem', itemId: 'rocket', target: { fortressId: sibling.fortresses[1].id } });
assert.equal(struck.fortresses[0].shieldLeft, 1);
assert.equal(sibling.fortresses[0].shieldLeft, 2);
assert.equal(withPlant.fortresses[0].shieldLeft, 2);
const swapped = compare(sibling, { type: 'useItem', itemId: 'swap', target: { playerId: 1 } });
assert.equal(swapped.players[0].tile, sibling.players[1].tile);
assert.equal(swapped.players[1].tile, sibling.players[0].tile);
assert.notEqual(swapped.players[1].tile, withPlant.players[1].tile);

let immutable = plant(newState({ map: board([[4, 0]]) }), 'pea', 2, 1, 'W');
immutable.phase = 'action'; immutable = E.buyShop(immutable);
Object.assign(immutable.players[0], { hp: 200, gold: 2000,
  items: { heal: 1, antidote: 1, aegis: 2, mine: 1, gamble: 1, blindbox: 1 } });
E.addEffect(immutable, immutable.players[0], 'poison', 2, 10);
immutable.fortresses.forEach(Object.freeze); Object.freeze(immutable.fortresses);
const readOnlyChecks = [];
for (const [name, phase, action] of [
  ['purchase', 'action', { type: 'buyItem', itemId: 'heal' }],
  ['heal', 'action', { type: 'useItem', itemId: 'heal', target: null }],
  ['cure', 'action', { type: 'useItem', itemId: 'antidote', target: { effect: 'poison' } }],
  ['mine', 'action', { type: 'useItem', itemId: 'mine', target: { x: 0, y: 2 } }],
  ['blindbox', 'action', { type: 'useItem', itemId: 'blindbox', target: null }],
  ['ward', 'roll', { type: 'useItem', itemId: 'aegis', target: null }],
  ['gamble', 'roll', { type: 'useItem', itemId: 'gamble', target: { steps: 4 } }],
  ['roll', 'roll', { type: 'roll' }],
  ['reroll', 'rolled', { type: 'reroll' }],
  ['commit', 'rolled', { type: 'move' }]
]) {
  const input = { ...immutable, phase, dice: 3, chosenRoll: false };
  const next = compare(input, action);
  assert.deepEqual(next.fortresses, immutable.fortresses, name + ' leaves every frozen plant unchanged');
  const plot = next.map.plots.find(p => !next.fortresses.some(f => f.plotId === p.id));
  const later = compare({ ...next, phase: 'action' }, { type: 'build', typeId: 'sunbud', plotId: plot.id, facing: 'N' });
  assert.notEqual(later.fortresses, next.fortresses);
  assert.equal(immutable.fortresses.length, 1, name + ' descendant build did not corrupt the source');
  readOnlyChecks.push(name);
}

let explosion = plant(newState(), 'pea', 2, 1, 'S');
explosion.phase = 'action';
explosion.mines = [{ owner: 1, x: 2, y: 1, radius: 1, fuse: 1, damage: 60 }];
const after = compare(explosion, { type: 'endTurn' });
assert.equal(after.mines.length, 0);
assert.equal(after.fortresses.length, 0);

const guard = plant(newState(), 'chard', 2, 1, 'W');
const guardFork = placeOnFork(guard, 1);
const step = () => E.advanceMove(guardFork, tile(guardFork, 1, 1));
const observed = [];
assert.deepEqual(E.observeCombat(event => observed.push(event), step), step());
assert.deepEqual(observed.map(({ kind, source, amount, fortressId, from, tile }) =>
  ({ kind, source, amount, fortressId, from, tile })), [{
  kind: 'knockback', source: 'chard', amount: 2, fortressId: guard.fortresses[0].id,
  from: tile(guard, 1, 1), tile: guard.map.start
}]);
const shot = () => E.fireSniper(shop, shop.fortresses[0].id, 1);
observed.length = 0;
assert.deepEqual(E.observeCombat(event => observed.push(event), shot), shot());
assert.deepEqual(observed.map(({ kind, source, amount, victim }) => [kind, source, amount, victim]),
  [['damage', 'cactus', 120, 1], ['wipe', undefined, undefined, 1]]);

console.log('Simulation copy matched official movement, shop, healing, knockout and blast state');
fs.writeFileSync('docs/ai/hard/simulation-checks.json', JSON.stringify({ source: archiveRules(),
  readOnlyChecks, scope: 'Compares simulated versus normal-clone engine output, including prior simulated inputs; frozen board records/array, sibling and descendant builds, Rocket shields, Warp, knockouts, mines and combat observation.' }, null, 2) + '\n');
