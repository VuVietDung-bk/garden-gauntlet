// Tactical action fixtures for experimental Hard in the three game modes.
const assert = require('node:assert/strict');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const { board, newState, tile, plant, decide } = require('./scenarios');
const { collectActionMetrics } = require('./action-metrics');

const checks = [];
function check(name, run) {
  run();
  checks.push(name);
}
function setup(options) {
  const state = newState(options);
  state.phase = 'action';
  state.players[0].items = {};
  return state;
}

check('Takes an immediately winning Warp in Race over investment', () => {
  const state = setup({ map: board([[2, 0]]) });
  state.players[0].items.swap = 1;
  state.players[0].tile = tile(state, 1, 0);
  const action = decide(state);
  assert.deepEqual(action, { type: 'useItem', itemId: 'swap', target: { playerId: 1 } });
  assert.equal(AI.apply(state, action).winner, 0);
});

check('Buys a Warp and then wins through the engine instead of investing the purchase money', () => {
  let state = E.buyShop(setup({ map: board([[2, 0]]) }));
  state.players[0].tile = tile(state, 1, 0);
  const buy = decide(state);
  assert.deepEqual(buy, { type: 'buyItem', itemId: 'swap' });
  state = AI.apply(state, buy);
  const use = decide(state);
  assert.deepEqual(use, { type: 'useItem', itemId: 'swap', target: { playerId: 1 } });
  assert.equal(AI.apply(state, use).winner, 0);
});

function milestoneRace() {
  const M = require('../../shared/maps');
  require('../../server/maps-loader').loadMaps(D, M);
  const state = setup({ map: D.MAPS.medium, size: 4, laps: 2 });
  const positions = ['t14', 't40', 't70', 't20'];
  for (const [id, player] of state.players.entries()) {
    Object.assign(player, { tile: positions[id], laps: 1, gold: 0,
      cpVisited: id === 2 ? { t12: true, t70: true } : { t12: true },
      lastCheckpoint: id === 2 ? 't70' : 't12', items: {} });
  }
  return state;
}

check('Distinguishes a long checkpoint Warp from a smaller exchange beyond the old scoring window', () => {
  const state = milestoneRace();
  state.players[0].items.swap = 1;
  const action = decide(state);
  assert.deepEqual(action, { type: 'useItem', itemId: 'swap', target: { playerId: 2 } });
  const after = AI.apply(state, action);
  assert.equal(after.players[0].tile, 't70');
  assert.equal(after.players[0].lastCheckpoint, 't70');
  assert.equal(E.rankPlayers(after)[0].id, 0);
});

check('Purchases a Warp for a concrete favorable checkpoint exchange in the same Action', () => {
  let state = milestoneRace();
  state.players[0].gold = state.config.shopUnlockCost + E.itemDef('swap').cost;
  state = E.buyShop(state);
  const buy = decide(state);
  assert.deepEqual(buy, { type: 'buyItem', itemId: 'swap' });
  const purchased = AI.apply(state, buy);
  const metrics = { hard: {} };
  collectActionMetrics(E, state, purchased, { action: buy, seat: 0, turn: state.turn }, metrics);
  const use = decide(purchased);
  assert.deepEqual(use, { type: 'useItem', itemId: 'swap', target: { playerId: 2 } });
  const exchanged = AI.apply(purchased, use);
  assert.equal(exchanged.players[0].tile, 't70');
  collectActionMetrics(E, purchased, exchanged, { action: use, seat: 0, turn: purchased.turn }, metrics);
  assert.equal(metrics.hard['plan.buySwapUse.completed'], 1);
  collectActionMetrics(E, purchased, exchanged, { action: use, seat: 0, turn: purchased.turn + 4 }, metrics);
  assert.equal(metrics.hard['plan.buySwapUse.completed'], 1, 'A prior-turn purchase is not a completed same-turn plan');
});

check('Respects final checkpoint immunity and a spent item slot in checkpoint exchanges', () => {
  const state = milestoneRace();
  state.players[0].items.swap = 1;
  state.players[2].cpVisited = Object.fromEntries(state.map.checkpoints.map(id => [id, true]));
  state.players[2].lastCheckpoint = 't106';
  assert.equal(decide(state).target.playerId, 1);
  state.players[0].usedItemThisTurn = true;
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Does not purchase a missing Warp stock or use Warp on a map without checkpoints', () => {
  let state = milestoneRace();
  state.players[0].gold = 1000;
  state = E.buyShop(state);
  state.players[0].shopStock.swap.n = 0;
  assert.notDeepEqual(decide(state), { type: 'buyItem', itemId: 'swap' });
  state.map = { ...state.map, requireCheckpoints: false };
  state.players[0].items.swap = 1;
  assert.notEqual(decide(state).itemId, 'swap');
});

check('Uses Thyme at its checkpoint while leading to preserve progress and rewind the field', () => {
  const state = milestoneRace();
  state.turn = 205;
  const actor = state.players[0];
  Object.assign(actor, { tile: 't90', lastCheckpoint: 't90', gold: 150, hp: 150,
    cpVisited: { t12: true, t70: true, t90: true }, recharge: {} });
  const positions = ['t33', 't67', 't23'], hp = [255, 200, 145];
  state.players.slice(1).forEach((p, i) => Object.assign(p, {
    tile: positions[i], hp: hp[i], maxHp: i === 2 ? 325 : 300,
    lastCheckpoint: 't12', cpVisited: { t12: true }
  }));
  E.addEffect(state, actor, 'poison', 3, 10);
  assert.equal(E.rankPlayers(state)[0].id, 0);
  const action = decide(state);
  assert.equal(action.type, 'build');
  assert.equal(action.typeId, 'thyme');
  const after = AI.apply(state, action);
  assert.equal(after.players[0].tile, 't90');
  assert.equal(after.players[0].hp, 300);
  assert.deepEqual(after.players[0].effects, actor.effects, 'Thyme keeps afflictions');
  assert.ok(after.players.slice(1).every(p => p.tile === 't12' && p.hp === p.maxHp));
  assert.ok(after.players.every(p => p.laps === 1));
  assert.equal(after.fortresses.length, 0);
});

