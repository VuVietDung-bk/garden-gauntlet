// Observe real builds and combat in a reproducible match, never search previews.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const AI = require('../../shared/ai');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const { archiveRules } = require('./replay-rules');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const index = Number(flags.index || 600);
const mode = flags.mode || 'race', size = Number(flags.size || 4);
assert.ok(['race', '2v2'].includes(mode) && [2, 4].includes(size) && Number.isInteger(index));
const maps = ['medium', 'large', 'hard-negative'];
const source = archiveRules();
withRuntime(true, runtime => {
  const { E, D } = runtime;
  D.MAPS['hard-negative'] = require('../../shared/maps').buildMap({
    ...require('../ui-fixtures/custom-negative.json'), id: 'hard-negative' });
  const pair = { suite: 'work', policy: 'full', index, mode, size, map: maps[index % 3], budget: 'per-seat' };
  const rows = [];
  for (const swapped of [false, true]) {
    const formations = new Map(), actualCombat = [];
    let lanes = [];
    const setup = job(D, pair, swapped);
    const sameSide = (state, a, b) => a === b || state.gameMode === '2v2' && state.players[a].team === state.players[b].team;
    const covered = (state, fort) => state.map.tiles.filter(tile => E.coversTile(fort,
      tile.x, tile.y, E.effRange(state, fort))).map(tile => tile.id);
    const observe = action => (...args) => E.observeCombat(event => {
      if (event.fortressId) actualCombat.push(event);
    }, () => action(...args));
    const driver = { ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
      E: { ...E, advanceMove: observe(E.advanceMove), endTurn: observe(E.endTurn) },
      ai: {
        decide(state, random) {
          const stats = { trace: state.players[state.current].aiLevel === 'hard' && state.phase === 'action' };
          const action = AI.decide(state, { random, experimentalHard: true, stats });
          lanes = stats.trace?.lanes || [];
          return action;
        },
        apply: observe(AI.apply)
      },
      onTransition(before, after, event) {
        if (event.action?.type !== 'build' || event.rejected || before.players[event.seat].aiLevel !== 'hard') return;
        const built = after.fortresses.find(fort => fort.plotId === event.action.plotId);
        if (!built) return;
        for (const bamboo of after.fortresses.filter(fort => fort.type === 'cattail' && sameSide(after, built.owner, fort.owner))) {
          const tiles = covered(after, bamboo);
          const targets = new Set(tiles);
          for (const start of tiles) {
            let id = start;
            for (let step = 0; step < 2 && id !== after.map.start; step++) {
              const predecessors = after.rev[id] || [];
              id = [...predecessors].sort((a, b) => (after.distToStart[a] ?? Infinity) - (after.distToStart[b] ?? Infinity))[0];
              if (!id) break;
              targets.add(id);
            }
          }
          for (const other of after.fortresses) {
            if (other.id === bamboo.id || !sameSide(after, bamboo.owner, other.owner) ||
                !['attack', 'trap'].includes(E.fortDef(other.type).category)) continue;
            if (built.id !== bamboo.id && built.id !== other.id) continue;
            const overlap = covered(after, other).filter(id => targets.has(id));
            if (!overlap.length) continue;
            const key = [bamboo.id, other.id].sort().join(':');
            if (formations.has(key)) continue;
            const purpose = lanes.flatMap(lane => lane.entries).filter(entry => overlap.includes(entry.tile));
            formations.set(key, { turn: event.turn, bamboo: { id: bamboo.id, plot: bamboo.plotId },
              companion: { id: other.id, type: other.type, plot: other.plotId }, overlap,
              strategicTiles: purpose, guardedWhenFormed: [bamboo, other].map(fort => E.rocketImpact(after, fort) !== fort) });
          }
        }
      }
    };
    const match = runMatch(driver, setup);
    const groups = [...formations.values()].map(group => {
      const combat = actualCombat.filter(event => event.turn >= group.turn &&
        [group.bamboo.id, group.companion.id].includes(event.fortressId));
      const joint = new Map();
      for (const event of combat.filter(event => event.fortressId === group.bamboo.id)) {
        if (combat.some(other => other.fortressId === group.companion.id &&
            event.turn === other.turn && event.victim === other.victim)) {
          joint.set(event.turn + ':' + event.victim, { turn: event.turn, victim: event.victim });
        }
      }
      return { ...group, combatAfterFormation: combat, observedBothOnSameVictimTurn: [...joint.values()] };
    });
    rows.push({ id: match.id, outcome: match.outcome, formations: groups,
      totals: { formed: groups.length, strategicAtFormation: groups.filter(group => group.strategicTiles.length).length,
        withObservedCombat: groups.filter(group => group.combatAfterFormation.length).length,
        bothFiredOnSameVictimTurn: groups.filter(group => group.observedBothOnSameVictimTurn.length).length } });
  }
  const report = { source, pair, note: 'A plant may belong to multiple pairs; per-pair combat counts must not be added as unique damage.', rows };
  if (flags.out) fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(rows.map(({ id, outcome, totals }) => ({ id, outcome, totals })), null, 2));
});
