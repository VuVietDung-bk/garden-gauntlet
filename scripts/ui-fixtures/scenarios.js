// Seeded, disposable board states for the B02 UI baseline.
const assert = require('node:assert/strict');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const M = require('../../shared/maps');
const { loadMaps, validateMap } = require('../../server/maps-loader');
const custom = require('./custom-negative.json');

const names = ['AlexandriaSunflowerScout', 'Nguyễn Phương Thảo', 'Clover Bot', 'Sage of the Northern Row'];
const phases = ['roll', 'rolled', 'move', 'fork', 'action', 'gameover'];

function newGame(mapId, seed, mode = 'race', bot = false) {
  const players = D.PLAYERS.map((palette, id) => ({
    ...palette, name: names[id], kind: bot && id === 2 ? 'ai' : 'human', aiLevel: D.DEFAULT_AI_LEVEL
  }));
  return E.runUpkeep(E.createGame(mapId, players, 2, {
    seed, gameMode: mode, startGold: 2000, startRerolls: 1,
    startItems: { heal: 1, antidote: 1, aegis: 1, swap: 1, rocket: 1, mine: 1 }
  }));
}

function nearbyPlots(game, tile) {
  const distance = p => Math.abs(p.x - tile.x) + Math.abs(p.y - tile.y);
  return game.map.plots.slice().sort((a, b) => distance(a) - distance(b));
}

function plant(game, plot, type, owner, facing = 'N') {
  const players = game.players.slice();
  const player = players[owner];
  players[owner] = { ...player, gold: 2000, recharge: { ...player.recharge, [type]: 0 } };
  const staging = { ...game, players, current: owner, phase: 'action' };
  const next = E.buildFortress(staging, plot.id, type, facing);
  assert.notEqual(next, staging, `fixture could not place ${type} at ${plot.id}`);
  next.current = game.current;
  next.phase = game.phase;
  return next;
}

function enterAction(game) {
  return E.advanceMove(E.commitMove(E.rollDice(game, 1)), null);
}

function winsNextMove(game) {
  const beforeStart = game.map.tiles.find(tile => tile.out.includes(game.map.start));
  const player = game.players[game.current];
  player.tile = beforeStart.id;
  player.laps = game.targetLaps - 1;
  player.effects = [];
  player.cpVisited = Object.fromEntries(game.map.checkpoints.map(id => [id, true]));
  return enterAction(game);
}

function mediumRun(actor) {
  const seed = 20261215;
  let roll = newGame('medium', seed, 'race', true);
  const forkTile = roll.map.tiles.find(tile => tile.out.length === 2);
  const approach = roll.map.tiles.find(tile => tile.out.includes(forkTile.id));
  const [firstChoice, secondChoice] = forkTile.out;
  const plots = nearbyPlots(roll, forkTile);
  roll = plant(roll, plots[0], 'potato', actor, 'E');
  roll = plant(roll, plots[1], 'snow', actor, 'E');
  roll = plant(roll, plots[2], 'wallnut', 1);
  roll = plant(roll, plots[3], 'cactus', actor);
  roll.current = actor;
  roll.turn = actor === 0 ? 17 : 19;
  const active = roll.players[actor];
  active.tile = approach.id;
  active.gold = 175;
  active.hp = 188;
  for (const [effect, turns, power] of [['slow', 2, 2], ['regen', 3, 8], ['lucky', 2, 1], ['poison', 3, 6]]) {
    E.addEffect(roll, active, effect, turns, power);
  }
  roll.players[1].tile = approach.id; // The two tokens share this tile before the move.
  roll.players[1].gold = 25;
  roll.players[3].tile = approach.id;
  roll.players[3].gold = 75;
  roll.tileType[firstChoice] = 'gift';
  roll.tileType[secondChoice] = 'debuff';
  roll.tileType[approach.id] = 'shop';
  const rolled = E.rollDice(roll, 4);
  const move = E.commitMove(rolled);
  const fork = E.advanceMove(E.advanceMove(move, null), null);
  assert.deepEqual(fork.pending.forkOptions, forkTile.out);
  const action = E.advanceMove(fork, firstChoice);
  const gameover = winsNextMove(structuredClone(action));
  const run = { roll, rolled, move, fork, action, gameover };
  for (const [phase, state] of Object.entries(run)) assert.equal(state.phase, phase);
  return run;
}

