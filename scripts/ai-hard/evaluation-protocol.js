const assert = require('node:assert/strict');
const { randomStream, hashState } = require('../ai-baseline/runtime');

const VERSION = 'human-window-v1';
const REFERENCE = { map: 'medium', seats: 4, laps: 2, turns: 253,
  minRatio: 0.5, maxRatio: 2, evidence: 'docs/ai/hard/nguyenlong-plans.json' };
const MAPS = ['medium', 'large'];

// Exact shortest directed lap collecting all required checkpoints.
function lapDistance(map) {
  const checkpoints = map.requireCheckpoints ? map.checkpoints : [];
  assert.ok(checkpoints.length < 20);
  const bits = new Map(checkpoints.map((id, i) => [id, 1 << i])), full = (1 << checkpoints.length) - 1;
  const tiles = new Map(map.tiles.map(t => [t.id, t]));
  const queue = [[map.start, 0, 0]], seen = new Set([map.start + ':0']);
  for (let i = 0; i < queue.length; i++) {
    const [id, mask, distance] = queue[i];
    for (const next of tiles.get(id).out) {
      const held = mask | (bits.get(next) || 0), key = next + ':' + held;
      if (next === map.start && held === full) return distance + 1;
      if (!seen.has(key)) { seen.add(key); queue.push([next, held, distance + 1]); }
    }
  }
  throw new Error('No complete lap on ' + map.id);
}

function durationWindow(D, mapId, seats, laps = 2) {
  const ratio = lapDistance(D.MAPS[mapId]) / lapDistance(D.MAPS[REFERENCE.map]);
  const center = REFERENCE.turns * seats / REFERENCE.seats * ratio * laps / REFERENCE.laps;
  return { reference: REFERENCE, lapSteps: lapDistance(D.MAPS[mapId]), mapScale: ratio, seats, laps,
    center, min: center * REFERENCE.minRatio, max: center * REFERENCE.maxRatio };
}

function classify(turns, window) {
  return turns < window.min ? 'short' : turns > window.max ? 'long' : 'accepted';
}

// A measurement-only common-random-number stream. The real game engine is unchanged.
// Dice, rerolls, and each movement step have independent namespaces, keyed by
// seat and its own turn. Buying/building cannot shift a later dice draw.
function chanceController(E, setup) {
  const counters = new Map(), history = [];
  let turn, movementStep = 0, rerolls = 0;
  function draw(state, namespace, occurrence) {
    const ownTurn = Math.floor((state.turn - 1) / setup.size) + 1;
    const key = [setup.engineSeed, state.current, ownTurn, namespace, occurrence].join(':');
    const seed = parseInt(hashState(key).slice(0, 8), 16) >>> 0;
    if (namespace === 'dice') history.push({ seat: state.current, ownTurn, face: 1 + Math.floor(randomStream(seed)() * 6) });
    counters.set(namespace, (counters.get(namespace) || 0) + 1);
    return { ...state, rng: seed };
  }
  function reset(state) {
    if (turn !== state.turn) { turn = state.turn; movementStep = 0; rerolls = 0; }
  }
  function advanceMove(state, choice) {
    reset(state);
    const prepared = draw(state, 'walk', movementStep);
    const next = E.advanceMove(prepared, choice);
    // Merely presenting a fork must not consume the movement namespace.
    if (!(state.phase === 'move' && next.phase === 'fork')) movementStep++;
    return next === prepared ? state : next;
  }
  function apply(state, action, officialApply) {
    reset(state);
    if (action.type === 'roll') return E.rollDice(draw(state, 'dice', 0));
    if (action.type === 'reroll') {
      const prepared = draw(state, 'reroll', rerolls++), next = E.useReroll(prepared);
      return next === prepared ? state : next;
    }
    if (action.type === 'fork') return advanceMove(state, action.tileId);
    // Items may trigger chance; ordinary purchases must not consume its stream.
    if (action.type === 'useItem' && action.itemId === 'blindbox') {
      const prepared = draw(state, 'blindbox', 0), next = officialApply(prepared, action);
      return next === prepared ? state : next;
    }
    return officialApply(state, action);
  }
  return { apply, advanceMove, summary: () => ({ counts: Object.fromEntries(counters), dice: history }) };
}

module.exports = { VERSION, REFERENCE, MAPS, lapDistance, durationWindow, classify, chanceController };
