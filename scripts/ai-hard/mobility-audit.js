// Locate affordable movement cures skipped by the real policy in read seeds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const { archiveRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
const cases = (flags.cases || '2v2:605:BA,2v2:606:AB,2v2:606:BA').split(',').map(value => {
  const [mode, index, order] = value.split(':');
  assert.ok(['race', '2v2'].includes(mode) && /^\d+$/.test(index) && ['AB', 'BA'].includes(order));
  return { mode, index: Number(index), swapped: order === 'BA' };
});
const inputs = {}, rows = [];
const source = archiveRules();
withRuntime(true, runtime => {
  const { D, E } = runtime;
  D.MAPS['hard-negative'] = require('../../shared/maps').buildMap({
    ...require('../ui-fixtures/custom-negative.json'), id: 'hard-negative' });
  for (const item of cases) {
    const pair = { suite: 'work', policy: 'full', size: 4, ...item,
      map: ['medium', 'large', 'hard-negative'][item.index % 3], budget: 'per-seat' };
    const setup = job(D, pair, item.swapped);
    const opportunities = [], blockedMoves = [], milestone = [];
    const run = runMatch({ ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
      ai: {
        decide(state, random) {
          const action = AI.decide(state, { random, experimentalHard: true });
          const actor = state.players[state.current];
          if (actor.aiLevel === 'hard' && state.phase === 'roll' && !actor.items.antidote &&
              !(actor.aegisStacks > 0) && !E.itemBuyBlock(state, 'antidote')) {
            const effect = ['root', 'slow'].find(id => E.hasEffect(actor, id));
            if (effect) {
              opportunities.push({ turn: state.turn, seat: actor.id, effect, gold: actor.gold, action,
                tile: actor.tile, laps: actor.laps, items: actor.items,
                stock: E.shopStockOf(actor, 'antidote') });
              if (opportunities.length <= 5) inputs[setup.id + ':' + state.turn] = state;
            }
          }
          return action;
        }, apply: AI.apply
      },
      onTransition(before, after, event) {
        const actor = before.players[before.current];
        if (actor.aiLevel === 'hard' && event.action?.type === 'move' && E.hasEffect(actor, 'root') &&
            !(actor.aegisStacks > 0)) blockedMoves.push({ turn: event.turn, seat: actor.id,
          tile: actor.tile, gold: actor.gold, antidote: actor.items.antidote || 0,
          canBuyAntidote: !E.itemBuyBlock(before, 'antidote'),
          phaseAfter: after.phase });
        if (after.turn !== before.turn && (event.turn % 40 === 0 || after.winner !== null)) {
          milestone.push({ turn: event.turn, players: after.players.map(player => ({
            id: player.id, laps: player.laps, tile: player.tile, hp: player.hp,
            checkpoint: player.lastCheckpoint, gold: player.gold, shop: player.shopOwned, items: player.items
          })) });
        }
      }
    }, setup);
    rows.push({ id: setup.id, outcome: run.outcome, opportunities, blockedMoves, milestone });
  }
});
const report = { source, cases, rows };
if (flags.out) fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + '\n');
if (flags.inputs) fs.writeFileSync(flags.inputs, gzipSync(JSON.stringify({ source, inputs })));
console.log(JSON.stringify(rows.map(row => ({ id: row.id, outcome: row.outcome,
  affordableCuresSkipped: row.opportunities.filter(row => row.action.itemId !== 'antidote').length,
  blockedMovesWithStock: row.blockedMoves.filter(row => row.canBuyAntidote).length })), null, 2));
