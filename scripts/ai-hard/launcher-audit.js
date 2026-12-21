// Follow actual Launcher lifetimes; do not infer useful fire from build counts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const AI = require('../../shared/ai');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { makeJobs, job } = require('./benchmark');

function audit(index, size = 4, mode = 'race', captureGuards = false) {
  return withRuntime(true, runtime => {
    const { D, E } = runtime;
    D.MAPS['hard-negative'] = require('../../shared/maps').buildMap({ ...require('../ui-fixtures/custom-negative.json'), id: 'hard-negative' });
    const pair = makeJobs('work', 'full', [mode], 1, 1, index, ['medium', 'large', 'hard-negative'])
      .find(p => p.size === size);
    assert.ok(pair);
    return [false, true].map(swap => {
      const lifetimes = new Map(), unusedReadyAtEnd = [], guardInputs = [];
      const guard = (state, fort) => E.rocketImpact(state, fort).id !== fort.id;
      let trace;
      const driver = {
        ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
        ai: {
          decide(state, random) {
            const stats = { trace: state.phase === 'action' && state.fortresses.some(f =>
              f.owner === state.current && E.fortDef(f.type).global && !f.cooldownLeft && !f.disabledTurns) };
            const action = AI.decide(state, { random, experimentalHard: true, stats });
            trace = stats.trace;
            return action;
          }, apply: AI.apply
        },
        onTransition(before, after, event) {
          const old = new Set(before.fortresses.map(f => f.id));
          for (const fort of after.fortresses) if (E.fortDef(fort.type).global && !old.has(fort.id)) {
            lifetimes.set(fort.id, { id: fort.id, owner: fort.owner, level: before.players[fort.owner].aiLevel,
              plot: fort.plotId, built: before.turn, cost: fort.paidCost,
              guardedAtBuild: guard(after, fort), shots: [] });
          }
          const action = event.action;
          if (captureGuards && action?.type === 'shovel' && !event.rejected &&
              before.players[before.current].aiLevel === 'hard') {
            const dug = before.fortresses.find(f => f.id === action.fortressId);
            if (dug && E.fortDef(dug.type).income) guardInputs.push({ turn: before.turn, action,
              state: { ...before, log: [] } });
          }
          if (action?.type === 'fireSniper' && !event.rejected) {
            const target = before.players[action.targetPlayerId];
            lifetimes.get(action.fortressId)?.shots.push({ turn: before.turn, target: target.id,
              hpBefore: target.hp, hpAfter: after.players[target.id].hp, tile: target.tile });
          }
          if (action?.type === 'endTurn') for (const fort of before.fortresses) {
            if (!E.fortDef(fort.type).global || fort.owner !== before.current) continue;
            const life = lifetimes.get(fort.id);
            if (life?.built === before.turn) life.guardedAtBuildTurnEnd = guard(before, fort);
            if (fort.cooldownLeft || fort.disabledTurns || E.hasEffect(before.players[fort.owner], 'nosniper')) continue;
            unusedReadyAtEnd.push({ turn: before.turn, id: fort.id, level: before.players[fort.owner].aiLevel,
              targets: before.players.filter(p => p.id !== fort.owner).map(p => ({ id: p.id, hp: p.hp, tile: p.tile,
                aegis: p.aegisStacks, shield: !!E.hasEffect(p, 'shield') })),
              ...(trace && typeof trace === 'object' ? { candidates: trace.candidates, selected: trace.selected } : {}) });
          }
          const surviving = new Set(after.fortresses.map(f => f.id));
          for (const fort of before.fortresses) if (E.fortDef(fort.type).global && !surviving.has(fort.id)) {
            Object.assign(lifetimes.get(fort.id), { removed: before.turn,
              cause: action?.itemId || (after.boomCount > before.boomCount ? 'mine-detonation' : action?.type || 'other'),
              guardedBeforeRemoval: guard(before, fort) });
          }
        }
      };
      const setup = job(D, pair, swap), match = runMatch(driver, setup);
      assert.equal(match.outcome.rejections, 0);
      const lives = [...lifetimes.values()];
      const totals = Object.fromEntries(['hard', 'medium'].map(level => {
        const rows = lives.filter(x => x.level === level);
        return [level, { built: rows.length, guardedAtBuild: rows.filter(x => x.guardedAtBuild).length,
          guardedAtBuildTurnEnd: rows.filter(x => x.guardedAtBuildTurnEnd).length,
          shots: rows.reduce((n, x) => n + x.shots.length, 0),
          removed: rows.filter(x => x.removed).length, removedWithoutShot: rows.filter(x => x.removed && !x.shots.length).length,
          unusedReadyEndTurns: unusedReadyAtEnd.filter(x => x.level === level).length }];
      }));
      return { id: setup.id, seed: setup.engineSeed, map: pair.map, mode, size,
        source: runtime.source.files, outcome: match.outcome, totals, lifetimes: lives, unusedReadyAtEnd,
        ...(captureGuards ? { guardInputs } : {}) };
    });
  });
}

if (require.main === module) {
  const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
  const index = Number(flags.index || 394), size = Number(flags.size || 4), mode = flags.mode || 'race';
  assert.ok(Number.isInteger(index) && index >= 0 && [2, 4].includes(size));
  const rows = audit(index, size, mode, !!flags['guard-output']);
  if (flags['guard-output']) {
    const inputs = {}, evidence = {};
    for (const row of rows) for (const capture of row.guardInputs) {
      const key = row.id + '-guard-' + capture.turn;
      inputs[key] = capture.state;
      evidence[key] = { match: row.id, seed: row.seed, turn: capture.turn, action: capture.action,
        plants: capture.state.fortresses.length, inputHash: hashState(capture.state) };
    }
    assert.ok(Object.keys(inputs).length, 'Audit must capture a real farm conversion');
    fs.writeFileSync(flags['guard-output'], require('node:zlib').gzipSync(JSON.stringify({ inputs, evidence,
      source: require('./replay-rules').archiveRules() })));
  }
  if (flags.output) fs.writeFileSync(flags.output, JSON.stringify({ index, rows }, null, 2) + '\n');
  console.log(JSON.stringify(rows.map(({ id, outcome, totals }) => ({ id, outcome, totals })), null, 2));
}
module.exports = { audit };
