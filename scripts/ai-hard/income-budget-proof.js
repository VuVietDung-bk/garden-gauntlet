// Conditional upper bound: can another farm unlock any purchase in the modeled horizon?
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const D = require('../../shared/data');
const file = 'docs/ai/hard/observations-after/work-race-4-702-AB.json.gz';
const data = JSON.parse(gunzipSync(fs.readFileSync(file)));
const sample = data.samples.find(s => s.turn === 632 && s.reason === 'extreme-wealth-with-legal-spending');
const state = sample.state, actor = state.players[state.current];
const own = state.fortresses.filter(f => f.owner === actor.id);
const initialIncome = (state.config.passiveIncome || 0) + own.reduce((sum, f) =>
  sum + (!f.disabledTurns ? D.FORTRESSES.find(d => d.id === f.type).income || 0 : 0), 0);
const removedIncome = 20, replacementCost = 250, horizon = 14;
const recharge = { ...actor.recharge }, owned = Object.fromEntries(D.FORTRESSES.map(d => [d.id,
  own.filter(f => f.type === d.id).length]));
// All remaining shovel upgrades may be paid immediately; no refund credit.
let total = (actor.shovelOwned ? 0 : state.config.shovelCost) +
  Array.from({ length: 5 - (actor.shovelLevel || 0) }, (_, i) =>
    state.config.shovelUpgradeBase * 2 ** ((actor.shovelLevel || 0) + i)).reduce((a, b) => a + b, 0);
const prefixes = [];
for (let turn = 0; turn < horizon; turn++) {
  let plants = 0, items = 0;
  for (const def of D.FORTRESSES) {
    if ((recharge[def.id] || 0) > turn) continue;
    plants += def.cost + (def.costPerOwned || 0) * owned[def.id];
    owned[def.id]++;
    recharge[def.id] = turn + Math.max(1, def.recharge || 1);
  }
  for (const def of D.SUPPORT_ITEMS) {
    // More generous than actual shelves: full initial stock, first refill at
    // the very next upkeep, then every restock interval. Ignore item-use slots.
    const count = turn === 0 ? def.stockMax : (turn - 1) % def.restockEvery === 0 ? 1 : 0;
    items += count * def.cost;
  }
  total += plants + items;
  const budgetWithoutFarm = actor.gold - replacementCost + Math.max(0, turn) * (initialIncome - removedIncome);
  prefixes.push({ ownTurnOffset: turn, plantSpend: plants, itemSpend: items,
    cumulativeSpendUpperBound: total, budgetWithoutFarm, surplus: budgetWithoutFarm - total });
}
assert.ok(prefixes.every(p => Number.isFinite(p.surplus) && p.surplus > 0));
const report = { snapshot: file, match: data.setup.id, turn: state.turn, seat: actor.id, horizon,
  initialGold: actor.gold, initialIncome, removedIncome, replacementCost,
  assumptions: [
    'Static economy: enemies do not destroy, steal, jam or apply future economy events. This is not a full-match guarantee.',
    'Spend bound ignores free space, buildlock, Fog and item-use slots; buys every plant whenever recharge permits and every item at the fastest shelf schedule.',
    'Banana prices grow with every hypothetically owned new Banana; none are destroyed. Other shop prices/config remain unchanged.',
    'Future income from hypothetically purchased farms, refunds, gifts and stock discounts is ignored.',
    'One existing Twin is removed and a 250-sun combat plant is paid immediately, before testing every budget prefix.'
  ], prefixes, conclusion: 'Under these explicit assumptions, losing 20 income does not block even the upper-bound spending schedule at any prefix of the 14-turn model. This does not prove which combat replacement is optimal.' };
fs.writeFileSync('docs/ai/hard/income-budget-proof.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ gold: report.initialGold, income: initialIncome, minimumSurplus: Math.min(...prefixes.map(p => p.surplus)),
  maxSpend: prefixes.at(-1).cumulativeSpendUpperBound, conclusion: report.conclusion }, null, 2));
