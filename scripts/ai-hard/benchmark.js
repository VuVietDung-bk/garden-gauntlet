// Paired Hard–Medium benchmark. Work and holdout use disjoint seed ranges.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { withRuntime, randomStream, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const AI = require('../../shared/ai');
const { collectActionMetrics } = require('./action-metrics');
const { gzipSync } = require('node:zlib');
const path = require('node:path');
const Protocol = require('./evaluation-protocol');
const { createAudit } = require('./abnormal-audit');
const custom = require('../ui-fixtures/custom-negative.json');

const modes = ['race', '2v2', 'survival'];
const maps = ['tiny', 'small', 'medium', 'large', 'hard-negative'];
// The user excludes short Tiny/Small races from the strength acceptance matrix.
const strategyMaps = ['medium', 'large', 'hard-negative'];
const policies = ['full', 'movement', 'action', 'medium'];
const limits = { turns: 800, steps: 20000, actionsPerTurn: 40 };
const perSeatLimits = { turns: 400, steps: 10000, actionsPerTurn: 40 };
const thresholds = { pairsPerMode: 100, fractionHard: 0.7, intervalLowerBound: 0.5 };
function incomeLimitForMap(D, incomePolicy, map) {
  assert(incomePolicy === undefined || ['none', '300', '400', 'map'].includes(incomePolicy));
  return incomePolicy === undefined ? undefined : incomePolicy === 'none' ? 0
    : incomePolicy === 'map' ? Math.max(300, Math.min(400, Math.round(D.MAPS[map].plots.length * 0.5 / 10) * 10))
      : Number(incomePolicy);
}
function job(D, { suite, mode, index, map, size, targetLaps, budget = 'legacy', incomePolicy }, swap) {
  const incomeLimit = incomeLimitForMap(D, incomePolicy, map);
  const seedBase = suite === 'work' ? 20000000 : 30000000;
  const group = mode === '2v2' ? 0 : size === 4 ? 1 : 0;
  const engineSeed = seedBase + modes.indexOf(mode) * 1000000 + group * 100000 + index * 13;
  const policySeed = engineSeed + 45000000;
  const order = size === 4 ? (swap ? ['medium', 'hard', 'hard', 'medium'] : ['hard', 'medium', 'medium', 'hard'])
    : swap ? ['medium', 'hard'] : ['hard', 'medium'];
  const members = { hard: 0, medium: 0 };
  const seats = order.map((level, seat) => {
    const member = members[level]++;
    const side = level === 'hard' ? 'H' : 'M';
    return { seat, side, level, aiSeed: policySeed + (level === 'hard' ? 0 : 4) + member,
      team: mode === '2v2' ? ([0, 3].includes(seat) ? 0 : 1) : null,
      player: { ...D.PLAYERS[seat], name: side + (member + 1), kind: 'ai', aiLevel: level } };
  });
  return { id: [suite, mode, size, index + 1, swap ? 'BA' : 'AB'].join('-'), mode, map, swapped: swap, size,
    seats, engineSeed, policySeed, matchup: 'hard-medium', targetLaps: targetLaps ?? D.CONFIG.defaultTargetLaps,
    limits: budget === 'per-seat' ? { turns: perSeatLimits.turns * size,
      steps: perSeatLimits.steps * size, actionsPerTurn: perSeatLimits.actionsPerTurn } : limits,
    config: { gameMode: mode, seed: engineSeed,
      ...(incomeLimit === undefined ? {} : { aiHardIncomeLimit: incomeLimit }) } };
}

function scorePair(matches) {
  if (matches.some(match => !match.winner)) return null;
  return matches.filter(match => match.winner === 'hard').length / matches.length;
}

function pairedInterval(scores) {
  if (scores.length < 2) return null;
  const rng = randomStream(1333001);
  const outcomes = [];
  for (let row = 0; row < 3000; row++) {
    let sum = 0;
    for (let j = 0; j < scores.length; j++) sum += scores[Math.floor(rng() * scores.length)];
    outcomes.push(sum / scores.length);
  }
  outcomes.sort((a, b) => a - b);
  return [outcomes[74], outcomes[2924]];
}