check('Keeps its progress when Thyme would only rewind us and all opponents are at checkpoints', () => {
  const state = milestoneRace();
  Object.assign(state.players[0], { tile: 't105', lastCheckpoint: 't90', gold: 150,
    cpVisited: { t12: true, t70: true, t90: true } });
  state.players[0].recharge = Object.fromEntries(D.FORTRESSES.filter(d => d.id !== 'thyme').map(d => [d.id, 1]));
  for (const rival of state.players.slice(1)) Object.assign(rival, {
    tile: 't12', lastCheckpoint: 't12', hp: rival.maxHp, cpVisited: { t12: true }
  });
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Ranks a nearly spent Chard below a persistent gun and a fresh Chard above it', () => {
  let state = setup({ laps: 3 });
  state.players[0].gold = 0;
  state.players[0].items = { rocket: 1 };
  state = plant(state, 'chard', 2, 1, 'W');
  state = plant(state, 'repeater', 2, 2, 'N');
  state.fortresses[0].usesLeft = 1;
  assert.equal(decide(state).target.fortressId, state.fortresses[1].id);
  state.fortresses[0].usesLeft = 3;
  assert.equal(decide(state).target.fortressId, state.fortresses[0].id);
});

check('Distinguishes an armed Potato from one still waiting five upkeeps before firing', () => {
  let state = setup();
  state.players[0].gold = 0;
  state.players[0].items = { rocket: 1 };
  state = plant(state, 'potato', 2, 1, 'N');
  state = plant(state, 'repeater', 2, 2, 'N');
  state.fortresses[0].cooldownLeft = 0;
  const armed = { trace: true };
  AI.decide(state, { experimentalHard: true, stats: armed });
  const score = stats => stats.trace.candidates.find(o => o.action.target?.fortressId === state.fortresses[0].id).components.fortressesAndMines;
  state.fortresses[0].cooldownLeft = 5;
  const waiting = { trace: true };
  const selected = AI.decide(state, { experimentalHard: true, stats: waiting });
  assert.equal(selected.target.fortressId, state.fortresses[1].id);
  assert.ok(score(armed) > score(waiting), 'Armed mine is worth more than its unarmed version; the near-tied gun need not lose the first comparison');
});

function openingBudgetRace() {
  let state = setup({ laps: 3 });
  for (const [x, y] of [[-2, -2], [-1, -2], [0, -2]]) state = plant(state, 'sunbud', x, y, 'N', 0);
  state.players[0].gold = 105;
  state.players[0].items = {};
  state.players[0].recharge = { sunbud: 1 };
  return state;
}

check('Waits for the next upkeep to fund a Twin instead of spending the reserve on a Peashooter', () => {
  let state = openingBudgetRace();
  assert.deepEqual(decide(state), { type: 'endTurn' });
  state = E.endTurn(state);
  const finishMove = state => {
    let next = E.commitMove(E.rollDice(state, 1));
    while (next.phase === 'move' || next.phase === 'fork') {
      next = E.advanceMove(next, next.phase === 'fork' ? next.pending.forkOptions[0] : null);
    }
    return next;
  };
  state = E.endTurn(finishMove(state));
  assert.equal(state.current, 0);
  assert.equal(state.players[0].gold, 140);
  state = finishMove(state);
  const build = decide(state);
  assert.equal(build.typeId, 'twinsun');
  const funded = AI.apply(state, build);
  assert.equal(funded.players[0].gold, 15);
  assert.ok(funded.fortresses.some(f => f.type === 'twinsun' && f.owner === 0));
});

check('Does not fund a future farm by ignoring our poison death at the next upkeep', () => {
  const state = openingBudgetRace();
  state.players[0].hp = 10;
  state.players[0].items = { heal: 1 };
  E.addEffect(state, state.players[0], 'poison', 3, 20);
  assert.deepEqual(decide(state), { type: 'useItem', itemId: 'heal', target: null });
});

check('Scores the future farm financially without claiming an enemy poison knockout as its benefit', () => {
  const plain = openingBudgetRace();
  const poisoned = structuredClone(plain);
  poisoned.players[1].hp = 1;
  E.addEffect(poisoned, poisoned.players[1], 'poison', 2, 20);
  const first = { trace: true }, second = { trace: true };
  AI.decide(plain, { experimentalHard: true, stats: first });
  AI.decide(poisoned, { experimentalHard: true, stats: second });
  assert.equal(first.trace.waitInvestments.length, 1);
  assert.equal(second.trace.waitInvestments.length, 1);
  assert.equal(first.trace.waitInvestments[0].score, second.trace.waitInvestments[0].score);
});

function shopBudgetRace(gold) {
  let state = setup({ laps: 3 });
  state.players[0].gold = 2000;
  // The economy rewrite funds access after ~3 upkeeps can replace the unlock,
  // rather than opening at only +65 and starving the growing farm.
  for (let x = -2; x <= 6; x++) state = plant(state, 'twinsun', x, -2, 'N', 0);
  limitBuilding(state, gold, ['sunbud', 'twinsun'], undefined);
  return state;
}

check('Opens a funded Race shop instead of spending its unlock money on another farm', () => {
  const state = shopBudgetRace(500);
  const action = decide(state);
  assert.deepEqual(action, { type: 'buyShop' });
  const opened = AI.apply(state, action);
  assert.equal(opened.players[0].gold, 0);
  assert.equal(opened.players[0].shopOwned, true);
});

check('Keeps an investment that fits the shop deadline and defers one that would delay it', () => {
  const slack = shopBudgetRace(430);
  slack.players[0].recharge.twinsun = 1;
  const build = decide(slack);
  assert.equal(build.typeId, 'sunbud');
  const tight = shopBudgetRace(320);
  assert.deepEqual(decide(tight), { type: 'endTurn' });
});

