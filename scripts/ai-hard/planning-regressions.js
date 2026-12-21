const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai'), E = require('../../shared/engine'), D = require('../../shared/data');
const { geometry } = require('./geometry');
const { archiveRules } = require('./replay-rules');
const checks = [], rows = [];
const replay = id => JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/race-' + id + '-map-review.json.gz')));
const position = (id, turn, phase) => structuredClone(replay(id).captures.find(c => c.reason === 'requested-turn' &&
  c.turn === turn && c.state.phase === phase).state);
function decide(s) {
  const before = JSON.stringify(s), stats = { trace: true };
  const action = AI.decide(s, { experimentalHard: true, stats });
  assert.equal(JSON.stringify(s), before);
  assert.deepEqual(action, AI.decide({ ...s, rng: 42, config: { ...s.config, seed: 9 } }, { experimentalHard: true }));
  assert.ok(stats.engineCalls <= 192);
  rows.push({ turn: s.turn, action, calls: stats.engineCalls });
  return { action, stats };
}
function check(name, fn) { fn(); checks.push(name); }
check('Buys and uses one missing Berry for the real lethal roll instead of resetting 18 steps', () => {
  let s = position('704', 169, 'rolled');
  s = { ...s, rng: 17032026, log: [], simulatedKnockouts: {} };
  assert.deepEqual(decide(s).action, { type: 'buyItem', itemId: 'heal' });
  s = AI.apply(s, decide(s).action);
  assert.deepEqual(decide(s).action, { type: 'useItem', itemId: 'heal', target: null });
  s = AI.apply(s, decide(s).action);
  assert.deepEqual(decide(s).action, { type: 'move' });
  s = AI.apply(s, decide(s).action);
  for (let step = 0; s.phase === 'move' && step < 30; step++) s = E.advanceMove(s, null);
  assert.equal(s.players[0].hp, 60);
  assert.equal(geometry(s.map).toWin(s, s.players[0]), 52);
  assert.equal(s.simulatedKnockouts[0] || 0, 0);
  assert.equal(s.players[0].gold, 382);
});
check('Does not buy a Berry when it cannot prevent the same knockout', () => {
  const s = position('704', 169, 'rolled');
  E.addEffect(s, s.players[1], 'strong', 3, 1000);
  assert.deepEqual(decide(s).action, { type: 'move' });
});
check('Rejects the permanent Pea/Witch fantasy after the only rival passed both firing sites', () => {
  const s = position('705', 112, 'action');
  const r = decide(s);
  assert.deepEqual(r.action, { type: 'endTurn' });
  const pea = r.stats.trace.placements.find(p => p.threatClass === 'permanent' && p.action.typeId === 'pea' &&
    p.action.plotId === 'p130' && p.action.facing === 'S');
  assert.ok(pea, 'Keep the actual abandoned Pea location under observation');
  assert.equal(pea.eligible, false);
});
check('Allows a formation behind the rival when a real Chard can force forward re-entry', () => {
  let s = position('705', 112, 'action');
  s.players[s.current].gold = 1000; s.players[s.current].recharge.chard = 0;
  Object.assign(s.players[s.current], { shovelOwned: true, shovelLevel: 5 });
  const intercept = s.map.tiles.find(t => t.id === 't128');
  const replace = s.fortresses.find(f => f.owner === s.current && f.type === 'cattail' &&
    E.coversTile(f, intercept.x, intercept.y, 1));
  assert.ok(replace);
  const opened = E.shovelFortress(s, replace.id); assert.notEqual(opened, s); s = opened;
  const occupied = new Set(s.fortresses.map(f => f.plotId));
  let action;
  for (const plot of s.map.plots) for (const facing of D.FACING_ORDER) if (!occupied.has(plot.id) &&
      E.coversTile({ ...plot, type: 'chard', facing }, intercept.x, intercept.y, 1))
    action ||= { type: 'build', typeId: 'chard', plotId: plot.id, facing };
  assert.ok(action);
  const built = AI.apply(s, action); assert.notEqual(built, s); s = built;
  const r = decide(s);
  const pea = r.stats.trace.placements.find(p => p.threatClass === 'permanent' && p.action.typeId === 'pea' &&
    p.action.plotId === 'p130' && p.action.facing === 'S');
  assert.ok(pea, 'The same firing site must be reconsidered after real re-entry becomes possible');
  assert.equal(pea.eligible, true);
});
const report = { source: archiveRules(), checks, rows };
fs.writeFileSync('docs/ai/hard/planning-regressions.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks }, null, 2));
