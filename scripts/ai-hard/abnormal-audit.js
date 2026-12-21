// Independent observations. A cash alert requires tactical review, not blind spending.
const distances = new WeakMap();
function distanceToStart(map, tileId) {
  // Engine `distToStart` is actually distance FROM Start, used for standings.
  // Reverse BFS gives remaining directed steps; callers check checkpoints first.
  if (!distances.has(map)) {
    const previous = new Map(map.tiles.map(t => [t.id, []]));
    for (const tile of map.tiles) for (const next of tile.out) previous.get(next).push(tile.id);
    const distance = new Map([[map.start, 0]]), queue = [map.start];
    for (let i = 0; i < queue.length; i++) for (const id of previous.get(queue[i])) {
      if (!distance.has(id)) { distance.set(id, distance.get(queue[i]) + 1); queue.push(id); }
    }
    distances.set(map, distance);
  }
  return distances.get(map).get(tileId) ?? Infinity;
}
function createAudit(E, D, window) {
  const counts = {}, samples = [], captured = new Set();
  const inc = name => { counts[name] = (counts[name] || 0) + 1; };
  function observe(state, action) {
    const actor = state.players[state.current];
    if (actor.aiLevel !== 'hard' || action.type !== 'endTurn') return;
    const tail = state.turn > window.max;
    if (tail) inc('tailEndTurns');
    const reasons = [];
    const free = state.map.plots.length - state.fortresses.length;
    const buildable = free > 0 ? D.FORTRESSES.filter(d => !E.plantBuildBlock(state, d.id)).map(d => d.id) : [];
    const buyable = D.SUPPORT_ITEMS.filter(d => !E.itemBuyBlock(state, d.id)).map(d => d.id);
    if (actor.gold >= 5000 && (buildable.length || buyable.length)) reasons.push('wealth-with-legal-spending');
    if (actor.gold >= 17000 && (buildable.length || buyable.length)) reasons.push('extreme-wealth-with-legal-spending');
    if (!actor.shopOwned && actor.gold >= state.config.shopUnlockCost + 500) reasons.push('wealth-with-shop-locked');
    const poison = E.hasEffect(actor, 'poison');
    if (poison && poison.power >= actor.hp && (actor.items.antidote || buyable.includes('antidote') ||
        actor.items.heal || buyable.includes('heal'))) reasons.push('ending-before-lethal-poison-with-remedy');
    // Verify the available shot with the engine; blockers and status immunities count.
    if (state.gameMode !== 'survival' && !E.hasEffect(actor, 'nosniper')) {
      const enemies = state.players.filter(p => p.alive && p.id !== actor.id &&
        (state.gameMode !== '2v2' || p.team !== actor.team) && p.laps + 1 === state.targetLaps &&
        E.pastLastCheckpoint(state, p) && distanceToStart(state.map, p.tile) <= 6 +
          (E.hasEffect(p, 'haste')?.power || 0) + (E.hasEffect(p, 'extramove')?.power || 0));
      const ready = state.fortresses.filter(f => f.owner === actor.id && E.fortDef(f.type).global && !f.cooldownLeft && !f.disabledTurns);
      for (const enemy of enemies) {
        const publicState = { ...state, rng: 101, log: [], simulatedKnockouts: {} };
        let available = ready.some(f => E.fireSniper(publicState, f.id, enemy.id).simulatedKnockouts[enemy.id]);
        if (!available && buildable.includes('cactus')) {
          const plot = state.map.plots.find(p => !state.fortresses.some(f => f.plotId === p.id));
          const built = E.buildFortress(publicState, plot.id, 'cactus', 'N');
          available = !!E.fireSniper(built, built.fortresses.at(-1).id, enemy.id).simulatedKnockouts[enemy.id];
        }
        if (available) { reasons.push('ending-with-available-lethal-shot-on-finisher'); break; }
      }
    }
    for (const reason of reasons) {
      inc(reason);
      const key = reason + ':' + actor.id + ':' + tail;
      if (!captured.has(key)) {
        captured.add(key);
        samples.push({ reason, tail, turn: state.turn, seat: actor.id, action, gold: actor.gold,
          hp: actor.hp, tile: actor.tile, freePlots: free, buildable, buyable,
          state: structuredClone(state) });
      }
    }
  }
  return { observe, result: () => ({ counts, samples,
    status: samples.length ? 'needs-tactical-review' : 'no-covered-alerts',
    scope: 'Checks end-turn wealth, locked shop, lethal poison and available lethal Launcher shots. Absence of alerts does not prove professional play.' }) };
}
module.exports = { createAudit, distanceToStart };