check('Still protects income and uses a held Berry while funding its Race shop', () => {
  const state = shopBudgetRace(320);
  state.players[0].recharge.wallnut = 0;
  state.players[1].items = { rocket: 1 };
  assert.equal(decide(state).typeId, 'wallnut');
  state.players[0].hp = 50;
  state.players[0].items = { heal: 1 };
  let next = state, healed = false;
  for (let step = 0; step < 10; step++) {
    const action = decide(next);
    if (action.type === 'endTurn') break;
    next = AI.apply(next, action);
    if (action.type === 'useItem' && action.itemId === 'heal') { healed = true; break; }
  }
  assert.ok(healed, 'A free held Berry remains usable in the same Action after protecting income');
});

check('Uses a held Mine against exposed income but defers a missing Mine until the Action budget', () => {
  let state = E.buyShop(setup({ laps: 4 }));
  state = plant(state, 'twinsun', 2, 1, 'N');
  state = plant(state, 'twinsun', 3, 1, 'N');
  state = plant(state, 'sunbud', 2, 2, 'N');
  state.phase = 'roll';
  const actor = state.players[0];
  actor.gold = 310;
  actor.items = {};
  assert.deepEqual(decide(state), { type: 'roll' });
  // Keep a free movement option rather than prepaying a speculative Mine.
  const withGamble = structuredClone(state);
  withGamble.players[0].items.gamble = 1;
  assert.equal(decide(withGamble).itemId, 'gamble');
  let prepared = structuredClone(state);
  prepared.players[0].items.mine = 1;
  assert.deepEqual(decide(prepared), { type: 'roll' });
  prepared.phase = 'action';
  // Spend available cash on the useful plant first; the held Mine can still
  // be armed in the same Action without another shop purchase.
  const investment = decide(prepared);
  assert.equal(investment.type, 'build');
  prepared = AI.apply(prepared, investment);
  let mine;
  for (let step = 0; step < 8; step++) {
    mine = decide(prepared);
    if (mine.type !== 'build') break;
    prepared = AI.apply(prepared, mine);
  }
  assert.equal(mine.itemId, 'mine');
  const armed = AI.apply(prepared, mine);
  const loss = E.previewMineImpact(armed, armed.mines[0]).removed;
  assert.deepEqual(loss.map(fort => fort.type).sort(), ['sunbud', 'twinsun', 'twinsun']);

  const protectedState = plant(prepared, 'tallnut', 3, 2, 'N');
  assert.notEqual(decide(protectedState).itemId, 'mine');
  const short = { ...state, targetLaps: 1 };
  short.players[0] = { ...actor, tile: tile(state, 0, 3) };
  short.phase = 'action';
  assert.notEqual(decide(short).itemId, 'mine');
});

function racingUnderLaunchers(hp, items) {
  let state = plant(setup({ laps: 2 }), 'cactus', 2, 1, 'N');
  state.players[1].gold = 900;
  state = plant(state, 'cactus', 3, 4, 'N');
  state.fortresses[0].cooldownLeft = 1;
  Object.assign(state.players[0], { laps: 1, tile: tile(state, 5, 3), gold: 0, hp, items });
  return state;
}

function fireRivalLaunchers(state) {
  const turn = E.endTurn(state);
  return turn.fortresses.filter(fort => fort.owner === 1 && E.fortDef(fort.type).global)
    .reduce((current, fort) => E.fireSniper(current, fort.id, 0), turn);
}

check('Uses a Berry before yielding the turn when it crosses the combined Launcher damage', () => {
  const state = racingUnderLaunchers(210, { heal: 1 });
  assert.equal(fireRivalLaunchers(state).players[0].tile, state.map.start);
  const action = decide(state);
  assert.deepEqual(action, { type: 'useItem', itemId: 'heal', target: null });
  const after = fireRivalLaunchers(AI.apply(state, action));
  assert.equal(after.players[0].hp, 30);
  assert.equal(after.players[0].tile, state.players[0].tile);

  state.fortresses[0].cooldownLeft = 2;
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Destroys the exposed Launcher when a Berry would leave exactly lethal damage', () => {
  let state = racingUnderLaunchers(180, { heal: 1, rocket: 1 });
  state = plant(state, 'wallnut', 2, 2, 'N');
  const berry = E.useItem(state, 'heal', null);
  assert.equal(fireRivalLaunchers(berry).players[0].tile, state.map.start);
  const action = decide(state);
  assert.deepEqual(action, { type: 'useItem', itemId: 'rocket', target: { fortressId: state.fortresses[1].id } });
  const after = fireRivalLaunchers(AI.apply(state, action));
  assert.equal(after.players[0].hp, 60);
  assert.equal(after.players[0].tile, state.players[0].tile);
});

check('Considers buying the second Aegis when the next FFA stretch has heavy local fire', () => {
  let state = plant(setup({ size: 4, laps: 2 }), 'repeater', 2, 2, 'W', 1);
  state = plant(state, 'repeater', 3, 2, 'W', 2);
  state = plant(state, 'repeater', 1, 4, 'N', 3);
  state = E.buyShop(state);
  const actor = state.players[0];
  Object.assign(actor, { laps: 1, items: { aegis: 1 }, gold: 125, hp: 180 });
  E.addEffect(state, actor, 'buildlock', 1, 1);
  const dangerous = { trace: true };
  const quiet = { trace: true };
  AI.decide(state, { experimentalHard: true, stats: dangerous });
  AI.decide({ ...state, fortresses: [] }, { experimentalHard: true, stats: quiet });
  const secondWard = ({ action }) => action.type === 'buyItem' && action.itemId === 'aegis';
  assert.ok(dangerous.trace.candidates.find(secondWard)?.score > 0);
  assert.ok(!quiet.trace.candidates.some(secondWard));
});

