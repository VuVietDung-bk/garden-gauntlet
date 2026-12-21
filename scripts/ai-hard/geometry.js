// Diagnostic shortest paths; checkpoint state is part of the graph vertex.
const assert = require('node:assert/strict');
const graphs = new WeakMap();
function geometry(map) {
  if (graphs.has(map)) return graphs.get(map);
  const byId = new Map(map.tiles.map(tile => [tile.id, tile]));
  const checkpoints = map.requireCheckpoints ? map.checkpoints : [];
  assert.ok(checkpoints.length <= 10, 'Diagnostic geometry is bounded to ten checkpoints');
  const full = (1 << checkpoints.length) - 1;
  const bits = new Map(checkpoints.map((id, index) => [id, 1 << index])), cache = new Map();
  function remaining(tile, visited) {
    const mask = checkpoints.reduce((n, id) => n | (visited[id] ? bits.get(id) : 0), 0);
    const key = tile + ':' + mask;
    if (cache.has(key)) return cache.get(key);
    const queue = [[tile, mask, 0]], seen = new Set([key]);
    for (let i = 0; i < queue.length; i++) {
      const [id, held, steps] = queue[i];
      for (const next of byId.get(id).out) {
        const banked = held | (bits.get(next) || 0), nextKey = next + ':' + banked;
        if (next === map.start && banked === full) { cache.set(key, steps + 1); return steps + 1; }
        if (!seen.has(nextKey)) { seen.add(nextKey); queue.push([next, banked, steps + 1]); }
      }
    }
    return Infinity;
  }
  const lap = remaining(map.start, {});
  const result = { remaining, lap, toWin: (state, player) => player.laps >= state.targetLaps ? 0 :
    remaining(player.tile, player.cpVisited) + (state.targetLaps - player.laps - 1) * lap };
  graphs.set(map, result);
  return result;
}
module.exports = { geometry };