function summarize(pairRows) {
  const matches = pairRows.flatMap(pair => pair.matches);
  const valid = pairRows.map(pair => scorePair(pair.matches)).filter(score => score !== null);
  const wins = {
    hard: matches.filter(match => match.winner === 'hard').length,
    medium: matches.filter(match => match.winner === 'medium').length
  };
  return {
    wins, unresolved: matches.length - wins.hard - wins.medium, completePairs: valid.length,
    fractionHard: valid.length ? valid.reduce((sum, score) => sum + score, 0) / valid.length : null,
    interval95: pairedInterval(valid),
    hardRejections: matches.reduce((sum, match) => sum + match.hardRejections, 0),
    mediumRejections: matches.reduce((sum, match) => sum + match.mediumRejections, 0),
    invalidMineTargets: matches.reduce((sum, match) => sum + match.invalidMineTargets, 0),
    turnCaps: matches.reduce((sum, match) => sum + match.turnCaps, 0),
    decisionCaps: matches.reduce((sum, match) => sum + match.decisionCaps, 0),
    byWinningSeat: matches.reduce((counts, match) => {
      if (match.winner === null) return counts;
      const tally = counts[match.winnerSeat] ??= { hard: 0, medium: 0 };
      tally[match.winner]++;
      return counts;
    }, {})
  };
}