check('Fires the winning shot in Survival', () => {
  const state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N', 0);
  state.players[1].hp = 30;
  const action = decide(state);
  assert.equal(action.type, 'fireSniper');
  assert.equal(action.targetPlayerId, 1);
  assert.equal(AI.apply(state, action).winner, 0);
});

check('Builds and fires a Launcher to eliminate a rival even while saving for a shop', () => {
  let state = setup({ mode: 'survival' });
  for (const { x, y } of state.map.plots.slice(0, 3)) state = plant(state, 'sunbud', x, y, 'N', 0);
  state.players[0].gold = E.fortressCost(state, 0, 'cactus');
  state.players[1].hp = 120;
  const build = decide(state);
  assert.equal(build.type, 'build');
  assert.equal(build.typeId, 'cactus');
  const built = AI.apply(state, build);
  assert.equal(AI.apply(built, decide(built)).winner, 0);
});

check('Keeps enough sun to open the Survival shop instead of buying a cheap attack', () => {
  let state = setup({ mode: 'survival' });
  for (const { x, y } of state.map.plots.slice(0, 3)) state = plant(state, 'twinsun', x, y, 'N', 0);
  state.players[0].gold = state.config.shopUnlockCost - 50;
  state.players[0].recharge = { sunbud: 1, twinsun: 1, wallnut: 1, tallnut: 1 };
  assert.deepEqual(decide(state), { type: 'endTurn' });
  state.players[0].gold = state.config.shopUnlockCost;
  assert.deepEqual(decide(state), { type: 'buyShop' });
});

check('Scores every Blind Box prize using its published weight and previews the actual item', () => {
  const state = setup({ mode: 'survival' });
  state.players[0].gold = 0;
  state.players[0].items.blindbox = 1;
  const chances = E.itemDef('blindbox').odds;
  const hypothetical = { ...state, simulatedKnockouts: {} };
  for (const { id } of chances) {
    const result = E.previewBlindBox(hypothetical, id);
    assert.equal(result.players[0].items[id], 1);
    assert.equal(result.players[0].items.blindbox, 0);
    assert.deepEqual(state.players[0].items, { blindbox: 1 });
  }
  assert.equal(E.previewBlindBox(state, 'swap'), state);
  assert.equal(E.previewBlindBox(hypothetical, 'not-a-prize'), hypothetical);
  assert.deepEqual(E.useItem(state, 'blindbox', { prizeId: 'swap' }), E.useItem(state, 'blindbox', null));
  const stats = { trace: true };
  AI.decide(state, { experimentalHard: true, stats });
  const entry = stats.trace.candidates.find(candidate => candidate.action.itemId === 'blindbox');
  assert.deepEqual(entry.outcomes.map(outcome => ({ id: outcome.id, w: outcome.weight })), chances);
  const weight = chances.reduce((sum, chance) => sum + chance.w, 0);
  const expected = entry.outcomes.reduce((sum, outcome) => sum + outcome.score * outcome.weight, 0) / weight;
  assert.equal(entry.score, expected);
  assert.ok(new Set(entry.outcomes.map(outcome => outcome.score)).size > 1);
});

check('Buys a Berry under imminent threat when it can still be used', () => {
  let state = setup({ mode: 'survival' });
  state = plant(state, 'cactus', 2, 1, 'N');
  state = E.buyShop(state);
  state.players[0].gold = E.itemDef('heal').cost;
  state.players[0].hp = 65;
  assert.deepEqual(decide(state), { type: 'buyItem', itemId: 'heal' });
  const stocked = E.buyItem(state, 'heal');
  assert.deepEqual(decide(stocked), { type: 'useItem', itemId: 'heal', target: null });
  state.players[0].shopStock.heal.n = 0;
  assert.notDeepEqual(decide(state), { type: 'buyItem', itemId: 'heal' });
});

