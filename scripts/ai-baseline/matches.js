const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { randomStream } = require('./runtime');
const { MODES } = require('./fixtures');

const MAPS = ['tiny', 'medium'];
const PAIRS = 2;
const MATCHUPS = [['easy', 'easy'], ['hard', 'hard'], ['hard', 'easy']];
const LIMITS = { turns: 800, steps: 20000, actionsPerTurn: 40 };

function schedule(runtime) {
  const jobs = [];
  for (const [modeIndex, mode] of MODES.entries()) {
    for (const [mapIndex, map] of MAPS.entries()) {
      for (let pair = 0; pair < PAIRS; pair++) {
        const engineSeed = 202612100 + modeIndex * 100 + mapIndex * 10 + pair;
        const policySeed = 0x733b2000 + modeIndex * 1000 + mapIndex * 100 + pair * 10;
        for (const levels of MATCHUPS) {
          const matchup = levels.join('-');
          const players = mode === '2v2' ? 2 : 1;
          const sides = levels.map((level, side) => Array.from({ length: players }, (_, member) => ({
            side: side === 0 ? 'A' : 'B', member: member + 1, level, aiSeed: policySeed + side * 2 + member
          })));
          for (const swap of [false, true]) {
            const [first, second] = swap ? [sides[1], sides[0]] : sides;
            const order = players === 2 ? [first[0], second[0], second[1], first[1]] : [first[0], second[0]];
            const seats = order.map(({ side, member, level, aiSeed }, seat) => ({
              seat, side, level, aiSeed, team: players === 2 ? ([0, 3].includes(seat) ? 0 : 1) : null,
              player: { ...runtime.D.PLAYERS[seat], name: side + member, kind: 'ai', aiLevel: level }
            }));
            jobs.push({ id: `${mode}-${map}-${matchup}-${pair + 1}-${swap ? 'BA' : 'AB'}`,
              pair: pair + 1, matchup, mode, map, swapped: swap, engineSeed, policySeed, seats,
              targetLaps: runtime.D.CONFIG.defaultTargetLaps, limits: LIMITS,
              config: { gameMode: mode, seed: engineSeed } });
          }
        }
      }
    }
  }
  return jobs;
}

function initialState(runtime, job) {
  const { E } = runtime;
  const players = job.seats.map(s => ({ ...s.player, aiLevel: runtime.toRuntimeLevel(s.player.aiLevel) }));
  const state = E.runUpkeep(E.createGame(job.map, players, job.targetLaps, job.config));
  assert.deepEqual(state.players.map(p => p.aiLevel), players.map(p => p.aiLevel));
  assert.deepEqual(state.players.map(p => p.team), job.seats.map(s => s.team));
  return state;
}

function applyStep(runtime, state, event) {
  if (event.kind === 'walk') return runtime.E.advanceMove(state, null);
  if (event.kind === 'cap') return runtime.E.endTurn(state);
  const next = runtime.ai.apply(state, event.action);
  event.rejected = next === state;
  if (event.rejected && event.action.type !== 'endTurn') return runtime.E.endTurn(state);
  return next;
}

function limitReason(job, game, steps) {
  if (game.winner !== null) return null;
  if (game.turn > job.limits.turns) return 'turn-limit';
  if (steps >= job.limits.steps) return 'step-limit';
  return null;
}

function result(runtime, game, job, events, stop) {
  const winner = job.seats[game.winner];
  const capHits = events.filter(e => e.kind === 'cap').length;
  const rejections = events.filter(e => e.rejected).length;
  let status = winner ? (rejections ? 'won-with-rejections' : 'won') : 'timeout';
  if (stop === 'ai-error' || stop === 'stalled') status = stop;
  return { status, stop, winnerSeat: winner?.seat ?? null, winnerTeam: game.winnerTeam,
    winnerSide: winner?.side ?? null, winnerLevel: winner?.level ?? null,
    turns: winner ? game.turn : Math.min(game.turn, job.limits.turns),
    steps: events.length, capHits, rejections, finalHash: runtime.baselineHash(game) };
}

