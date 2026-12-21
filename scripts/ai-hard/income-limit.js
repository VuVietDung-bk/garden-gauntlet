// Policy boundaries and recovery use official accepted actions. Farm layouts
// are constructed fixtures, not claimed benchmark or human replay positions.
const assert = require('node:assert/strict'), fs = require('node:fs');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const D = require('../../shared/data'), M = require('../../shared/maps');
const { archiveRules } = require('./replay-rules'), { job } = require('./benchmark');
require('../../server/maps-loader').loadMaps(D, M);
const checks = [], rows = [];
const capacity = (s, owner = s.current) => s.fortresses.reduce((n, f) => n +
  (f.owner === owner ? E.fortDef(f.type).income || 0 : 0), s.config.passiveIncome || 0);
function scenario({ total, limit = 400, base = 0, mode = 'race', map = 'medium', only = 'sunbud' }) {
  const size = mode === '2v2' ? 4 : 2;
  const seats = D.PLAYERS.slice(0, size).map((p, i) => ({ ...p, kind: 'ai', aiLevel: i ? 'medium' : 'hard' }));
  const s = E.createGame(map, seats, 3, { seed: 55, gameMode: mode, startGold: 1000,
    passiveIncome: base, aiHardIncomeLimit: limit });
  s.phase = 'action';
  for (const tile of s.map.tiles) s.tileType[tile.id] = 'blank';
  Object.assign(s.players[0], { shopOwned: true, usedItemThisTurn: true, items: {},
    recharge: Object.fromEntries(D.FORTRESSES.filter(d => d.id !== only).map(d => [d.id, 50])) });
  let remaining = total - base, index = 0;
  assert.ok(remaining >= 0 && remaining % 10 === 0);
  while (remaining) {
    const type = remaining >= 20 ? 'twinsun' : 'sunbud', def = E.fortDef(type), plot = s.map.plots[index++];
    s.fortresses.push({ id: 'income-fixture-' + index, owner: 0, plotId: plot.id, x: plot.x, y: plot.y,
      type, facing: 'N', cooldownLeft: 0, disabledTurns: 0, usesLeft: 0, lifeLeft: 0, shieldLeft: 0, paidCost: def.cost });
    remaining -= def.income;
  }
  return s;
}
function decide(s) {
  const before = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before); assert.ok(stats.engineCalls <= 192);
  rows.push({ mode: s.gameMode, map: s.map.id, capacity: capacity(s), action, economy: stats.economy, calls: stats.engineCalls });
  return { action, stats };
}
function check(name, fn) { fn(); checks.push(name); }
for (const map of ['medium', 'large']) for (const mode of ['race', '2v2', 'survival']) {
  check(map + '/' + mode + ': no new producers at 400', () => {
    const s = scenario({ total: 400, map, mode }); const r = decide(s);
    assert.equal(r.stats.economy.phase, 'late');
    assert.ok(!r.stats.trace.placements.some(p => E.fortDef(p.action.typeId).income));
    assert.equal(r.action.type, 'endTurn');
  });
}
for (const limit of [300, 400]) {
  check('Uses the remaining ten income with a real Sun build, then stops at ' + limit, () => {
    let s = scenario({ total: limit - 10, limit });
    const r = decide(s); assert.equal(r.action.typeId, 'sunbud');
    s = AI.apply(s, r.action); assert.equal(capacity(s), limit);
    assert.equal(decide(s).action.type, 'endTurn');
  });
  check('A Twin cannot overshoot ' + limit + ' while a Sun still fits', () => {
    const s = scenario({ total: limit - 10, limit, only: 'twinsun' });
    const r = decide(s);
    assert.ok(!r.stats.trace.placements.some(p => E.fortDef(p.action.typeId).income));
    assert.equal(r.action.type, 'endTurn');
  });
  check('A Twin can fill exactly twenty remaining income at ' + limit, () => {
    let s = scenario({ total: limit - 20, limit, only: 'twinsun' });
    const r = decide(s); assert.equal(r.action.typeId, 'twinsun');
    s = AI.apply(s, r.action); assert.equal(capacity(s), limit);
  });
}
check('Counts the five passive sun and stops at achievable 395 instead of overshooting to 405', () => {
  const s = scenario({ total: 395, base: 5 });
  const r = decide(s); assert.equal(r.stats.economy.capacity, 395);
  assert.equal(r.stats.economy.phase, 'late'); assert.equal(r.action.type, 'endTurn');
});
check('Disabled producers retain capacity instead of causing excess farms on recovery', () => {
  const s = scenario({ total: 400 });
  for (const f of s.fortresses) f.disabledTurns = 3;
  const r = decide(s); assert.equal(r.stats.economy.capacity, 400);
  assert.equal(r.stats.economy.activeIncome, 0); assert.equal(r.stats.economy.nextIncome, 0);
  assert.equal(r.action.type, 'endTurn');
});
check('Permits an actual recovery build after an opposing Rocket destroys a farm', () => {
  let s = scenario({ total: 400 });
  s = { ...s, current: 1 }; s.players[1].items.rocket = 1;
  const damaged = E.useItem(s, 'rocket', { fortressId: s.fortresses[0].id });
  assert.notEqual(damaged, s); assert.equal(capacity(damaged, 0), 380);
  s = E.endTurn(damaged); assert.equal(s.current, 0);
  s = E.commitMove(E.rollDice(s, 1));
  while (s.phase === 'move') s = E.advanceMove(s, null);
  const r = decide(s); assert.equal(r.stats.economy.phase, 'growth'); assert.equal(r.action.typeId, 'sunbud');
  const rebuilt = AI.apply(s, r.action); assert.equal(capacity(rebuilt), 390);
});
check('The 2v2 cap belongs to each wallet, not the combined team income', () => {
  const s = scenario({ total: 200, mode: '2v2' });
  const offset = s.fortresses.length;
  for (let i = 0; i < 20; i++) {
    const plot = s.map.plots[offset + i];
    s.fortresses.push({ id: 'ally-income-' + i, owner: 3, plotId: plot.id, x: plot.x, y: plot.y,
      type: 'twinsun', facing: 'N', cooldownLeft: 0, disabledTurns: 0, usesLeft: 0, shieldLeft: 0 });
  }
  const r = decide(s); assert.equal(r.stats.economy.capacity, 200); assert.equal(r.action.typeId, 'sunbud');
});
check('Zero explicitly disables the cap for the paired control', () => {
  const r = decide(scenario({ total: 800, limit: 0 }));
  assert.equal(r.stats.economy.limit, null); assert.equal(r.action.typeId, 'sunbud');
});
check('Map-area formula is resolved into recorded numeric game configuration', () => {
  const settings = { suite: 'work', mode: 'race', index: 700, size: 2, incomePolicy: 'map' };
  assert.equal(job(D, { ...settings, map: 'medium' }, false).config.aiHardIncomeLimit, 300);
  assert.equal(job(D, { ...settings, map: 'large' }, false).config.aiHardIncomeLimit, 350);
});
const report = { source: archiveRules(), checks, rows,
  scope: 'Constructed valid plant layouts and accepted engine transactions; strict capacity includes passive income and temporarily disabled producers. This is not whole-match strength acceptance.' };
fs.writeFileSync('docs/ai/hard/income-limit-checks.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks: checks.length, names: checks }, null, 2));
