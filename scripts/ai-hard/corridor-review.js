// Paid, engine-accepted counterfactuals on the recorded income-cap loss.
// The rival passes between turns: this isolates route clearing, not game strength.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { loadReplayRules } = require('./replay-rules');
const { chanceController, lapDistance } = require('./evaluation-protocol');
const input = 'docs/ai/hard/income-400-702-review.json.gz';
const replay = JSON.parse(gunzipSync(fs.readFileSync(input)));
const source = replay.executedHardSource;
const { AI, E } = loadReplayRules({ schema: 1, ...source }, { preferArchive: true });
const checkpoints = replay.captures[0].state.map.checkpoints;
const bits = new Map(checkpoints.map((id, i) => [id, 1 << i]));
const full = (1 << checkpoints.length) - 1;
const lap = lapDistance(replay.captures[0].state.map);
const distanceCache = new Map();
function remaining(s, p) {
  if (s.winner === p.id) return 0;
  const mask = checkpoints.reduce((m, id) => m | (p.cpVisited[id] ? bits.get(id) : 0), 0);
  const key = p.tile + ':' + mask;
  if (!distanceCache.has(key)) {
    const tiles = new Map(s.map.tiles.map(t => [t.id, t]));
    const queue = [[p.tile, mask, 0]], seen = new Set([key]);
    for (let scan = 0; scan < queue.length; scan++) {
      const [id, held, steps] = queue[scan];
      for (const next of tiles.get(id).out) {
        const banked = held | (bits.get(next) || 0), nextKey = next + ':' + banked;
        if (next === s.map.start && banked === full) { distanceCache.set(key, steps + 1); break; }
        if (!seen.has(nextKey)) { seen.add(nextKey); queue.push([next, banked, steps + 1]); }
      }
      if (distanceCache.has(key)) break;
    }
  }
  return distanceCache.get(key) + (s.targetLaps - p.laps - 1) * lap;
}
function nextMove(board, face, seed) {
  const actor = board.current;
  // Upkeep can also draw events or wipe a poisoned player. Replace private
  // RNG before any engine transition, not only before movement.
  let s = E.endTurn({ ...board, rng: seed, log: [], simulatedKnockouts: {} });
  while (s.current !== actor && s.winner === null) s = E.endTurn(s);
  if (s.winner !== null) return { gain: 0, knockout: true, effects: [], tile: s.players[actor].tile };
  const start = remaining(s, s.players[actor]);
  s = E.commitMove(E.rollDice(s, face));
  const chance = chanceController(E, { size: s.players.length, engineSeed: seed });
  for (let step = 0; ['move', 'fork'].includes(s.phase); step++) {
    assert.ok(step < 100, 'Movement must terminate');
    const tile = s.phase === 'fork' ? [...s.pending.forkOptions].sort((a, b) =>
      remaining(s, { ...s.players[actor], tile: a }) - remaining(s, { ...s.players[actor], tile: b }))[0] : null;
    s = chance.advanceMove(s, tile);
  }
  return { gain: start - remaining(s, s.players[actor]), knockout: !!s.simulatedKnockouts[actor],
    hp: s.players[actor].hp, tile: s.players[actor].tile,
    effects: s.players[actor].effects.filter(e => ['root', 'slow'].includes(e.effect)).map(e => e.effect) };
}
function movement(board) {
  const outcomes = [];
  for (const seed of [191219, 191220]) for (let face = 1; face <= 6; face++) outcomes.push({
    seed, face, ...nextMove(board, face, seed) });
  return { meanGain: outcomes.reduce((n, o) => n + o.gain, 0) / outcomes.length,
    knockouts: outcomes.filter(o => o.knockout).length, outcomes };
}
const rows = [];
for (const turn of [217, 581, 591]) {
  const c = replay.captures.find(c => c.reason === 'requested-turn' && c.turn === turn && c.state.phase === 'action');
  assert.ok(c);
  const s = c.state, actor = s.players[s.current], untouched = JSON.stringify(s);
  const baseline = movement(s), stats = { trace: true };
  const chosen = AI.decide(s, { experimentalHard: true, stats });
  let armed = s, cost = 0;
  if (!actor.items.rocket) {
    armed = E.buyItem(s, 'rocket');
    if (armed !== s) cost = actor.gold - armed.players[actor.id].gold;
  }
  const candidates = [], seen = new Set();
  if (E.canUseItem(armed, 'rocket')) for (const f of armed.fortresses) {
    if (f.owner === actor.id) continue;
    const hit = E.rocketImpact(armed, f);
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    const result = E.useItem(armed, 'rocket', { fortressId: f.id });
    assert.notEqual(result, armed);
    const metrics = movement(result);
    candidates.push({ target: f.id, struck: hit.id, type: hit.type, plot: hit.plotId, cost,
      improvement: metrics.meanGain - baseline.meanGain, ...metrics });
  }
  candidates.sort((a, b) => b.improvement - a.improvement || a.knockouts - b.knockouts);
  rows.push({ turn, tile: actor.tile, gold: actor.gold, stock: E.shopStockOf(actor, 'rocket'),
    held: actor.items.rocket || 0, chosen, baseline, evaluatedImpacts: candidates.length,
    best: candidates.slice(0, 4), chosenRocket: candidates.find(c => c.target === chosen.target?.fortressId),
    purchaseCandidate: stats.trace?.candidates.find(c => c.action.type === 'buyItem' && c.action.itemId === 'rocket') });
  assert.equal(JSON.stringify(s), untouched);
}
const out = 'docs/ai/hard/income-corridor-review.json';
fs.writeFileSync(out, JSON.stringify({ source, input, rows,
  scope: 'Recorded states, actual paid Rocket/shield resolution, next own upkeep and 12 forced-face/public-event-stream walks per impact. Rival passes without moving or building; forks minimize checkpoint-aware distance. Isolates one-move clearing potential, does not prove a better whole-game line or a winning intervention.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, rows: rows.map(r => ({ turn: r.turn, chosen: r.chosen,
  baseline: r.baseline.meanGain, impacts: r.evaluatedImpacts, best: r.best.map(({ outcomes, ...r }) => r) })) }, null, 2));
