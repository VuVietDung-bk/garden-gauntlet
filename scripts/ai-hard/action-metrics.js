// Observe resolved actions in the benchmark. The collector never runs a game action.
function add(counts, key, amount = 1) {
  counts[key] = (counts[key] || 0) + amount;
}
const clearedPlots = new WeakMap();
const countedTurns = new WeakMap();

function collectActionMetrics(E, before, after, event, levels) {
  const actor = before.players[event.seat];
  const { action } = event;
  if (countedTurns.get(levels) !== event.turn) {
    countedTurns.set(levels, event.turn);
    add(levels[actor.aiLevel], 'turns.played');
  }
  const side = (state, playerId, otherId) => playerId === otherId ||
    state.gameMode === '2v2' && state.players[playerId].team === state.players[otherId].team;
  if (action && !event.rejected) {
    const counts = levels[actor.aiLevel];
    const { type, typeId, itemId, target } = action;
    if (actor.aiLevel === 'hard' && (type === 'endTurn' || type === 'build' && E.fortDef(typeId).income)) {
      const capacity = before.fortresses.reduce((sum, f) => sum +
        (f.owner === actor.id ? E.fortDef(f.type).income || 0 : 0), before.config.passiveIncome || 0);
      const limit = before.config.aiHardIncomeLimit ?? 400;
      if (type === 'endTurn') {
        add(counts, 'economy.endTurns'); add(counts, 'economy.endCapacitySum', capacity);
        counts['economy.maxCapacity'] = Math.max(counts['economy.maxCapacity'] || 0, capacity);
        if (limit > 0 && capacity + 10 > limit) add(counts, 'economy.lateEndTurns');
        if (capacity >= 400) add(counts, 'economy.endTurnsAtLeast400');
      } else {
        add(counts, 'economy.producersBuilt');
        if (limit > 0 && capacity + E.fortDef(typeId).income > limit) add(counts, 'economy.capViolations');
      }
    }
    const spent = Math.max(0, actor.gold - after.players[event.seat].gold);
    if (type === 'buyItem') add(counts, 'sun.shopItems.' + itemId, spent);
    if (type === 'build') add(counts, 'sun.plants.' + typeId, spent);
    if (type === 'buyShop') add(counts, 'sun.unlockShop', spent);
    let cleared = clearedPlots.get(levels);
    if (!cleared || cleared.turn !== event.turn) {
      cleared = { turn: event.turn, plots: new Set(), farms: new Map(), checkpoint: actor.lastCheckpoint, gamble: false, boughtWarp: false };
      clearedPlots.set(levels, cleared);
    }
    if (type === 'buyShovel') add(counts, 'shovel.bought');
    if (type === 'buyItem' && itemId === 'swap') cleared.boughtWarp = true;
    if (type === 'build' && typeId === 'thyme') {
      if (actor.tile === actor.lastCheckpoint) add(counts, 'thyme.anchoredAtCheckpoint');
      if (E.rankPlayers(before)[0].id === actor.id) add(counts, 'thyme.whileLeading');
      if (cleared.gamble && actor.lastCheckpoint !== cleared.checkpoint && actor.tile === actor.lastCheckpoint) {
        add(counts, 'plan.gambleCheckpointThyme.completed');
        cleared.gamble = false;
      }
    }
    if (type === 'shovel') {
      const dug = before.fortresses.find(fort => fort.id === action.fortressId);
      if (dug) {
        add(counts, 'shovel.removed.' + dug.type);
        if (dug.type === 'puff') cleared.plots.add(dug.plotId);
        if (E.fortDef(dug.type).income) cleared.farms.set(dug.plotId, dug.type);
      }
    }
    if (type === 'build' && cleared.plots.delete(action.plotId)) add(counts, 'shovel.puffReplacedBy.' + typeId);
    if (type === 'build' && cleared.farms.has(action.plotId)) {
      const oldType = cleared.farms.get(action.plotId);
      cleared.farms.delete(action.plotId);
      add(counts, 'shovel.farmReplaced.' + oldType + '.' + typeId);
      if (E.fortDef(typeId).category === 'wall') add(counts, 'plan.farmToNut.completed');
    }
    if (type === 'build' && Math.ceil(event.turn / before.players.length) <= 10) {
      add(counts, 'first10.build.' + typeId);
    }
    if (type === 'build' && E.fortDef(typeId).income) {
      const built = after.fortresses.find(fort => fort.plotId === action.plotId);
      if (built && E.rocketImpact(after, built) !== built) add(counts, 'build.' + typeId + '.guarded');
    }
    if (type === 'build' && ['wallnut', 'tallnut', 'torch'].includes(typeId)) {
      const built = after.fortresses.find(fort => fort.plotId === action.plotId);
      if (built) {
        const isWall = typeId !== 'torch';
        const nearby = before.fortresses.filter(fort => side(before, actor.id, fort.owner) &&
          Math.max(Math.abs(fort.x - built.x), Math.abs(fort.y - built.y)) <= 1);
        const oldWalls = isWall ? before.fortresses.filter(fort =>
          side(before, actor.id, fort.owner) && E.fortDef(fort.type).category === 'wall' && E.shieldLeftOf(fort) > 0) : [];
        const affected = nearby.filter(fort => isWall ?
          E.fortDef(fort.type).category !== 'wall' && !oldWalls.some(wall => E.shieldCovers(wall, fort)) :
          E.effDamage(after, fort) > E.effDamage(before, fort));
        const key = 'build.' + typeId + '.';
        add(counts, key + 'placed');
        if (affected.length) add(counts, key + 'newCoverage');
        if (affected.some(fort => E.fortDef(fort.type).global)) add(counts, key + 'launcherCovered');
        if (affected.some(fort => fort.owner !== actor.id)) add(counts, key + 'alliedCovered');
        if (affected.length >= 2) add(counts, key + 'coversMultiple');
        if (isWall && affected.filter(fort => E.fortDef(fort.type).income).length >= 2) {
          add(counts, key + 'coversMultipleFarms');
        }
      }
    }
    if (type === 'useItem') {
      add(counts, 'item.' + itemId + '.' + before.phase);
      if (itemId === 'antidote') add(counts, 'cured.' + target.effect);
      if (itemId === 'gamble') {
        add(counts, 'gamble.face.' + target.steps);
        cleared.gamble = true;
      }
      if (itemId === 'aegis') add(counts, 'aegis.stack.' + (actor.aegisStacks ? 2 : 1));
      if (itemId === 'swap' && after.winner === actor.id) add(counts, 'warp.wins');
      if (itemId === 'swap' && cleared.boughtWarp) {
        add(counts, 'plan.buySwapUse.completed');
        cleared.boughtWarp = false;
      }
      if (itemId === 'rocket') {
        const aim = before.fortresses.find(fort => fort.id === target.fortressId);
        if (aim) {
          const struck = E.rocketImpact(before, aim);
          const victim = after.fortresses.find(fort => fort.id === aim.id);
          add(counts, 'rocket.target.' + aim.type);
          add(counts, victim ? 'rocket.targetSurvived' : 'rocket.targetRemoved');
          if (victim && after.fortresses.length < before.fortresses.length) add(counts, 'rocket.shieldRemoved');
          if (E.fortDef(struck.type).category === 'wall') {
            add(counts, 'rocket.shieldHit');
            const due = before.mines.filter(mine => mine.owner === actor.id && mine.fuse === 1);
            if (due.some(mine => {
              const { shieldSpent, removed } = E.previewMineImpact(before, mine);
              return [...shieldSpent, ...removed].some(fort => fort.id === struck.id);
            })) {
              add(counts, 'rocket.shieldHitBeforeOwnBlast');
            }
          }
        }
      }
    }
  }
  if ((after.boomCount || 0) > (before.boomCount || 0)) {
    const owner = after.players[after.current];
    const counts = levels[owner.aiLevel];
    const due = before.mines.filter(mine => mine.owner === owner.id && mine.fuse <= 1);
    const remaining = new Set(after.fortresses.map(fort => fort.id));
    add(counts, 'mine.detonations', after.boomCount - (before.boomCount || 0));
    for (const fort of before.fortresses) {
      if (remaining.has(fort.id) || fort.type === 'puff' && fort.owner === owner.id && fort.lifeLeft <= 1) continue;
      if (!due.some(mine => Math.max(Math.abs(mine.x - fort.x), Math.abs(mine.y - fort.y)) <= (mine.radius || 1))) continue;
      add(counts, side(before, owner.id, fort.owner) ? 'mine.friendlyRemoved' : 'mine.enemyRemoved');
    }
  }
}

module.exports = { collectActionMetrics };
