// Spatial evidence for each human build. Geometry comes from the engine, not tile ID order.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { hashState } = require('../ai-baseline/runtime');
const { analyse } = require('./study-plans');
const { loadReplayRules } = require('./replay-rules');

function analysePlacement(file) {
  const history = analyse(file); // Validates source rules and every transition hash.
  const [header, ...events] = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
  const { E, AI, G } = loadReplayRules(header);
  const human = history.humanId;
  const map = header.initial.map;
  const tiles = new Map(map.tiles.map(tile => [tile.id, tile]));
  const key = fort => JSON.stringify([fort.id, fort.plotId, fort.type, fort.owner]);
  const describe = fort => ({ plot: fort.plotId, type: fort.type, owner: fort.owner,
    x: fort.x, y: fort.y });
  const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
  const coverage = (state, fort) => !['attack', 'trap', 'leech'].includes(E.fortDef(fort.type).category) ? [] :
    map.tiles.filter(tile => E.coversTile(fort, tile.x, tile.y, E.effRange(state, fort))).map(t => t.id);
  // Lower bound only. This BFS ignores checkpoint obligations, roll distribution and hazards.
  function distance(from, targets) {
    const targetSet = new Set(targets), queue = [[from, 0]], seen = new Set([from]);
    for (let i = 0; i < queue.length; i++) {
      const [id, steps] = queue[i];
      if (targetSet.has(id)) return steps;
      for (const next of tiles.get(id).out) if (!seen.has(next)) {
        seen.add(next); queue.push([next, steps + 1]);
      }
    }
    return null;
  }
  const rows = [], snapshots = [], coverageChanges = [], duplicateIdsCreated = [], ambiguousRemovals = [];
  let crossfireState;
  let state = header.initial;
  for (const event of events) {
    const before = state;
    state = event.kind === 'human' ? G.applyIntent(before, event.action) :
      event.kind === 'walk' ? E.advanceMove(before, null) : AI.apply(before, event.action);
    assert.equal(hashState(state), event.hash, 'Spatial replay diverged at ' + event.seq);
    const oldKeys = new Set(before.fortresses.map(key));
    for (const fort of state.fortresses) {
      if (oldKeys.has(key(fort))) continue;
      const matches = state.fortresses.filter(f => f.id === fort.id);
      if (matches.length > 1) duplicateIdsCreated.push({ seq: event.seq, turn: event.turn,
        id: fort.id, plants: matches.map(describe) });
    }
    const rocketId = event.action?.target?.fortressId;
    if (rocketId && before.fortresses.filter(f => f.id === rocketId).length > 1) {
      ambiguousRemovals.push({ seq: event.seq, turn: event.turn, action: event.action,
        matches: before.fortresses.filter(f => f.id === rocketId).map(describe),
        removed: before.fortresses.filter(f => !state.fortresses.some(n => key(n) === key(f))).map(describe) });
    }
    if (event.kind !== 'human') continue;
    const action = event.action;
    if (action.a === 'endTurn') {
      for (const row of rows.filter(r => r.turn === event.turn && r.lifetime && r.category !== 'wall')) {
        const fort = before.fortresses.find(f => f.plotId === row.plot && f.owner === human);
        row.guardedAtEndOfBuildTurn = !!fort && E.rocketImpact(before, fort).id !== fort.id;
      }
      if ([25, 97, 149, 173, 221, 237].includes(event.turn)) {
        snapshots.push({ turn: event.turn, plants: before.fortresses.map(f => ({ ...f })),
          players: before.players.map(p => ({ id: p.id, tile: p.tile, laps: p.laps })) });
      }
      if (event.turn === 221 && tiles.has('t123')) crossfireState = before;
    }
    if (action.a !== 'build') continue;
    const def = E.fortDef(action.typeId);
    const plot = map.plots.find(p => p.id === action.plotId);
    const fort = state.fortresses.find(f => f.owner === human && f.plotId === plot.id) ||
      { ...plot, plotId: plot.id, owner: human, type: def.id, facing: action.facing };
    const adjacent = before.fortresses.filter(f => near(f, fort));
    const shielders = state.fortresses.filter(f => f.owner === human && f.id !== fort.id &&
      E.fortDef(f.type).category === 'wall' && E.shieldLeftOf(f) > 0 && E.shieldCovers(f, fort));
    const covered = def.range > 0 ? coverage(state, fort) : [];
    const withoutOwnerBuffs = { ...state, players: state.players.map(p => p.id === human ?
      { ...p, effects: p.effects.filter(e => !['rangeboost', 'strong'].includes(e.effect)) } : p) };
    const neighbours = adjacent.map(describe);
    const record = history.plants.find(p => p.seq === event.seq);
    assert.ok(record || def.resetAll, 'Missing lifetime record');
    const enemyGroups = [...new Set(adjacent.filter(f => f.owner !== human).map(f => f.owner))].map(owner => {
      const forts = adjacent.filter(f => f.owner === owner && E.fortDef(f.type).category !== 'wall');
      return { owner, hypotheticalWallWouldCover: forts.map(describe),
        hypotheticalTorchWouldBuff: forts.filter(f => E.fortDef(f.type).category === 'attack').map(describe) };
    });
    const row = {
      seq: event.seq, turn: event.turn, plot: plot.id, x: plot.x, y: plot.y,
      type: def.id, name: def.name, category: def.category,
      facing: def.directional ? fort.facing : null,
      cost: before.players[human].gold - state.players[human].gold,
      rangeAtBuild: def.range > 0 ? E.effRange(state, fort) : 0,
      damageAtBuild: E.effDamage(state, fort),
      roadCoverageWithoutOwnerBuffs: def.range > 0 ? coverage(withoutOwnerBuffs, fort) : [],
      adjacentTorch: adjacent.filter(f => f.owner === human && f.type === 'torch' && !f.disabledTurns).map(describe),
      roadCoverageAtBuild: covered, checkpointsCovered: covered.filter(t => map.checkpoints.includes(t)),
      alternativeFacings: def.directional ? ['N', 'E', 'S', 'W'].map(facing => ({ facing,
        tiles: coverage(state, { ...fort, facing }) })) : [],
      alternativesAtSamePlot: ['sunbud', 'twinsun', 'puff', 'wallnut', 'tallnut', 'torch',
        'pea', 'snow', 'goopea', 'witch', 'repeater', 'cattail', 'chard', 'bramble', 'goldmag'].map(type => {
          const candidate = { ...fort, type };
          const block = E.plantBuildBlock(before, type);
          return { type, block, cost: E.fortressCost(before, human, type),
            facing: candidate.facing, roadCoverage: coverage(before, candidate),
            ...(E.fortDef(type).directional ? { facings: ['N', 'E', 'S', 'W'].map(facing => ({
              facing, tiles: coverage(before, { ...candidate, facing }) })) } : {}) };
        }),
      shielders: def.category === 'wall' || def.resetAll ? [] : shielders.map(describe),
      protectsExisting: def.category === 'wall' ? adjacent.filter(f => f.owner === human &&
        E.fortDef(f.type).category !== 'wall').map(describe) : [],
      buffsExisting: def.id === 'torch' ? adjacent.filter(f => f.owner === human &&
        E.fortDef(f.type).category === 'attack').map(describe) : [],
      adjacent: neighbours, deniedEnemySupportSite: enemyGroups,
      opponentsAtBuild: before.players.filter(p => p.id !== human).map(p => ({ id: p.id,
        tile: p.tile, checkpoint: p.lastCheckpoint,
        minimumForwardStepsToCoverage: covered.length ? distance(p.tile, covered) : null })),
      lifetime: record ? { incomeCollected: record.incomeCollected, shots: record.shots,
        absorbed: record.absorbed, removed: record.removed } : null
    };
    rows.push(row);
    for (const old of before.fortresses.filter(f => f.owner === human && E.fortDef(f.type).directional)) {
      const next = state.fortresses.find(f => key(f) === key(old));
      if (next && E.effRange(state, next) !== E.effRange(before, old)) {
        coverageChanges.push({ seq: event.seq, turn: event.turn, causedBy: describe(fort),
          plant: describe(next), before: coverage(before, old), after: coverage(state, next) });
      }
    }
  }
  const reusedPlots = [...new Set(rows.map(r => r.plot))].map(plot => ({ plot,
    builds: rows.filter(r => r.plot === plot).map(r => ({ seq: r.seq, turn: r.turn, type: r.type,
      removed: r.lifetime?.removed || null })) })).filter(r => r.builds.length > 1);
  const cropRows = rows.filter(r => r.category === 'economy');
  const counts = {};
  for (const r of rows) counts[r.type] = (counts[r.type] || 0) + 1;
  assert.equal(rows.length, history.actions.filter(r => r.action.a === 'build').length);
  assert.equal(rows.filter(r => r.lifetime).length, history.plants.length);
  const crossfireProbes = [];
  if (crossfireState && rows.filter(r => r.type === 'repeater' && r.roadCoverageAtBuild.includes('t123')).length === 3) {
    for (const variant of [
      { name: 'No protection', aegisStacks: 0 },
      { name: 'One Aegis', aegisStacks: 1 },
      { name: 'Two Aegis', aegisStacks: 2 },
      { name: 'No Torchwood', aegisStacks: 0, removeTorch: true },
      { name: 'One shield effect', aegisStacks: 0, shield: true }
    ]) {
      const probe = JSON.parse(JSON.stringify(crossfireState));
      probe.current = 2; probe.phase = 'action'; probe.players[2].usedItemThisTurn = false;
      probe.players[2].items.swap = 1; // Explicitly grant Warp for a hypothetical legal exchange.
      const swapped = E.useItem(probe, 'swap', { playerId: human });
      if (swapped === probe) continue;
      const warpDestination = swapped.players[2].tile;
      // Isolate the later crossing. Do not simulate the intervening path, healing, or purchases.
      const victim = swapped.players[2];
      victim.tile = 't122'; victim.hp = victim.maxHp = 300;
      victim.effects = variant.shield ? [{ effect: 'shield', turns: 1 }] : [];
      victim.aegisStacks = variant.aegisStacks;
      swapped.phase = 'move'; swapped.pending = { stepsLeft: 2, forkOptions: null };
      if (variant.removeTorch) swapped.fortresses = swapped.fortresses.filter(f => f.owner !== human || f.type !== 'torch');
      const combat = [];
      const next = E.observeCombat(change => combat.push(change), () => E.advanceMove(swapped, null));
      crossfireProbes.push({ ...variant, snapshotTurn: 221, warpDestination,
        assumptions: 'Warp granted; then relocate to t122, set HP 300, replace effects; one step to t123, not landing',
        hpAfter: next.players[2].hp, tileAfter: next.players[2].tile,
        repeaterDamage: combat.filter(e => e.source === 'repeater' && e.victim === 2).reduce((s, e) => s + e.amount, 0),
        combat });
    }
  }
  const coreMineExposure = [];
  const coreSnapshot = snapshots.find(s => s.turn === 173);
  if (coreSnapshot?.plants.some(f => f.owner === human && f.plotId === 'p40' && f.type === 'wallnut')) {
    const coreCrop = f => f.owner === human && f.x >= -2 && f.x <= 0 && f.y >= 16 && f.y <= 18 && E.fortDef(f.type).income;
    for (const variant of [
      { name: 'Full core' }, { name: 'Vacate p39', remove: 'p39' },
      { name: 'Wall destroyed', remove: 'p40' }, { name: 'Replace Wall with Tall', tall: true }
    ]) {
      const plants = coreSnapshot.plants.filter(f => f.plotId !== variant.remove).map(f =>
        variant.tall && f.plotId === 'p40' ? { ...f, type: 'tallnut', shieldLeft: 2 } : { ...f });
      const board = { ...header.initial, fortresses: plants };
      const occupied = new Set(plants.map(f => f.plotId));
      // Match boardChoices(item-cell) and Hard's mineOffer. Engine alone accepts more centers.
      const centers = map.tiles.concat(map.plots.filter(p => !occupied.has(p.id)));
      const outcomes = centers.filter(c => plants.some(f => coreCrop(f) && near(c, f))).map(c => {
        const lost = E.previewMineImpact(board, { x: c.x, y: c.y, radius: 1 }).removed.filter(coreCrop);
        return { cell: c.id, x: c.x, y: c.y, lostCrops: lost.map(describe),
          lostIncome: lost.reduce((sum, f) => sum + E.fortDef(f.type).income, 0) };
      }).sort((a, b) => b.lostIncome - a.lostIncome);
      coreMineExposure.push({ ...variant, snapshotTurn: 173,
        assumptions: 'Static one-blast preview; centers restricted to roads and empty plots as UI/Hard; no fuse actions',
        maximumLostIncome: outcomes[0]?.lostIncome || 0,
        worstCenters: outcomes.filter(o => o.lostIncome === outcomes[0].lostIncome).slice(0, 4) });
    }
  }
  return {
    sourceReplay: history.sourceReplay, transitionsVerified: history.transitionsVerified,
    seed: history.seed, humanId: human, map,
    definitions: [...new Set(rows.map(r => r.type))].map(type => E.fortDef(type)),
    semantics: { turns: 'global turn counter',
      coverage: 'geometry at build, including active Torchwood and owner rangeboost; not guaranteed firing',
      alternatives: 'same facing; block from real pre-build state; geometry alone is not strategic utility',
      distance: 'minimum directed graph steps, ignoring required checkpoints, rolls and hazards',
      denial: 'hypothetical enemy support site; does not prove opponent intended to use it',
      shots: 'engine combat observations; activation effects are whole-transition snapshots',
      absorbed: 'shield depletion, including direct attacks on the nut; no deterrence estimate' },
    summary: { builds: rows.length, persistentPlants: history.plants.length, counts,
      cropIncomeCollected: cropRows.reduce((s, r) => s + r.lifetime.incomeCollected, 0),
      twins: rows.filter(r => r.type === 'twinsun').length,
      twinsGuardedImmediately: rows.filter(r => r.type === 'twinsun' && r.shielders.length).length,
      twinsGuardedAtEndOfBuildTurn: rows.filter(r => r.type === 'twinsun' && r.guardedAtEndOfBuildTurn).length },
    rows, reusedPlots, coverageChanges, duplicateIdsCreated, ambiguousRemovals,
    crossfireProbes, coreMineExposure, snapshots
  };
}

module.exports = { analysePlacement };
if (require.main === module) {
  assert.ok(process.argv[2], 'Usage: node scripts/ai-hard/study-placement.js <replay.jsonl>');
  console.log(JSON.stringify(analysePlacement(process.argv[2]), null, 2));
}
