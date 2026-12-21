// A future checkpoint battery, outside the actor's immediate movement forecast.
const assert = require('node:assert/strict'), fs = require('node:fs');
const D = require('../../shared/data'), E = require('../../shared/engine'), M = require('../../shared/maps');
const AI = require('../../shared/ai');
const { archiveRules } = require('./replay-rules');
require('../../server/maps-loader').loadMaps(D, M);
const rows = [];
for (const map of ['medium', 'large']) for (const mode of ['race', '2v2']) {
  const seats = D.PLAYERS.slice(0, mode === '2v2' ? 4 : 2).map((p, i) =>
    ({ ...p, kind: 'ai', aiLevel: i ? 'medium' : 'hard' }));
  let s = E.createGame(map, seats, 2, { seed: 191219, gameMode: mode });
  s.phase = 'action'; for (const t of s.map.tiles) s.tileType[t.id] = 'blank';
  s.players[0].gold = 10000; s = E.buyShop(s);
  const checkpoint = s.map.checkpoints.at(-1), anchor = s.map.tiles.find(t => t.out.includes(checkpoint));
  let sites;
  for (const wall of s.map.plots) {
    const selected = [], occupied = new Set([wall.id]);
    for (const type of ['repeater', 'goopea', 'cattail']) {
      for (const plot of s.map.plots) {
        if (occupied.has(plot.id) || Math.max(Math.abs(wall.x - plot.x), Math.abs(wall.y - plot.y)) > 1) continue;
        const facing = D.FACING_ORDER.find(facing => E.previewCoverage(s, plot, type, facing, 1).includes(anchor.id));
        if (facing) { selected.push({ type, plot, facing }); occupied.add(plot.id); break; }
      }
    }
    if (selected.length === 3) { sites = [...selected, { type: 'tallnut', plot: wall, facing: 'N' }]; break; }
  }
  assert.ok(sites, 'Map needs a legal guarded checkpoint battery');
  for (const site of sites) {
    s = { ...s, current: 1 }; s.players[1].gold = 10000; s.players[1].recharge = {};
    s = E.buildFortress(s, site.plot.id, site.type, site.facing);
  }
  s.current = 0;
  for (const p of s.players) { p.gold = 0; p.items = {}; p.recharge = { wallnut: 99, tallnut: 99 }; }
  Object.assign(s.players[0], { items: { rocket: 2, mine: 1 },
    gold: 5000,
    recharge: Object.fromEntries(D.FORTRESSES.map(d => [d.id, 99])) });
  // Both stored Rockets have already left the one-item shelf. With another
  // immediate purchase available a different, longer volley can be reasonable.
  s.players[0].shopStock.rocket = { n: 0, cd: 5 };
  s.players[0].shopStock.mine = { n: 0, cd: 8 };
  const sequence = [];
  for (const expected of ['rocket', 'mine', 'rocket']) {
    const stats = { trace: true }, unchanged = JSON.stringify(s);
    const action = AI.decide(s, { experimentalHard: true, stats });
    assert.equal(JSON.stringify(s), unchanged); assert.ok(stats.engineCalls <= 192);
    sequence.push({ action, calls: stats.engineCalls });
    if (action.itemId !== expected) console.log(JSON.stringify({ action,
      candidates: stats.trace.candidates, mapValues: stats.trace.ordnanceMapValues }, null, 2));
    assert.equal(action.itemId, expected, map + '/' + mode + ' planned volley');
    let next = AI.apply(s, action); assert.notEqual(next, s);
    for (let seat = 0; seat < s.players.length; seat++) next = E.endTurn(next);
    s = { ...next, phase: 'action' };
  }
  const remaining = s.fortresses.filter(f => f.owner === 1).length;
  assert.ok(4 - remaining >= 2, 'Break a useful part of the battery; do not require a perfect full clear');
  rows.push({ map, mode, checkpoint, anchor: anchor.id,
    sites: sites.map(s => ({ type: s.type, plot: s.plot.id, facing: s.facing })), sequence,
    removed: 4 - remaining, remaining });
}
const out = 'docs/ai/hard/ordnance-formation-checks.json';
fs.writeFileSync(out, JSON.stringify({ source: archiveRules(), rows,
  scope: 'Constructed roomy built-in checkpoint batteries; surplus cash, held weapons, opposing Nuts unavailable, other seats pass. Engine verifies Rocket/Mine/Rocket and a useful partial clear over separate turns. Not a whole-game strength claim or proof against replacement shields.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: rows.length, rows }, null, 2));