function runMatch(runtime, job) {
  let game = initialState(runtime, job);
  const config = game.config;
  const rng = job.seats.map(s => randomStream(s.aiSeed));
  const events = [];
  let activeTurn = game.turn;
  let decisions = 0;
  let stop = null;
  while (game.winner === null) {
    stop = limitReason(job, game, events.length);
    if (stop) break;
    if (game.turn !== activeTurn) {
      activeTurn = game.turn;
      decisions = 0;
    }
    const event = { turn: game.turn, phase: game.phase, seat: game.current };
    try {
      if (game.phase === 'move') event.kind = 'walk';
      else if (decisions >= job.limits.actionsPerTurn) event.kind = 'cap';
      else {
        event.kind = 'ai';
        decisions++;
        const start = performance.now();
        const action = runtime.ai.decide(game, rng[game.current]);
        event.decisionUs = Math.round((performance.now() - start) * 1000);
        event.action = structuredClone(action);
      }
      const next = applyStep(runtime, game, event);
      runtime.onTransition?.(game, next, event);
      events.push(event);
      if (next === game) {
        stop = 'stalled';
        break;
      }
      game = next;
    } catch (error) {
      event.error = { name: error.name, message: error.message };
      events.push(event);
      stop = 'ai-error';
      break;
    }
  }
  runtime.onComplete?.(game);
  return { ...job, config, outcome: result(runtime, game, job, events, stop), events };
}

function replayMatch(runtime, match) {
  let game = initialState(runtime, match);
  assert.deepEqual(game.config, match.config, match.id + ' config');
  let stop = null;
  for (const event of match.events) {
    assert.equal(game.winner, null, match.id + ' event after win');
    assert.equal(game.turn, event.turn, match.id + ' turn');
    assert.equal(game.phase, event.phase, match.id + ' phase');
    assert.equal(game.current, event.seat, match.id + ' seat');
    if (event.error) {
      assert.equal(event, match.events.at(-1));
      stop = 'ai-error';
      break;
    }
    const step = { ...event };
    const next = applyStep(runtime, game, step);
    assert.equal(step.rejected, event.rejected, match.id + ' rejection');
    if (next === game) {
      assert.equal(event, match.events.at(-1));
      stop = 'stalled';
      break;
    }
    game = next;
  }
  stop ??= limitReason(match, game, match.events.length);
  assert.deepEqual(result(runtime, game, match, match.events, stop), match.outcome, match.id);
  return match.outcome;
}

function testLimits(runtime) {
  const [job] = schedule(runtime);
  const limit = (limits, extra = {}) => ({ ...job, ...extra, limits: { ...job.limits, ...limits } });
  const stepTimeout = runMatch(runtime, limit({ steps: 1 }));
  assert.equal(stepTimeout.outcome.stop, 'step-limit');
  replayMatch(runtime, stepTimeout);

  const invalid = { ...runtime, ai: { ...runtime.ai, decide: () => ({ type: 'not-a-game-action' }) } };
  const rejected = runMatch(invalid, limit({ turns: 1 }));
  assert.equal(rejected.outcome.rejections, 1);
  assert.equal(rejected.outcome.stop, 'turn-limit');
  replayMatch(runtime, rejected);

  const busy = { ...runtime, ai: { decide: () => ({ type: 'roll' }), apply: game => ({ ...game }) } };
  const capped = runMatch(busy, limit({ turns: 1, actionsPerTurn: 1 }));
  assert.equal(capped.outcome.capHits, 1);
  replayMatch(busy, capped);
}

function stats(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { n: values.length, p50: percentile(.50), p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1) };
}

function count(values) {
  const totals = {};
  for (const value of values) {
    if (value !== null) totals[value] = (totals[value] || 0) + 1;
  }
  return totals;
}

function summarize(matches) {
  const outcomes = matches.map(m => m.outcome);
  const wins = outcomes.filter(o => o.winnerSeat !== null);
  const timing = Object.fromEntries(['easy', 'hard'].map(level => [
    level, stats(matches.flatMap(m => m.events.filter(e => e.decisionUs !== undefined && m.seats[e.seat].level === level).map(e => e.decisionUs)))
  ]));
  return {
    games: matches.length,
    statuses: count(outcomes.map(o => o.status)),
    limitStops: count(outcomes.map(o => o.stop)),
    winsBySeat: count(wins.map(o => o.winnerSeat)),
    winsByTeam: count(wins.map(o => o.winnerTeam)),
    winsByLevel: count(wins.map(o => o.winnerLevel)),
    winsBySide: count(wins.map(o => o.winnerSide)),
    turnsToWin: stats(wins.map(o => o.turns)),
    decisionUs: timing,
    capHits: outcomes.reduce((total, o) => total + o.capHits, 0),
    rejectedActions: outcomes.reduce((total, o) => total + o.rejections, 0)
  };
}

module.exports = { schedule, runMatch, replayMatch, summarize, testLimits, MAPS, PAIRS, MATCHUPS };