function evaluate(pairs, onPair) {
  withRuntime(true, runtime => {
    const { D, E } = runtime;
    D.MAPS['hard-negative'] = require('../../shared/maps').buildMap({ ...custom, id: 'hard-negative' });
    for (const pair of pairs) {
      const matches = [false, true].map(swap => {
        const setup = job(D, pair, swap);
        const window = pair.protocol === Protocol.VERSION || pair.observationProtocol === Protocol.VERSION
          ? Protocol.durationWindow(D, setup.map, setup.size, setup.targetLaps) : null;
        const chance = pair.protocol === Protocol.VERSION ? Protocol.chanceController(E, setup) : null;
        const observations = window ? createAudit(E, D, window) : null;
        let decisionCaps = 0;
        let invalidMineTargets = 0;
        const tactics = pair.audit ? { hard: {}, medium: {} } : undefined;
        const metrics = Object.fromEntries(['hard', 'medium'].map(level => [level, {
          knockouts: 0, builds: {}, itemsUsed: {}, itemsBought: {}, snipes: 0, hp: 0, gold: 0, forts: 0, laps: 0
        }]));
        let lastDecisionStats;
        const driver = {
          ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
          E: chance ? { ...E, advanceMove: chance.advanceMove } : E,
          onTransition(before, after, event) {
            if (tactics) collectActionMetrics(E, before, after, event, tactics);
            before.players.forEach((player, id) => {
              const next = after.players[id];
              if (next.maxHp > player.maxHp || player.alive && !next.alive) metrics[player.aiLevel].knockouts++;
            });
            if (!event.action || event.rejected) return;
            if (tactics && before.players[before.current].aiLevel === 'hard' && lastDecisionStats) {
              const counts = tactics.hard;
              for (const [prefix, value] of [['shop.fallback.', lastDecisionStats.fallbackShop],
                ['ordnance.fallback.', lastDecisionStats.fallbackOrdnance],
                ['plan.mineDenial.build.', lastDecisionStats.mineDenial?.typeId]]) {
                if (value) counts[prefix + value] = (counts[prefix + value] || 0) + 1;
              }
            }
            const stats = metrics[before.players[before.current].aiLevel];
            const { type, typeId, itemId, target } = event.action;
            if (type === 'build') stats.builds[typeId] = (stats.builds[typeId] || 0) + 1;
            if (type === 'useItem') stats.itemsUsed[itemId] = (stats.itemsUsed[itemId] || 0) + 1;
            if (type === 'useItem' && itemId === 'mine') {
              const atTarget = cell => cell.x === target?.x && cell.y === target?.y;
              const valid = before.map.tiles.some(atTarget) ||
                before.map.plots.some(atTarget) && !before.fortresses.some(atTarget);
              if (!valid) invalidMineTargets++;
            }
            if (type === 'buyItem') stats.itemsBought[itemId] = (stats.itemsBought[itemId] || 0) + 1;
            if (type === 'fireSniper') stats.snipes++;
          },
          onComplete(game) {
            for (const player of game.players) {
              const stats = metrics[player.aiLevel];
              stats.hp += Math.max(0, player.hp);
              stats.gold += player.gold;
              stats.laps += player.laps;
            }
            for (const fort of game.fortresses) metrics[game.players[fort.owner].aiLevel].forts++;
          },
          ai: {
            decide(state, random) {
              const stats = {};
              const experimentalHard = pair.policy === 'full' ||
                pair.policy === 'action' && state.phase === 'action' ||
                pair.policy === 'movement' && state.phase !== 'action';
              const action = AI.decide(state, { random, experimentalHard, stats });
              lastDecisionStats = stats;
              if (tactics && state.players[state.current].aiLevel === 'hard') {
                const counts = tactics.hard, key = 'decisions.' + state.phase;
                counts[key] = (counts[key] || 0) + 1;
                counts['engine.calls'] = (counts['engine.calls'] || 0) + (stats.engineCalls || 0);
              }
              observations?.observe(state, action);
              decisionCaps += Number(!!stats.capped);
              if (tactics && stats.ordnancePurchase) {
                const items = tactics[state.players[state.current].aiLevel];
                const key = 'ordnance.purchase.' + stats.ordnancePurchase;
                items[key] = (items[key] || 0) + 1;
              }
              return action;
            },
            apply: chance ? (state, action) => chance.apply(state, action, AI.apply) : AI.apply
          }
        };
        const run = runMatch(driver, setup);
        const audit = observations?.result();
        let observationFile;
        if (audit?.samples.length && pair.observationsDir) {
          fs.mkdirSync(pair.observationsDir, { recursive: true });
          observationFile = path.join(pair.observationsDir, setup.id + '.json.gz');
          fs.writeFileSync(observationFile, gzipSync(JSON.stringify({ protocol: pair.protocol,
            setup, source: runtime.source.files, ...audit })));
        }
        const hardRejections = run.events.filter(event => event.rejected && run.seats[event.seat].level === 'hard').length;
        return { id: run.id, seed: run.engineSeed, policySeed: run.policySeed, winner: run.outcome.winnerLevel,
          winnerSeat: run.outcome.winnerSeat, turns: run.outcome.turns, steps: run.outcome.steps,
          status: run.outcome.status, stop: run.outcome.stop,
          economyLimit: setup.config.aiHardIncomeLimit ?? 400,
          hardRejections, decisionCaps, invalidMineTargets,
          mediumRejections: run.outcome.rejections - hardRejections, turnCaps: run.outcome.capHits, metrics, tactics,
          ...(window ? { duration: { window, classification: Protocol.classify(run.outcome.turns, window),
            normalizedFourSeatMediumTurns: run.outcome.turns * 4 / setup.size / window.mapScale },
            ...(chance ? { chance: chance.summary() } : {}), observations: { ...audit,
              samples: audit.samples.map(({ state, ...sample }) => sample), observationFile } } : {}) };
      });
      onPair({ ...pair, matches });
    }
  });
}

