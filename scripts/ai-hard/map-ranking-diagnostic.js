// Late-lap complement to map-placement.js: the old three-lap fixture kept
// horizon capped at 14, so it could not detect runner-position leakage via ETA.
const fs = require('node:fs'), assert = require('node:assert/strict');
const AI = require('../../shared/ai'), D = require('../../shared/data');
const M = require('../../shared/maps'), E = require('../../shared/engine');
const { archiveRules } = require('./replay-rules');
require('../../server/maps-loader').loadMaps(D, M);
const rows = [];
for (const id of ['medium', 'large']) {
  const map = D.MAPS[id], base = E.createGame(id, D.PLAYERS.slice(0, 2).map((p, i) =>
    ({ ...p, kind: 'ai', aiLevel: i === 0 ? 'hard' : 'medium' })), 1,
  { seed: 55, gameMode: 'race', startGold: 1000 });
  const visited = Object.fromEntries(map.checkpoints.map(id => [id, true]));
  base.phase = 'action';
  Object.assign(base.players[0], { shopOwned: true, usedItemThisTurn: true, items: {},
    tile: map.checkpoints.at(-1), cpVisited: visited });
  for (const type of ['cattail', 'pea', 'snow', 'goopea', 'witch', 'repeater', 'sunbud', 'twinsun', 'puff', 'cactus']) {
    const scenarios = [];
    for (const variation of ['checkpoint', 'near-finish', 'own-temporary-buffs', 'rival-temporary-buffs']) {
      const s = structuredClone(base);
      s.players[0].recharge = Object.fromEntries(D.FORTRESSES.filter(d => d.id !== type).map(d => [d.id, 50]));
      Object.assign(s.players[1], { items: {}, cpVisited: visited,
        tile: variation === 'near-finish' ? map.tiles.find(t => t.out.includes(map.start)).id : map.checkpoints.at(-1) });
      if (variation.includes('temporary-buffs')) {
        const owner = variation.startsWith('own') ? s.players[0] : s.players[1];
        E.addEffect(s, owner, 'rangeboost', 1, 2); E.addEffect(s, owner, 'strong', 1, 100);
      }
      const stats = { trace: true, placementRankings: true }, untouched = JSON.stringify(s);
      AI.decide(s, { experimentalHard: true, stats });
      assert.equal(JSON.stringify(s), untouched); assert.ok(stats.engineCalls <= 192);
      scenarios.push({ variation, rivalTile: s.players[1].tile, horizon: stats.horizon,
        fullRanking: stats.trace.placementRankings?.[type],
        placements: stats.trace.placements.filter(p => p.threatClass === 'permanent')
          .map(p => ({ action: p.action, value: p.mapValue ?? p.value, objective: p.objective })) });
    }
    const before = scenarios[0];
    const actionsEqual = scenarios.every(after => JSON.stringify(before.placements.map(p => p.action)) ===
      JSON.stringify(after.placements.map(p => p.action)));
    const scoresEqual = scenarios.every(after => JSON.stringify(before.placements) === JSON.stringify(after.placements));
    const hasFullRanking = !['sunbud', 'twinsun', 'puff'].includes(type);
    const fullRankingEqual = hasFullRanking ? !!before.fullRanking && scenarios.every(after =>
      JSON.stringify(before.fullRanking) === JSON.stringify(after.fullRanking)) : null;
    rows.push({ map: id, type, actionsEqual, scoresEqual, fullRankingEqual, scenarios });
  }
}
const report = { source: archiveRules(), rows,
  scope: 'Same actual map/tile events/board/resources/cures, all checkpoints banked; relocate the rival or add one-turn Range/Strong to either player. Eligibility, the real spending bid and immediate decisions may change. Combat compares complete bounded rankings; income/decoy compare the chosen map site and mapValue, not all economic alternatives.' };
fs.writeFileSync('docs/ai/hard/late-placement-diagnostic.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(rows.map(({ map, type, actionsEqual, scoresEqual, fullRankingEqual }) =>
  ({ map, type, actionsEqual, scoresEqual, fullRankingEqual })), null, 2));
if (process.argv.includes('--assert-static')) for (const row of rows)
  assert.ok(row.actionsEqual && row.scoresEqual && row.fullRankingEqual !== false,
    row.map + ' ' + row.type + ': runner ETA or a temporary buff leaked into permanent placement ranking');