check('Holds a Rocket when a shield would absorb it', () => {
  let state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N');
  state = plant(state, 'tallnut', 3, 1, 'N');
  state.players[0].hp = 75;
  state.players[0].items.rocket = 1;
  state.players[0].gold = 0;
  const shot = E.useItem(state, 'rocket', { fortressId: state.fortresses[0].id });
  assert.equal(shot.fortresses.length, 2);
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

function defendedBattery() {
  let state = plant(setup({ mode: 'survival', laps: 3 }), 'cactus', 2, 1, 'N');
  state = plant(state, 'repeater', 3, 1, 'W');
  state = plant(state, 'tallnut', 2, 2, 'N');
  state.players[0].gold = state.players[1].gold = 0;
  state.players[1].recharge.wallnut = 10;
  return state;
}

function nextOwnAction(state) {
  const opponent = E.endTurn(state);
  return { ...E.endTurn({ ...opponent, phase: 'action' }), phase: 'action' };
}

check('Arms a Mine first and saves the Rocket until the last action before the blast', () => {
  const state = defendedBattery();
  state.fortresses.at(-1).shieldLeft = 1;
  state.players[0].items = { rocket: 1, mine: 1 };
  const arm = decide(state);
  assert.equal(arm.itemId, 'mine');
  const mined = AI.apply(state, arm);
  assert.equal(E.canUseItem(mined, 'rocket'), false);
  const beforeBlast = nextOwnAction(mined);
  assert.equal(beforeBlast.mines[0].fuse, 1);
  const impact = E.previewMineImpact(beforeBlast, beforeBlast.mines[0]);
  assert.deepEqual(impact.removed.map(fort => fort.type), ['tallnut']);
  const hit = decide(beforeBlast);
  assert.equal(hit.itemId, 'rocket');
  const opened = AI.apply(beforeBlast, hit);
  assert.equal(opened.fortresses.length, 2);
  assert.equal(nextOwnAction(opened).fortresses.length, 0);
});

check('Starts a multi-turn Rocket volley with enough shots to destroy the guarded launcher', () => {
  let state = defendedBattery();
  state.players[0].items.rocket = 2;
  assert.deepEqual(decide(state), { type: 'endTurn' });
  state.players[0].items.rocket = 3;
  const renewable = { ...state, players: state.players.map(player => player.id === 1 ?
    { ...player, gold: 80, recharge: { ...player.recharge, wallnut: 0 } } : player) };
  assert.deepEqual(decide(renewable), { type: 'endTurn' });
  for (let round = 1; round <= 3; round++) {
    const action = decide(state);
    assert.equal(action.itemId, 'rocket');
    const fired = AI.apply(state, action);
    assert.equal(E.canUseItem(fired, 'rocket'), false);
    assert.equal(fired.fortresses.some(fort => fort.type === 'cactus'), round < 3);
    state = nextOwnAction(fired);
  }
});

check('Combines two Rockets with a two-tick Mine instead of needing a third Rocket', () => {
  const state = defendedBattery();
  state.players[0].items.rocket = 2;
  state.mines = [{ owner: 0, x: 3, y: 2, fuse: 2, radius: 1, damage: 60 }];
  const first = decide(state);
  assert.equal(first.itemId, 'rocket');
  const lastAction = nextOwnAction(AI.apply(state, first));
  assert.equal(lastAction.mines[0].fuse, 1);
  const second = decide(lastAction);
  assert.equal(second.itemId, 'rocket');
  assert.equal(nextOwnAction(AI.apply(lastAction, second)).fortresses.length, 0);
});

check('Opens the defended cluster for a teammate’s Mine due this round', () => {
  let state = plant(setup({ mode: '2v2' }), 'cactus', 2, 1, 'N');
  state = plant(state, 'repeater', 3, 1, 'W');
  state = plant(state, 'tallnut', 2, 2, 'N');
  state.fortresses.at(-1).shieldLeft = 1;
  state.players[0].gold = 0;
  state.players[0].items.rocket = 1;
  state.mines = [{ owner: 3, x: 3, y: 2, fuse: 1, radius: 1, damage: 60 }];
  assert.deepEqual(decide(state), { type: 'endTurn' });
  for (const id of [1, 2]) state.players[id].recharge = { wallnut: 2, tallnut: 2 };
  const action = decide(state);
  assert.equal(action.itemId, 'rocket');
  let opened = AI.apply(state, action);
  for (let wait = 0; wait < 3; wait++) opened = E.endTurn({ ...opened, phase: 'action' });
  assert.equal(opened.current, 3);
  assert.equal(opened.fortresses.length, 0);
});

function stockedMineTarget() {
  let state = E.buyShop(setup({ mode: 'survival' }));
  state = plant(state, 'cactus', -2, -2, 'S');
  for (const [x, y] of [[-2, 0], [-1, -2], [-1, 0]]) state = plant(state, 'twinsun', x, y, 'N');
  state = plant(state, 'tallnut', -1, -1, 'N');
  state.fortresses.at(-1).shieldLeft = 1;
  state.players[1].gold = 0;
  state.players[1].recharge.wallnut = 10;
  state.players[0].recharge = Object.fromEntries(D.FORTRESSES.map(fort => [fort.id, 10]));
  for (const item of D.SUPPORT_ITEMS) {
    if (!['rocket', 'mine'].includes(item.id)) state.players[0].shopStock[item.id].n = 0;
  }
  return state;
}

check('Buys a Rocket for a Mine about to detonate and fires it in the same Action', () => {
  const state = stockedMineTarget();
  state.players[0].gold = 200;
  state.mines = [{ owner: 0, x: -2, y: -1, fuse: 1, radius: 1, damage: 60 }];
  const stats = {};
  const buy = AI.decide(state, { experimentalHard: true, stats });
  assert.deepEqual(buy, { type: 'buyItem', itemId: 'rocket' });
  assert.equal(stats.ordnancePurchase, 'rocket');
  const stocked = AI.apply(state, buy);
  assert.equal(stocked.turn, state.turn);
  const shot = decide(stocked);
  assert.equal(shot.itemId, 'rocket');
  assert.equal(nextOwnAction(AI.apply(stocked, shot)).fortresses.length, 0);
  state.players[0].shopStock.rocket.n = 0;
  assert.notDeepEqual(decide(state), buy);
});

check('Buys only the missing weapon when a guarded cluster can pay back the plan', () => {
  for (const [held, missing] of [['rocket', 'mine'], ['mine', 'rocket']]) {
    const state = stockedMineTarget();
    state.players[0].gold = E.itemDef(missing).cost + 125;
    state.players[0].items = { [held]: 1 };
    state.players[0].shopStock[held].n = 0;
    const buy = { type: 'buyItem', itemId: missing };
    assert.deepEqual(decide(state), buy);
    const stocked = AI.apply(state, buy);
    assert.equal(decide(stocked).itemId, 'mine');
    state.players[0].gold--;
    assert.notDeepEqual(decide(state), buy);
  }
});

check('Prepares a Mine behind a full Tall-nut with two Rockets across separate turns', () => {
  let state = stockedMineTarget();
  state.fortresses.at(-1).shieldLeft = 2;
  state.players[0].gold = 325;
  state.players[0].items = { rocket: 1, mine: 1 };
  const buy = decide(state);
  assert.deepEqual(buy, { type: 'buyItem', itemId: 'rocket' });
  state = AI.apply(state, buy);
  for (const expected of ['rocket', 'mine', 'rocket']) {
    const action = decide(state);
    assert.equal(action.itemId, expected);
    const next = AI.apply(state, action);
    assert.notEqual(next, state);
    assert.equal(next.players[0].usedItemThisTurn, true);
    state = nextOwnAction(next);
  }
  assert.equal(state.fortresses.length, 0);
});

check('Saves the last Rocket for a planted Mine despite an unshielded target', () => {
  let state = stockedMineTarget();
  state.players[1].gold = E.fortDef('pea').cost;
  state = plant(state, 'pea', 0, 1, 'E');
  state.players[1].gold = 0;
  state.players[1].recharge = { wallnut: 10, tallnut: 10 };
  state.players[0].gold = 0;
  state.players[0].items.rocket = 1;
  assert.equal(decide(state).target.fortressId, state.fortresses.at(-1).id);
  state.mines = [{ owner: 0, x: -2, y: -1, fuse: 2, radius: 1, damage: 60 }];
  assert.deepEqual(decide(state), { type: 'endTurn' });
  const beforeBlast = nextOwnAction(state);
  const action = decide(beforeBlast);
  assert.equal(action.itemId, 'rocket');
  const afterBlast = nextOwnAction(AI.apply(beforeBlast, action));
  assert.deepEqual(afterBlast.fortresses.map(fort => fort.type), ['pea']);
});

check('Uses a Wall-nut for one Rocket and a Tall-nut against a Mine threatening two plants', () => {
  for (const [item, type] of [['rocket', 'wallnut'], ['mine', 'tallnut']]) {
    let state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N', 0);
    state = plant(state, 'repeater', 3, 1, 'W', 0);
    state.players[0].gold = 125;
    state.players[0].recharge = Object.fromEntries(['sunbud', 'twinsun', 'pea', 'snow', 'witch'].map(id => [id, 1]));
    state.players[1].items = { [item]: 1 };
    const action = decide(state);
    assert.equal(action.typeId, type);
    const covered = AI.apply(state, action);
    const [launcher, gun, wall] = covered.fortresses;
    assert.equal(E.rocketImpact(covered, launcher).id, wall.id);
    if (item === 'mine') assert.ok(E.shieldCovers(wall, gun));
  }
});

check('Does not count an overlapping Torchwood buff as new damage', () => {
  let state = plant(setup({ laps: 3 }), 'repeater', 2, 1, 'W', 0);
  state = plant(state, 'torch', 3, 1, 'N', 0);
  state.players[0].gold = 175;
  state.players[0].recharge = {};
  const stats = { trace: true };
  AI.decide(state, { experimentalHard: true, stats });
  for (const candidate of stats.trace.candidates.filter(offer => offer.action.typeId === 'torch')) {
    assert.equal(candidate.components.fortressesAndMines, 0);
  }
  assert.notEqual(decide(state).typeId, 'torch');
});

check('Holds a Mine when an enemy Tall-nut protects the target and an allied plant would be lost', () => {
  let state = plant(setup({ mode: '2v2' }), 'pea', 2, 1, 'W', 1);
  state = plant(state, 'tallnut', 3, 1, 'N', 1);
  state = plant(state, 'pea', 2, 2, 'N', 3);
  state.players[3].tile = tile(state, 1, 1);
  state.players[0].items.mine = 1;
  state.players[0].gold = 0;
  const mine = { type: 'useItem', itemId: 'mine', target: { x: 2, y: 1 } };
  let mined = AI.apply(state, mine);
  const alliedHp = mined.players[3].hp;
  while (!mined.boomCount) {
    mined = E.endTurn({ ...mined, phase: 'action' });
    assert.ok(mined.turn < state.turn + 16, 'mine did not detonate');
  }
  assert.deepEqual(mined.fortresses.map(fort => fort.owner), [1, 1]);
  assert.equal(mined.players[3].hp, alliedHp);
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Arms a Mine on a legal cell near enemy plants', () => {
  let state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N');
  state = plant(state, 'twinsun', 3, 1, 'N');
  state.players[0].items.mine = 1;
  state.players[0].gold = 0;
  const action = decide(state);
  assert.equal(action.itemId, 'mine');
  const { x, y } = action.target;
  const atTarget = cell => cell.x === x && cell.y === y;
  assert.ok(state.map.tiles.some(atTarget) || state.map.plots.some(atTarget) && !state.fortresses.some(atTarget));
  let mined = AI.apply(state, action);
  while (!mined.boomCount) {
    mined = E.endTurn({ ...mined, phase: 'action' });
    assert.ok(mined.turn < state.turn + 16, 'mine did not detonate');
  }
  assert.equal(mined.fortresses.length, 0);
});

check('Ignores a defeated Survival player when firing a Launcher', () => {
  const state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N', 0);
  state.players.push({ ...state.players[1], id: 2, alive: false, hp: 0 });
  state.players[1].hp = 50;
  state.players[0].gold = 0;
  const action = decide(state);
  assert.equal(action.type, 'fireSniper');
  assert.equal(action.targetPlayerId, 1);
});

check('Reconsiders a build after the intended plot becomes occupied', () => {
  const state = setup({ mode: 'survival' });
  const first = decide(state);
  assert.equal(first.type, 'build');
  const plot = state.map.plots.find(entry => entry.id === first.plotId);
  const occupied = plant(state, 'pea', plot.x, plot.y, 'N');
  const second = decide(occupied);
  assert.ok(second.type !== 'build' || second.plotId !== first.plotId);
});

check('Respects teammates and the spent item slot', () => {
  let state = plant(setup({ mode: '2v2' }), 'cactus', 2, 1, 'N', 0);
  state = plant(state, 'pea', 3, 1, 'S', 3);
  state.players[3].hp = 1;
  state.players[1].hp = 45;
  state.players[0].usedItemThisTurn = true;
  state.players[0].gold = 0;
  state.players[0].items.rocket = 1;
  const action = decide(state);
  assert.equal(action.type, 'fireSniper');
  assert.notEqual(action.targetPlayerId, 3);
});

check('Projects the next racer finishing and uses a Launcher to put them back at Start', () => {
  const state = plant(setup(), 'cactus', 2, 1, 'N', 0);
  state.players[0].gold = 0;
  state.players[1].tile = tile(state, 0, 3);
  state.players[1].hp = 100;
  const stats = {};
  const action = AI.decide(state, { experimentalHard: true, stats });
  assert.equal(action.type, 'fireSniper');
  const stopped = AI.apply(state, action);
  assert.equal(stopped.players[1].tile, state.map.start);
  // Verify the tactical result rather than requiring a particular forecast path.
  const nextMove = position => E.advanceMove(E.commitMove(E.rollDice(E.endTurn(position), 1)), null);
  assert.equal(nextMove(state).winner, 1, 'passing allows the next player to finish');
  assert.equal(nextMove(stopped).winner, null, 'the chosen shot stops that finish');
});

check('Saves sun when only an economy plant with no time to repay fits', () => {
  const state = setup();
  state.players[0].gold = 50;
  state.players[1].tile = tile(state, 0, 3);
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

function limitBuilding(state, gold, types, plots) {
  const actor = state.players[state.current];
  actor.gold = gold;
  // Isolate this feature from upcoming production too; tests of next-upkeep
  // funding explicitly set the relevant producer back to one round below.
  actor.recharge = Object.fromEntries(D.FORTRESSES.filter(def => !types.includes(def.id)).map(def => [def.id, 50]));
  if (!plots) return;
  const occupied = new Set(state.fortresses.map(fort => fort.plotId));
  state.map = {
    ...state.map,
    plots: state.map.plots.filter(plot => occupied.has(plot.id) || plots.some(([x, y]) => x === plot.x && y === plot.y))
  };
}

function expectBuildAt(state, type, x, y) {
  const plot = state.map.plots.find(p => p.x === x && p.y === y);
  const action = decide(state);
  assert.equal(action.type, 'build');
  assert.equal(action.typeId, type);
  assert.equal(action.plotId, plot.id);
  return AI.apply(state, action);
}

function reservedFarm(shovelOwned = false, gold = 200, mode = 'survival') {
  const state = plant(setup({ mode, laps: 3 }), 'puff', 2, 1, 'N', 0);
  const puff = state.fortresses.at(-1);
  // A crowded map still has a useful slot we reserved earlier.
  limitBuilding(state, gold, ['twinsun'], []);
  state.players[0].shovelOwned = shovelOwned;
  return { state, puff };
}

check('Buys a shovel, frees a reserved Puff plot and builds a Twin through three accepted decisions', () => {
  let { state, puff } = reservedFarm();
  const trace = { trace: true };
  const purchase = AI.decide(state, { experimentalHard: true, stats: trace });
  assert.deepEqual(purchase, { type: 'buyShovel' });
  assert.deepEqual(trace.trace.replacementPlans[0].sequence.map(a => a.type), ['buyShovel', 'shovel', 'build']);
  state = AI.apply(state, purchase);
  const shovel = decide(state);
  assert.deepEqual(shovel, { type: 'shovel', fortressId: puff.id });
  state = AI.apply(state, shovel);
  const build = decide(state);
  assert.equal(build.typeId, 'twinsun');
  assert.equal(build.plotId, puff.plotId);
  const planted = AI.apply(state, build);
  assert.equal(planted.fortresses.at(-1).type, 'twinsun');
  assert.notEqual(planted.fortresses.at(-1).id, puff.id);
  assert.equal(planted.players[0].gold, 50);
});

check('Keeps the Puff if tools plus replacement exceed funds or the replacement is recharging', () => {
  const { state } = reservedFarm(false, 149);
  assert.deepEqual(decide(state), { type: 'endTurn' });
  state.players[0].gold = 200;
  state.players[0].recharge.twinsun = 1;
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Rechecks the intended build before digging when the plan changes after tool purchase', () => {
  const { state, puff } = reservedFarm();
  const equipped = AI.apply(state, decide(state));
  equipped.players[0].recharge.twinsun = 1;
  assert.deepEqual(decide(equipped), { type: 'endTurn' });
  assert.equal(equipped.fortresses[0].id, puff.id);
});

check('Uses a free economic site instead of buying tools to clear an equivalent Puff', () => {
  const { state } = reservedFarm(false, 200);
  const plot = board().plots.find(p => p.x === -2 && p.y === -2);
  state.map = { ...state.map, plots: [...state.map.plots, plot] };
  const action = decide(state);
  assert.equal(action.type, 'build');
  assert.equal(action.typeId, 'twinsun');
  assert.equal(action.plotId, plot.id);
});

check('Leaves the reserved Puff alone when a Race investment cannot repay before the finish', () => {
  const { state } = reservedFarm(true, 200, 'race');
  state.players[1].laps = 2;
  state.players[1].tile = tile(state, 0, 3);
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Turns a reserved Puff into Tall-nut protection for important neighboring plants', () => {
  let state = plant(setup({ mode: 'survival', laps: 3 }), 'puff', 3, 2, 'N', 0);
  const puff = state.fortresses.at(-1);
  state = plant(state, 'repeater', 2, 2, 'W', 0);
  state = plant(state, 'twinsun', 3, 1, 'N', 0);
  limitBuilding(state, 200, ['tallnut'], []);
  state.players[0].shovelOwned = true;
  state.players[1].items = { rocket: 3, mine: 1 };
  const shovel = decide(state);
  assert.deepEqual(shovel, { type: 'shovel', fortressId: puff.id });
  const opened = AI.apply(state, shovel);
  const build = decide(opened);
  assert.equal(build.typeId, 'tallnut');
  assert.equal(build.plotId, puff.plotId);
  const guarded = AI.apply(opened, build);
  assert.ok(guarded.fortresses.filter(f => f.type !== 'tallnut').every(f => E.rocketImpact(guarded, f).type === 'tallnut'));
});

function enemyCorner() {
  let state = plant(setup({ mode: 'survival', laps: 3 }), 'cactus', 2, 1, 'N');
  state = plant(state, 'repeater', 3, 1, 'W');
  return plant(state, 'pea', 2, 2, 'S');
}

check('Claims the two-axis shot near a fork with a Sunflower and avoids an armed Mine there', () => {
  const state = setup({ mode: 'survival', laps: 3 });
  state.players[0].tile = tile(state, 1, 2);
  limitBuilding(state, 50, ['sunbud'], [[2, 1], [-2, -2]]);
  expectBuildAt(state, 'sunbud', 2, 1);
  state.mines = [{ owner: 1, x: 2, y: 1, fuse: 1, radius: 1, damage: 60 }];
  expectBuildAt(state, 'sunbud', -2, -2);
});

check('Uses a five-sun Puff to deny an enemy support plot and leaves a quiet plot open', () => {
  const state = enemyCorner();
  limitBuilding(state, 5, ['puff'], [[3, 2], [-2, -2]]);
  const built = expectBuildAt(state, 'puff', 3, 2);
  const puff = built.fortresses.at(-1);
  const enemyAction = { ...built, current: 1 };
  assert.equal(E.buildFortress(enemyAction, puff.plotId, 'wallnut', 'N'), enemyAction);
  assert.equal(puff.lifeLeft, E.fortDef('puff').lifespan);
  limitBuilding(state, 5, ['puff'], [[-2, -2]]);
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Can grow a Sunflower in the enemy gap but saves Twin and attack plants for safer ground', () => {
  const state = enemyCorner();
  limitBuilding(state, 50, ['sunbud', 'puff'], [[3, 2], [-2, -2]]);
  expectBuildAt(state, 'sunbud', -2, -2);
  limitBuilding(state, 50, ['sunbud', 'puff'], [[3, 2]]);
  expectBuildAt(state, 'sunbud', 3, 2);
  limitBuilding(state, 190, ['twinsun', 'pea', 'puff'], [[3, 2]]);
  expectBuildAt(state, 'puff', 3, 2);
});

check('Counts an enemy formation across teammates and excludes our teammate from it', () => {
  let state = plant(setup({ mode: '2v2', laps: 3 }), 'repeater', -2, -1, 'E', 1);
  state = plant(state, 'pea', 0, -1, 'S', 2);
  state = plant(state, 'snow', 0, -2, 'S', 1);
  state.players[0].tile = tile(state, 4, 3);
  state.players[3].tile = tile(state, 4, 3);
  limitBuilding(state, 5, ['puff'], [[-1, -1]]);
  expectBuildAt(state, 'puff', -1, -1);
  state.fortresses[1].owner = 3;
  assert.deepEqual(decide(state), { type: 'endTurn' });
});

check('Reserves a fringe plot for a Wall-nut that covers two farms and expands behind it', () => {
  let state = plant(setup({ mode: 'survival', laps: 3 }), 'sunbud', -2, -1, 'N', 0);
  state = plant(state, 'sunbud', -2, 1, 'N', 0);
  limitBuilding(state, 50, ['wallnut']);
  const beforeGuard = state;
  state = expectBuildAt(state, 'wallnut', -2, 0);
  const wall = state.fortresses.at(-1);
  assert.ok(beforeGuard.fortresses.every(farm => E.rocketImpact(state, farm) === wall));
  limitBuilding(state, 125, ['twinsun'], [[-1, 0], [6, -1]]);
  const expanded = expectBuildAt(state, 'twinsun', -1, 0);
  assert.equal(E.rocketImpact(expanded, expanded.fortresses.at(-1)).id, wall.id);
});

check('Values the longer payoff of an early Sunflower in Race and 2v2', () => {
  function score(mode, laps) {
    const state = setup({ mode, laps });
    state.players[0].gold = E.fortDef('sunbud').cost;
    const stats = { trace: true };
    AI.decide(state, { experimentalHard: true, stats });
    const sunflower = stats.trace.candidates.find(offer => offer.action.typeId === 'sunbud');
    assert.ok(sunflower, 'Expected an affordable Sunflower candidate');
    return sunflower.components.fortressesAndMines;
  }

  assert.ok(score('2v2', 5) > score('2v2', 3));
  assert.ok(score('race', 5) > score('race', 3));
  assert.equal(score('survival', 5), score('survival', 3));
});

check('Accounts for an available Antidote when choosing control plants in a duel', () => {
  function scores(mode, canCure) {
    const state = setup({ mode, laps: 3 });
    state.players[0].recharge.sunbud = state.players[0].recharge.twinsun = 50;
    state.players[0].gold = 275;
    state.players[1].tile = tile(state, 1, 2);
    state.players[1].items.antidote = Number(canCure);
    const stats = { trace: true };
    AI.decide(state, { experimentalHard: true, stats });
    const control = {};
    for (const { action, components } of stats.trace.candidates) {
      if (['bramble', 'snow', 'cattail'].includes(action.typeId)) {
        control[action.typeId] = Math.max(control[action.typeId] ?? 0, components.fortressesAndMines);
      }
    }
    assert.equal(Object.keys(control).length, 3);
    return control;
  }

  const original = scores('race', false);
  const canCure = scores('race', true);
  assert.ok(canCure.bramble < original.bramble);
  assert.ok(canCure.snow < original.snow);
  assert.ok(canCure.cattail > original.cattail);
  const teamPlain = scores('2v2', false), teamCured = scores('2v2', true);
  assert.ok(teamCured.bramble < teamPlain.bramble);
  assert.ok(teamCured.snow < teamPlain.snow);
  assert.deepEqual(scores('survival', false), scores('survival', true));
});

check('Explains candidate scores without changing the decision', () => {
  const state = plant(setup({ mode: 'survival' }), 'cactus', 2, 1, 'N', 0);
  const stats = { trace: true };
  const action = AI.decide(state, { experimentalHard: true, stats });
  assert.deepEqual(action, decide(state));
  assert.deepEqual(stats.trace.selected, action);
  assert.ok(stats.trace.candidates.length > 0);
  assert.ok(stats.trace.followUps.length > 0);
  for (const { components, score } of [...stats.trace.candidates, ...stats.trace.followUps]) {
    const total = Object.values(components).reduce((sum, value) => sum + value, 0);
    assert.ok(Math.abs(total - score) < 1e-8);
  }
  if (process.argv.includes('--explain')) console.log(JSON.stringify(stats.trace, null, 2));
});

console.log('Hard action fixtures passed: ' + checks.join(', '));
