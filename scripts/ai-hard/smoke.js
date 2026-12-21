// Exploratory pair per mode from B03's schedule, with Hard facing Medium.
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { schedule, runMatch } = require('../ai-baseline/matches');
const AI = require('../../shared/ai');

function summarize(sessions, samples) {
  const decisionTimes = samples.map(s => s.duration).sort((a, b) => a - b);
  const percentile = fraction => decisionTimes[Math.ceil(decisionTimes.length * fraction) - 1] || 0;
  return {
    wins: {
      hard: sessions.filter(run => run.outcome.winnerLevel === 'hard').length,
      medium: sessions.filter(run => run.outcome.winnerLevel === 'medium').length,
      unresolved: sessions.filter(run => run.outcome.winnerLevel === null).length
    },
    hardDecisions: decisionTimes.length,
    hardRejected: sessions.reduce((count, run) => count + run.events.filter(event =>
      event.rejected && run.seats[event.seat].level === 'hard'
    ).length, 0),
    cappedSearches: samples.filter(sample => sample.capped).length,
    maxEngineCalls: Math.max(0, ...samples.map(sample => sample.engineCalls || 0)),
    p95Ms: Number(percentile(0.95).toFixed(2)),
    p99Ms: Number(percentile(0.99).toFixed(2))
  };
}

withRuntime(true, runtime => {
  const jobs = schedule(runtime).filter(job => job.map === 'tiny' && job.pair === 1 && job.matchup === 'hard-easy');
  for (const mode of ['race', '2v2', 'survival']) {
    const samples = [];
    const driver = {
      ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
      ai: {
        decide(state, random) {
          const stats = {};
          const hard = state.players[state.current].aiLevel === 'hard';
          const beginning = performance.now();
          const action = AI.decide(state, { random, experimentalHard: true, stats });
          if (hard) samples.push({ ...stats, duration: performance.now() - beginning });
          return action;
        },
        apply: AI.apply
      }
    };
    const matches = jobs.filter(job => job.mode === mode).map(job => {
      const seats = job.seats.map(seat => seat.level === 'hard' ? seat :
        { ...seat, level: 'medium', player: { ...seat.player, aiLevel: 'medium' } });
      return runMatch(driver, {
        ...job, id: job.id.replace('hard-easy', 'hard-medium'), matchup: 'hard-medium',
        seats, limits: { ...job.limits, turns: 400 }
      });
    });
    console.log(JSON.stringify({ mode, ...summarize(matches, samples), matches: matches.map(run => ({
      id: run.id, engineSeed: run.engineSeed, winner: run.outcome.winnerLevel, turns: run.outcome.turns,
      status: run.outcome.status, stop: run.outcome.stop
    })) }));
  }
});
