// Compare funding milestones and purchases on deterministic benchmark pairings.
const assert = require('node:assert/strict');
const AI = require('../../shared/ai');
const M = require('../../shared/maps');
const { hashState, withRuntime } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const maps = ['tiny', 'small', 'medium', 'large', 'hard-negative'];

function audit(index, size = 2) {
  return withRuntime(true, runtime => {
    const { E, D } = runtime;
    D.MAPS['hard-negative'] = M.buildMap({ ...require('../ui-fixtures/custom-negative.json'), id: 'hard-negative' });
    const pair = { suite: 'work', mode: 'race', index, size, map: maps[index % maps.length] };
    return [false, true].map(swap => {
      const setup = job(D, pair, swap);
      const turns = [], milestones = setup.seats.map(() => ({}));
      const spending = [], rounds = setup.seats.map(() => 0);
      let lastTurn, trace;
      const economy = (state, id) => {
        const p = state.players[id];
        const farms = state.fortresses.filter(f => f.owner === id && !f.disabledTurns);
        const income = farms.reduce((sum, f) => sum + (E.fortDef(f.type).income || 0), state.config.passiveIncome || 0);
        return { gold: p.gold, income, sunflowers: farms.filter(f => f.type === 'sunbud').length,
          twins: farms.filter(f => f.type === 'twinsun').length, shop: p.shopOwned,
          hp: p.hp, tile: p.tile, lap: p.laps,
          upkeepsToShop: p.shopOwned ? 0 : Math.max(0, state.config.shopUnlockCost - p.gold) / Math.max(1, income) };
      };
      const driver = {
        ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
        ai: {
          decide(state, random) {
            const id = state.current;
            if (lastTurn !== state.turn) {
              lastTurn = state.turn;
              rounds[id]++;
              turns.push({ turn: state.turn, ownTurn: rounds[id], seat: id, level: state.players[id].aiLevel,
                ...economy(state, id) });
            }
            const before = hashState(state);
            const stats = { trace: state.players[id].aiLevel === 'hard' && state.phase === 'action' };
            const action = AI.decide(state, { random, experimentalHard: true, stats });
            assert.equal(hashState(state), before, 'Decision mutated the match');
            trace = stats.trace;
            return action;
          },
          apply: AI.apply
        },
        onTransition(before, after, event) {
          if (!event.action || event.rejected) return;
          const { type, typeId } = event.action;
          const id = before.current, p = before.players[id];
          const first = milestones[id];
          const snapshot = () => ({ turn: before.turn, ownTurn: rounds[id], ...economy(before, id) });
          if (type === 'build' && typeId === 'twinsun') first.twin ??= snapshot();
          if (type === 'buyShop') first.shop ??= snapshot();
          if (after.players[id].gold < p.gold && !p.shopOwned) {
            const a = economy(before, id), b = economy(after, id);
            spending.push({ turn: before.turn, ownTurn: rounds[id], seat: id, level: p.aiLevel,
              action: event.action, cost: a.gold - b.gold, before: a, after: b,
              fundingDelay: b.upkeepsToShop - a.upkeepsToShop,
              ...(p.aiLevel === 'hard' && a.gold >= 200 && a.income >= 25 ? {
                candidates: trace?.candidates?.map(({ action, score, preference, components }) =>
                  ({ action, score, preference, components }))
                  .sort((x, y) => y.score + y.preference - x.score - x.preference).slice(0, 3)
              } : {}) });
          }
        }
      };
      const match = runMatch(driver, setup);
      assert.equal(match.outcome.rejections, 0);
      return { id: setup.id, map: setup.map, seed: setup.engineSeed, source: runtime.source,
        outcome: match.outcome, milestones: milestones.map((value, seat) =>
          ({ seat, level: setup.seats[seat].level, ...value })), turns, spending };
    });
  });
}

module.exports = { audit };
if (require.main === module) {
  const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
  const indexes = (flags.indexes || '342,347').split(',').map(Number);
  const size = Number(flags.size || 2);
  assert.ok(indexes.every(i => Number.isInteger(i) && i >= 0));
  assert.ok([2, 4].includes(size));
  console.log(JSON.stringify({ kind: 'Deterministic Race economy audit; timing ignores gifts/theft and future damage',
    indexes, size, rows: indexes.flatMap(i => audit(i, size)) }, null, 2));
}
