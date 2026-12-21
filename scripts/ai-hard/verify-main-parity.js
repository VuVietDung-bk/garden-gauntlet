// Compare every Hard decision outside Race FFA with the accepted archived policy.
// This is regression evidence on already-read seeds, never a new strength holdout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { makeJobs, job } = require('./benchmark');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const AI = require('../../shared/ai');

function verify(batch, frozen, expected, emit) {
  const current = archiveRules();
  assert.deepEqual(current.rules, frozen.source.rules, 'Game rules or Medium changed; parity-only acceptance is not sufficient');
  const baseline = loadReplayRules({ schema: 1, rules: frozen.source.rules, hard: frozen.source.hard }, { preferArchive: true });
  withRuntime(true, runtime => {
    const { D } = runtime;
    D.MAPS['hard-negative'] = require('../../shared/maps').buildMap({ ...require('../ui-fixtures/custom-negative.json'), id: 'hard-negative' });
    for (const pair of batch) {
      const matches = [false, true].map(swap => {
        const setup = job(D, pair, swap);
        let hardDecisions = 0;
        const run = runMatch({ ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
          ai: {
            decide(state, random) {
              if (state.players[state.current].aiLevel !== 'hard') return AI.decide(state, { random });
              const originalStats = {}, currentStats = {};
              const action = baseline.AI.decide(state, { experimentalHard: true, stats: originalStats });
              const candidate = AI.decide(state, { experimentalHard: true, stats: currentStats });
              assert.deepEqual(candidate, action, setup.id + ' differs at turn ' + state.turn + '/' + state.phase);
              assert.equal(currentStats.engineCalls, originalStats.engineCalls, 'Search budget changed outside Race FFA');
              hardDecisions++;
              return candidate;
            }, apply: AI.apply
          }
        }, setup);
        const old = expected[setup.id];
        assert.ok(old, 'Missing accepted result ' + setup.id);
        assert.deepEqual([run.outcome.winnerLevel, run.outcome.turns, run.outcome.steps, run.outcome.status],
          [old.winner, old.turns, old.steps, old.status], setup.id + ' does not reproduce the accepted match');
        assert.equal(run.outcome.rejections, 0);
        return { id: setup.id, seed: setup.engineSeed, hardDecisions,
          winner: run.outcome.winnerLevel, turns: run.outcome.turns, steps: run.outcome.steps, finalHash: run.outcome.finalHash };
      });
      emit({ order: pair.order, matches });
    }
  });
}

async function main() {
  const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
  const frozen = JSON.parse(fs.readFileSync(flags.freeze || 'docs/ai/hard/strategy-map-freeze.json', 'utf8'));
  const acceptedText = fs.readFileSync(flags.accepted || 'docs/ai/hard/strategy-map-holdout-430.json', 'utf8');
  const accepted = JSON.parse(acceptedText);
  const current = archiveRules();
  assert.deepEqual(current.rules, frozen.source.rules);
  const expected = Object.fromEntries(accepted.rows.filter(row => row.mode !== 'race' || row.size === 2)
    .flatMap(row => row.matches).map(match => [match.id, match]));
  const jobs = [...makeJobs(frozen.suite, 'full', Object.keys(frozen.maps), frozen.pairs, 0, frozen.offset, frozen.maps),
    ...makeJobs(frozen.suite, 'full', ['survival'], 0, frozen.ffaPairs, frozen.offset, frozen.maps)]
    .map((pair, order) => ({ ...pair, order }));
  const manifest = { kind: 'Exact decision parity outside Race FFA on already-read acceptance seeds',
    frozen, candidate: current, acceptedHash: hashState(acceptedText), verifierHash: hashState(fs.readFileSync(__filename, 'utf8')) };
  const rows = new Map(), journal = flags.journal;
  if (journal && fs.existsSync(journal)) {
    const bytes = fs.readFileSync(journal), end = bytes.lastIndexOf(10) + 1;
    assert.ok(end > 0);
    const [header, ...complete] = bytes.subarray(0, end - 1).toString().split('\n').map(JSON.parse);
    assert.deepEqual(header, manifest, 'Parity journal belongs to different sources');
    for (const row of complete) { assert.ok(!rows.has(row.order)); rows.set(row.order, row); }
    if (end < bytes.length) fs.truncateSync(journal, end);
  } else if (journal) fs.writeFileSync(journal, JSON.stringify(manifest) + '\n', { flag: 'wx' });
  const workers = Number(flags.workers || 6);
  assert.ok(Number.isInteger(workers) && workers > 0);
  const pending = jobs.filter(pair => !rows.has(pair.order));
  const bins = Array.from({ length: Math.min(workers, pending.length) }, () => ({ load: 0, jobs: [] }));
  const cost = pair => ({ tiny: 1, small: 3, medium: 6, large: 20, 'hard-negative': 2 }[pair.map]) * pair.size / 2;
  for (const pair of pending.sort((a, b) => cost(b) - cost(a))) {
    const bin = bins.reduce((a, b) => a.load < b.load ? a : b);
    bin.jobs.push(pair); bin.load += cost(pair);
  }
  await Promise.all(bins.map(bin => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { batch: bin.jobs, frozen, expected } });
    worker.on('message', row => {
      assert.ok(!rows.has(row.order));
      rows.set(row.order, row);
      if (journal) fs.appendFileSync(journal, JSON.stringify(row) + '\n');
    });
    worker.on('error', reject);
    worker.on('exit', code => code ? reject(new Error('Parity worker exited ' + code)) : resolve());
  })));
  assert.equal(rows.size, jobs.length);
  const matches = jobs.flatMap(pair => rows.get(pair.order).matches);
  const result = { ...manifest, verifiedMatches: matches.length,
    verifiedHardDecisions: matches.reduce((n, row) => n + row.hardDecisions, 0),
    byMode: Object.fromEntries(Object.keys(frozen.maps).map(mode => [mode,
      matches.filter(match => match.id.split('-')[1] === mode).length])), matches };
  if (flags.output) fs.writeFileSync(flags.output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ verifiedMatches: result.verifiedMatches, verifiedHardDecisions: result.verifiedHardDecisions, byMode: result.byMode }));
}

if (!isMainThread) verify(workerData.batch, workerData.frozen, workerData.expected, row => parentPort.postMessage(row));
else if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
