// Root/Slow affect the next committed move; applying one during a winning
// move does not stop that move. Knockback has different timing.
const assert = require('node:assert/strict'), fs = require('node:fs');
const AI = require('../../shared/ai'), E = require('../../shared/engine');
const D = require('../../shared/data'), M = require('../../shared/maps');
const { newState, tile } = require('./scenarios');
const { archiveRules } = require('./replay-rules');
const map = M.buildMap({ id: 'immediate-timing', name: 'Immediate timing', start: [0, 0],
  checkpoints: [[10, 0]], requireCheckpoints: true,
  paths: [{ waypoints: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }] });
D.MAPS[map.id] = map;
function scenario(laps) {
  const s = newState({ map, laps }); s.phase = 'action';
  Object.assign(s.players[0], { gold: 1000, shopOwned: true, usedItemThisTurn: true, items: {},
    recharge: Object.fromEntries(D.FORTRESSES.filter(d => d.id !== 'bramble').map(d => [d.id, 50])) });
  Object.assign(s.players[1], { tile: tile(s, 0, 2), items: {},
    cpVisited: Object.fromEntries(map.checkpoints.map(id => [id, true])) });
  return s;
}
const s = scenario(1), stats = { trace: true };
AI.decide(s, { experimentalHard: true, stats });
assert.ok(!stats.trace.placements.some(p => p.threatClass === 'immediate' && p.action.typeId === 'bramble'),
  'Only one of six rolls has a following move to root; do not count control after victory');
const a = { type: 'build', typeId: 'bramble', facing: 'N',
  plotId: s.map.plots.find(p => p.x === 1 && p.y === 1).id };
const built = AI.apply(s, a); assert.notEqual(built, s);
function move(board) {
  let next = E.endTurn(board); assert.equal(next.current, 1);
  next = E.commitMove(E.rollDice(next, 6));
  for (let i = 0; ['move', 'fork'].includes(next.phase); i++) {
    assert.ok(i < 30); assert.notEqual(next.phase, 'fork'); next = E.advanceMove(next, null);
  }
  return next;
}
const plain = move(s), rooted = move(built);
assert.equal(plain.winner, 1); assert.equal(rooted.winner, 1);
assert.ok(E.hasEffect(rooted.players[1], 'root'));
const continuing = scenario(2), continuedStats = { trace: true };
AI.decide(continuing, { experimentalHard: true, stats: continuedStats });
assert.ok(continuedStats.trace.placements.some(p => p.threatClass === 'immediate' && p.action.typeId === 'bramble'),
  'Control remains an immediate opportunity when the race continues beyond this move');
const report = { source: archiveRules(), checks: 3, winningMove: { face: 6,
  plainWinner: plain.winner, rootedWinner: rooted.winner, root: E.hasEffect(rooted.players[1], 'root') },
  finishingPlacements: stats.trace.placements, continuingPlacements: continuedStats.trace.placements,
  scope: 'Legal constructed engine state with an actual crossing. Proves status timing and the negative control; does not claim whole-match strength.' };
fs.writeFileSync('docs/ai/hard/immediate-timing.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks: report.checks, winningMove: report.winningMove }, null, 2));