function denseLarge() {
  let game = newGame('large', 20261216);
  game = enterAction(game);
  const center = game.map.tiles.find(tile => tile.out.length === 2);
  const nearest = nearbyPlots(game, center);
  const selected = [...nearest.slice(0, 44), ...nearest.slice(44).filter((_, i) => i % 7 === 0).slice(0, 36)];
  const types = ['pea', 'snow', 'wallnut', 'potato', 'bramble'];
  for (const [i, plot] of selected.entries()) {
    game = plant(game, plot, types[i % types.length], i % 4, D.FACING_ORDER[i % 4]);
  }
  for (const [i, player] of game.players.entries()) {
    player.tile = i === 0 ? center.id : game.map.tiles[game.map.tiles.indexOf(center) + i].id;
    player.gold = i === 0 ? 420 : 160 + 40 * i;
  }
  assert.equal(game.fortresses.length, 80);
  return game;
}

function survivalEliminated() {
  let game = enterAction(newGame('tiny', 20261220, 'survival'));
  const center = game.map.tiles.find(tile => tile.id === game.players[0].tile);
  game = plant(game, nearbyPlots(game, center)[0], 'cactus', 0);
  game.players[3].hp = 5;
  game = E.fireSniper(game, game.fortresses[0].id, 3);
  assert.equal(game.players[3].alive, false);
  assert.equal(game.players.filter(player => player.alive).length, 3);
  assert.equal(game.winner, null);
  return game;
}

function scenes() {
  loadMaps(D, M);
  const checkedMap = validateMap(custom, M);
  assert(checkedMap.ok, checkedMap.error);
  const mapId = 'custom:b02-negative';
  D.MAPS[mapId] = { ...checkedMap.built, id: mapId };

  const human = mediumRun(0);
  const bot = mediumRun(2);
  const noClover = structuredClone(human.rolled);
  noClover.players[0].rerolls = 0;
  const team = enterAction(newGame('small', 20261219, '2v2'));
  const customRace = newGame(mapId, 20261218);
  assert(customRace.map.bounds.minX < 0);
  assert(customRace.map.tiles.some(tile => tile.x === -8 && tile.y === -2));
  assert(customRace.map.bounds.minY < 0);
  assert.deepEqual(team.players.map(p => p.team), [0, 1, 1, 0]);

  const action = human.action;
  const active = action.players[action.current];
  assert(action.lastEvent && action.lastEvent.kind === 'gift');
  assert(human.roll.players.filter(p => p.tile === human.roll.players[0].tile).length >= 2);
  assert(human.roll.players[0].name.length >= 24);
  assert(active.effects.length >= 4);
  assert(active.gold >= E.fortressCost(action, active.id, 'pea'));
  assert(active.gold < E.fortressCost(action, active.id, 'cactus'));
  assert(E.rechargeLeft(active, 'snow') > 0);
  assert(E.canUseItem(action, 'swap') && E.canUseItem(action, 'rocket') && E.canUseItem(action, 'mine'));

  const grids = phases.flatMap(phase => [
    { id: 'medium-' + phase, game: human[phase] },
    { id: 'bot-' + phase, game: bot[phase] }
  ]);
  return [
    ...grids,
    { id: 'medium-rolled-no-clover', game: noClover },
    { id: 'large-dense', game: denseLarge() },
    { id: 'mini-race', game: newGame('mini', 20261217) },
    { id: 'tiny-race', game: newGame('tiny', 20261217) },
    { id: 'negative-custom', game: customRace, mapDef: D.MAPS[mapId] },
    { id: 'teams-2v2', game: team },
    { id: 'survival-eliminated', game: survivalEliminated() }
  ].map((scene, i) => ({ ...scene, code: 'FX' + String(i + 1).padStart(3, '0') }));
}

if (require.main === module) {
  console.table(scenes().map(({ id, code, game }) => ({
    id, code, map: game.mapId, seed: game.config.seed, mode: game.gameMode, phase: game.phase,
    seats: game.players.length, plants: game.fortresses.length
  })));
}

module.exports = { scenes };
