const assert = require('node:assert/strict'), fs = require('node:fs');
const D = require('../../shared/data'), E = require('../../shared/engine'), M = require('../../shared/maps');
const AI = require('../../shared/ai');
const { archiveRules } = require('./replay-rules');
require('../../server/maps-loader').loadMaps(D, M);
const checks = [];
function check(name, run) { run(); checks.push(name); }
function fixture(mode = 'race', map = 'medium') {
  const seats = D.PLAYERS.slice(0, mode === '2v2' ? 4 : 2).map((p, i) =>
    ({ ...p, kind: 'ai', aiLevel: i ? 'medium' : 'hard' }));
  let s = E.createGame(map, seats, 2, { seed: 191219, gameMode: mode });
  s.phase = 'action'; s.players[0].gold = 10000; s = E.buyShop(s);
  for (const type of ['twinsun', 'twinsun', 'tallnut']) {
    const enemy = { ...s, current: 1 }, p = enemy.players[1];
    p.gold = 10000; p.recharge = {};
    const plots = s.map.plots;
    const chosen = plots.find(plot => !s.fortresses.some(f => f.plotId === plot.id) &&
      (!s.fortresses.length || s.fortresses.some(f => Math.max(Math.abs(f.x - plot.x), Math.abs(f.y - plot.y)) <= 1)));
    s = E.buildFortress(enemy, chosen.id, type, 'N'); assert.notEqual(s, enemy);
    s.current = 0;
  }
  s.players[1].gold = 0; s.players[1].recharge = { wallnut: 99, tallnut: 99 };
  Object.assign(s.players[0], { usedItemThisTurn: true, items: {},
    recharge: Object.fromEntries(D.FORTRESSES.map(d => [d.id, 99])) });
  return s;
}
function decide(s) {
  const untouched = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), untouched);
  assert.ok(stats.engineCalls <= 192);
  assert.notEqual(AI.apply(s, action), s);
  const altered = { ...s, rng: 7, config: { ...s.config, seed: 8 } };
  assert.deepEqual(AI.decide(altered, { experimentalHard: true }), action, 'No private RNG in fallback');
  return { action, stats };
}
for (const map of ['medium', 'large']) for (const mode of ['race', '2v2']) {
  check(map + '/' + mode + ': buys bounded tactical inventory when construction is unavailable', () => {
    let s = fixture(mode, map), purchases = [];
    for (let i = 0; i < 10; i++) {
      const r = decide(s);
      if (r.action.type === 'endTurn') break;
      assert.equal(r.action.type, 'buyItem');
      purchases.push(r.action.itemId); s = AI.apply(s, r.action);
    }
    assert.equal(decide(s).action.type, 'endTurn', 'No infinite stock buying');
    assert.ok(purchases.includes('rocket') && purchases.includes('mine'));
    assert.deepEqual(s.players[0].items, { rocket: 1, mine: 1, aegis: 2, gamble: 1 });
    assert.equal(9500 - s.players[0].gold, 950);
    // Rocket shelves hold one. A second shot must wait for five real own
    // upkeeps; do not simulate buying two from an impossible full shelf.
    for (let tick = 0; tick < E.itemDef('rocket').restockEvery * s.players.length; tick++) s = E.endTurn(s);
    s.phase = 'action'; s.players[0].usedItemThisTurn = true;
    const refill = decide(s).action;
    assert.deepEqual(refill, { type: 'buyItem', itemId: 'rocket' });
    purchases.push(refill.itemId); s = AI.apply(s, refill);
    assert.deepEqual(s.players[0].items, { rocket: 2, mine: 1, aegis: 2, gamble: 1 });
    assert.equal(decide(s).action.type, 'endTurn');
    assert.equal(purchases.reduce((n, id) => n + E.itemDef(id).cost, 0), 1150);
    assert.ok(!purchases.includes('heal') && !purchases.includes('antidote') && !purchases.includes('blindbox'));
  });
}
check('Keeps a useful legal farm ahead of optional stock', () => {
  const s = fixture(); s.players[0].recharge.sunbud = 0;
  const r = decide(s); assert.equal(r.action.type, 'build'); assert.equal(r.action.typeId, 'sunbud');
  assert.equal(r.stats.trace.fallbackShop, undefined);
});
check('Does not buy optional stock without surplus', () => {
  const s = fixture(); s.players[0].gold = 500;
  assert.equal(decide(s).action.type, 'endTurn');
});
check('Leaves the plant/next-round reserve intact', () => {
  const s = fixture(); s.players[0].gold = 700;
  const r = decide(s); assert.equal(r.action.itemId, 'rocket');
  assert.equal(AI.apply(s, r.action).players[0].gold, 500);
});
check('An empty enemy board is not an excuse to buy weapons', () => {
  const s = fixture(); s.fortresses = [];
  assert.equal(decide(s).action.type, 'endTurn');
});
check('An immediate finish deadline does not justify unused stock', () => {
  const s = fixture(), p = s.players[1];
  p.laps = 1; p.cpVisited = Object.fromEntries(s.map.checkpoints.map(id => [id, true]));
  p.tile = s.map.tiles.find(t => t.out.includes(s.map.start)).id;
  assert.equal(decide(s).action.type, 'endTurn');
});
check('Does not change Survival into a stock fallback policy', () => {
  const s = fixture('survival');
  assert.equal(decide(s).stats.trace.fallbackShop, undefined);
});
const out = 'docs/ai/hard/shop-fallback-checks.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), checks,
  scope: 'Constructed Medium/Large states; actual accepted actions, bounded inventory, construction priority, reserve, negative controls and private-RNG independence. Not a whole-game strength claim.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: checks.length }));