function makeJobs(suite, policy, chosenModes, pairs, ffaPairs, offset, mapChoices = maps, targetLaps, budget, sampledPairs) {
  const jobs = [];
  if (sampledPairs) {
    assert.ok(Array.isArray(sampledPairs), 'Sampled pairs must be an array');
    const indices = new Set();
    for (const entry of sampledPairs) {
      assert.ok(chosenModes.includes(entry.mode), 'Unexpected sampled mode');
      assert.ok(entry.size === 2 && entry.mode !== '2v2' || entry.size === 4, 'Invalid sampled seat count');
      assert.ok(Number.isInteger(entry.index) && entry.index >= 0 && entry.index <= 100000000, 'Invalid sampled index');
      assert.ok(!indices.has(entry.index), 'Duplicate sampled seed index'); indices.add(entry.index);
      const selectedMaps = Array.isArray(mapChoices) ? mapChoices : mapChoices[entry.mode];
      assert.ok(selectedMaps.includes(entry.map), 'Unexpected sampled map');
      jobs.push({ suite, policy, mode: entry.mode, size: entry.size, index: entry.index, map: entry.map,
        ...(targetLaps === undefined ? {} : { targetLaps }), ...(budget === undefined ? {} : { budget }) });
    }
    for (const mode of chosenModes) for (const [size, count] of mode === '2v2' ? [[4, pairs]] : [[2, pairs], [4, ffaPairs]])
      assert.equal(jobs.filter(j => j.mode === mode && j.size === size).length, count, 'Sample count differs from planned group');
    return jobs;
  }
  for (const mode of chosenModes) {
    const selectedMaps = Array.isArray(mapChoices) ? mapChoices : mapChoices[mode];
    const groups = mode === '2v2' ? [[4, pairs]] : [[2, pairs], [4, ffaPairs]];
    for (const [size, count] of groups) {
      for (let step = 0; step < count; step++) {
        const index = offset + step;
        jobs.push({ suite, policy, mode, size, index, map: selectedMaps[index % selectedMaps.length],
          ...(targetLaps === undefined ? {} : { targetLaps }), ...(budget === undefined ? {} : { budget }) });
      }
    }
  }
  return jobs;
}

function scheduleJobs(jobs, workers) {
  const mapCost = { tiny: 1, small: 3, medium: 6, large: 20, 'hard-negative': 2 };
  const bins = Array.from({ length: Math.min(jobs.length, workers) }, () => ({ load: 0, jobs: [] }));
  // Consecutive jobs cycle maps. A round-robin batch with five workers assigns
  // every Large pair to the same worker, even when the others finish early.
  const cost = job => mapCost[job.map] * (job.size / 2);
  const longestFirst = [...jobs].sort((a, b) => cost(b) - cost(a));
  for (const job of longestFirst) {
    const bin = bins.reduce((less, next) => next.load < less.load ? next : less);
    bin.jobs.push(job);
    bin.load += cost(job);
  }
  return bins.map(bin => bin.jobs);
}

function execute(batch, onPair) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: batch });
    let failure;
    worker.on('message', row => {
      if (failure) return;
      try {
        onPair(row);
      } catch (error) {
        failure = error;
        worker.terminate();
      }
    });
    worker.once('error', reject);
    worker.once('exit', code => {
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error('Benchmark worker exited with code ' + code));
      else resolve();
    });
  });
}

function benchmarkSource() {
  return withRuntime(true, ({ source }) => ({
    rules: source.files,
    harness: hashState([__filename, require.resolve('./action-metrics'), require.resolve('../ai-baseline/matches'),
      require.resolve('../ai-baseline/runtime'), require.resolve('../ui-fixtures/custom-negative.json'),
      require.resolve('./evaluation-protocol'), require.resolve('./abnormal-audit')]
      .map(file => fs.readFileSync(file, 'utf8')))
  }));
}

function restoreJournal(file, manifest, record) {
  try {
    fs.writeFileSync(file, JSON.stringify(manifest) + '\n', { flag: 'wx' });
    return;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const contents = fs.readFileSync(file);
  const complete = contents.lastIndexOf(10) + 1;
  assert(complete > 0, 'Missing benchmark journal header');
  const [header, ...rows] = contents.subarray(0, complete - 1).toString('utf8').split('\n');
  assert.deepEqual(JSON.parse(header), manifest, 'Benchmark journal belongs to different settings or sources');
  for (const row of rows) record(JSON.parse(row));
  if (complete < contents.length) fs.truncateSync(file, complete);
}

async function main() {
  const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
  const pairs = Number(flags.pairs ?? 5);
  const ffaPairs = Number(flags['ffa-pairs'] ?? 0);
  const offset = Number(flags.offset ?? 0);
  const suite = flags.suite ?? 'work';
  const policy = flags.policy ?? 'full';
  const incomePolicy = flags.income ?? '400';
  const workers = Number(flags.workers ?? 1);
  const chosenModes = flags.modes ? [...new Set(flags.modes.split(','))] : modes;
  const selectedMaps = flags.maps ? [...new Set(flags.maps.split(','))] : null;
  const protocol = flags.protocol || Protocol.VERSION;
  const observationProtocol = flags['duration-window'];
  assert.ok(observationProtocol === undefined || observationProtocol === Protocol.VERSION, 'Unknown duration observation protocol');
  const mapChoices = Object.fromEntries(chosenModes.map(mode =>
    [mode, selectedMaps || (protocol === Protocol.VERSION ? Protocol.MAPS : mode === 'survival' ? maps : strategyMaps)]));
  const targetLaps = flags.laps === undefined ? undefined : Number(flags.laps);
  const budget = flags.budget || 'per-seat';
  assert(Number.isInteger(pairs) && pairs >= 0 && (pairs > 0 || ffaPairs > 0), 'At least one main or FFA pair is required');
  assert(Number.isInteger(ffaPairs) && ffaPairs >= 0);
  assert(Number.isInteger(offset) && offset >= 0);
  assert(Number.isInteger(workers) && workers > 0);
  assert(['work', 'holdout'].includes(suite));
  assert(policies.includes(policy), 'Unknown benchmark policy');
  assert(['none', '300', '400', 'map'].includes(incomePolicy), 'Income policy must be none, 300, 400 or map');
  assert(chosenModes.every(mode => modes.includes(mode)), 'Unknown benchmark mode');
  assert(pairs > 0 || chosenModes.some(mode => mode !== '2v2'), '2v2 has no separate FFA group');
  assert(Object.values(mapChoices).every(list => list.length && list.every(map => maps.includes(map))), 'Unknown benchmark map');
  assert(targetLaps === undefined || Number.isInteger(targetLaps) && targetLaps > 0, '--laps must be a positive integer');
  assert(['per-seat', 'legacy'].includes(budget), 'Unknown match budget');
  assert(['legacy', Protocol.VERSION].includes(protocol), 'Unknown evaluation protocol');
  if (protocol === Protocol.VERSION || observationProtocol === Protocol.VERSION) {
    assert(Object.values(mapChoices).every(list => list.every(map => Protocol.MAPS.includes(map))), 'Human-window evaluation uses roomy built-in Medium/Large only');
    assert(targetLaps === undefined || targetLaps === 2, 'Human-window reference uses two laps');
  }

  const source = benchmarkSource();
  const audit = Object.hasOwn(flags, 'audit');
  const sampled = flags['sample-list'] ? JSON.parse(fs.readFileSync(flags['sample-list'], 'utf8')) : null;
  if (sampled) assert.equal(sampled.schema, 1, 'Unknown sample-list schema');
  const manifest = { source, suite, policy, offset, pairs, ffaPairs, modes: chosenModes, maps: mapChoices, budget,
    ...(targetLaps === undefined ? {} : { targetLaps }), audit, protocol, incomePolicy,
    ...(observationProtocol ? { observationProtocol } : {}),
    ...(sampled ? { sampleList: { file: flags['sample-list'], digest: hashState(sampled), pairs: sampled.pairs } } : {}),
    ...(protocol === Protocol.VERSION || observationProtocol === Protocol.VERSION ? { reference: Protocol.REFERENCE, observationsDir: flags['observations-dir'] || null } : {}) };
  const jobs = makeJobs(suite, policy, chosenModes, pairs, ffaPairs, offset, mapChoices, targetLaps, budget, sampled?.pairs)
    .map((entry, order) => ({ ...entry, order, audit, protocol, incomePolicy,
      ...(observationProtocol ? { observationProtocol } : {}),
      ...(flags['observations-dir'] ? { observationsDir: flags['observations-dir'] } : {}) }));
  const journal = flags.journal;
  const results = new Map();
  function record({ matches, ...entry }, persist = false) {
    assert.deepEqual(entry, jobs[entry.order], 'Unexpected benchmark pair');
    assert(Array.isArray(matches) && matches.length === 2 && !results.has(entry.order), 'Incomplete or duplicate benchmark pair');
    if (persist && journal) fs.appendFileSync(journal, JSON.stringify({ ...entry, matches }) + '\n');
    results.set(entry.order, matches);
  }
  if (journal) restoreJournal(journal, manifest, record);
  const remaining = jobs.filter(entry => !results.has(entry.order));
  const jobsPerWorker = scheduleJobs(remaining, workers);
  const onPair = row => record(row, true);
  if (jobsPerWorker.length === 1) evaluate(jobsPerWorker[0], onPair);
  else await Promise.all(jobsPerWorker.map(batch => execute(batch, onPair)));
  assert.equal(results.size, jobs.length, 'Missing benchmark pairs');
  const rows = jobs.map(({ order, mode, map, size }) => ({ mode, map, size, matches: results.get(order) }));

  const modesReport = Object.fromEntries(chosenModes.map(mode => {
    const normal = rows.filter(row => row.mode === mode && row.size === (mode === '2v2' ? 4 : 2));
    const extras = rows.filter(row => row.mode === mode && row.size === 4 && mode !== '2v2');
    return [mode, { ...summarize(normal), byMap: Object.fromEntries(mapChoices[mode].map(map =>
      [map, summarize(normal.filter(row => row.map === map))]
    )), ffa: extras.length ? summarize(extras) : null }];
  }));
  const qualifying = Object.fromEntries(chosenModes.map(mode => {
    const report = modesReport[mode];
    const valid = sample => sample.unresolved === 0 && sample.hardRejections === 0 &&
      sample.mediumRejections === 0 && sample.invalidMineTargets === 0;
    const enough = suite === 'holdout' && policy === 'full' &&
      report.completePairs >= thresholds.pairsPerMode && (mode === '2v2' || ffaPairs > 0);
    const outcomes = valid(report);
    const strength = report.fractionHard >= thresholds.fractionHard && report.interval95?.[0] > thresholds.intervalLowerBound;
    const extraOutcomes = !report.ffa || valid(report.ffa);
    // New protocol needs the independent duration and late-game review gates below.
    return [mode, { enough, outcomes, strength, extraOutcomes,
      passed: protocol === 'legacy' && !observationProtocol && enough && outcomes && strength && extraOutcomes }];
  }));
  const durationReport = protocol === Protocol.VERSION || observationProtocol === Protocol.VERSION ? Object.fromEntries(chosenModes.map(mode => {
    const groups = [...new Set(rows.filter(row => row.mode === mode).map(row => row.size))];
    return [mode, Object.fromEntries(groups.map(size => {
      const matches = rows.filter(row => row.mode === mode && row.size === size).flatMap(row => row.matches);
      const accepted = matches.filter(m => m.duration.classification === 'accepted');
      const totals = Object.fromEntries(['short', 'accepted', 'long'].map(kind => [kind,
        matches.filter(m => m.duration.classification === kind).length]));
      const times = matches.map(m => m.duration.normalizedFourSeatMediumTurns).sort((a, b) => a - b);
      return [size, { games: matches.length, counts: totals, acceptedHardWins: accepted.filter(m => m.winner === 'hard').length,
        acceptedMediumWins: accepted.filter(m => m.winner === 'medium').length,
        acceptedWinRate: accepted.length ? accepted.filter(m => m.winner === 'hard').length / accepted.length : null,
        // Fixed denominator prevents hiding losses by pushing them outside the window.
        acceptedHardWinsPerScheduledGame: accepted.filter(m => m.winner === 'hard').length / matches.length,
        normalizedDuration: { p50: times[Math.ceil(times.length * .5) - 1], p95: times[Math.ceil(times.length * .95) - 1] },
        alerts: matches.reduce((n, m) => n + m.observations.samples.length, 0),
        reviewRequired: true }];
    }))];
  })) : undefined;
  console.log(JSON.stringify({ ...manifest, workers: jobsPerWorker.length,
    limits: budget === 'per-seat' ? { turnsPerSeat: perSeatLimits.turns, stepsPerSeat: perSeatLimits.steps,
      actionsPerTurn: perSeatLimits.actionsPerTurn } : limits, thresholds,
    modes: modesReport, qualifying, durationReport, rows }, null, 2));
}

module.exports = { job, makeJobs, incomeLimitForMap, benchmarkSource };

if (require.main === module && isMainThread) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
else if (require.main === module) evaluate(workerData, row => parentPort.postMessage(row));
