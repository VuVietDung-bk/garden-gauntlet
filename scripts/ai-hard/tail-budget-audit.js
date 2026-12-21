// Diagnostic only: distinguish exhausted match budgets from an AI action stall.
// The proposal fixes equal budgets per starting seat (400 turns, 10k transitions).
// It does not alter the acceptance harness or turn a known seed into a holdout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { withRuntime, hashState } = require('../ai-baseline/runtime');
const { runMatch } = require('../ai-baseline/matches');
const { job } = require('./benchmark');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const AI = require('../../shared/ai');

function extend(task, frozen) {
  const old = task.policy === 'control' ? loadReplayRules({ schema: 1,
    rules: frozen.source.rules, hard: frozen.source.hard }, { preferArchive: true }).AI : null;
  return withRuntime(true, runtime => {
    const { D } = runtime;
    const setup = job(D, { suite: task.suite, mode: 'race', index: task.index, map: task.map, size: 4 }, task.swapped);
    assert.equal(setup.id, task.original.id);
    setup.limits = { ...setup.limits, turns: 400 * setup.size, steps: 10000 * setup.size };
    let transitions = 0, prefix;
    const samples = [];
    const snapshot = state => ({ turn: state.turn, phase: state.phase,
      players: state.players.map(p => ({ id: p.id, level: p.aiLevel, tile: p.tile, laps: p.laps,
        checkpoint: p.lastCheckpoint, checkpoints: Object.keys(p.cpVisited).filter(key => p.cpVisited[key]).length,
        hp: p.hp, maxHp: p.maxHp, gold: p.gold })) });
    const result = runMatch({ ...runtime, toRuntimeLevel: level => level, baselineHash: hashState,
      ai: { decide: (state, random) => (old || AI).decide(state, { random, experimentalHard: true }), apply: AI.apply },
      onTransition(before, after) {
        transitions++;
        if (after.turn > before.turn && after.turn % 100 === 0) samples.push(snapshot(after));
        if (before.turn === 800 && after.turn === 801) {
          assert.equal(transitions, task.original.steps, 'The 800-turn prefix differs from the recorded match');
          const totals = Object.fromEntries(['hard', 'medium'].map(level => [level, {
            hp: after.players.filter(p => p.aiLevel === level).reduce((n, p) => n + Math.max(0, p.hp), 0),
            gold: after.players.filter(p => p.aiLevel === level).reduce((n, p) => n + p.gold, 0),
            laps: after.players.filter(p => p.aiLevel === level).reduce((n, p) => n + p.laps, 0),
            forts: after.fortresses.filter(f => after.players[f.owner].aiLevel === level).length
          }]));
          if (task.original.metrics) for (const level of ['hard', 'medium']) for (const key of ['hp', 'gold', 'laps', 'forts']) {
            assert.equal(totals[level][key], task.original.metrics[level][key], task.original.id + ' prefix ' + level + '/' + key);
          }
          if (task.original.finalHash) assert.equal(hashState(after), task.original.finalHash);
          prefix = { ...snapshot(after), transitions, hash: hashState(after), totals };
        }
      }
    }, setup);
    assert.ok(prefix, 'The original 800-turn timeout must reproduce before extending it');
    return { policy: task.policy, id: setup.id, seed: setup.engineSeed, source: runtime.source.files,
      limits: setup.limits, prefix, samples, outcome: result.outcome };
  });
}

async function main() {
  const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
  const frozen = JSON.parse(fs.readFileSync('docs/ai/hard/strategy-map-freeze.json', 'utf8'));
  const candidate = archiveRules();
  assert.deepEqual(candidate.rules, frozen.source.rules);
  const tasks = [];
  for (const [policy, file] of [['control', 'launcher-policy-control-ffa-530.json'], ['candidate', 'launcher-policy-ffa-530.json']]) {
    const report = JSON.parse(fs.readFileSync('docs/ai/hard/' + file, 'utf8'));
    for (const row of report.rows) for (const match of row.matches) if (!match.winner) {
      tasks.push({ policy, suite: 'holdout', index: Number(match.id.split('-')[3]) - 1,
        swapped: match.id.endsWith('-BA'), map: row.map, original: match });
    }
  }
  const work = JSON.parse(fs.readFileSync('docs/ai/hard/full-ward-launcher-394.json', 'utf8'));
  for (const row of work.rows) if (!row.outcome.winnerLevel) tasks.push({ policy: 'candidate', suite: 'work', index: 394,
    swapped: row.id.endsWith('-BA'), map: row.map, original: { id: row.id, steps: row.outcome.steps, finalHash: row.outcome.finalHash } });
  const manifest = { kind: 'Registered diagnostic: equal budgets per starting seat, not strength acceptance',
    turnsPerSeat: 400, stepsPerSeat: 10000, frozen, candidate,
    auditHash: hashState(fs.readFileSync(__filename, 'utf8')), tasks };
  const journal = flags.journal, results = new Map();
  if (journal && fs.existsSync(journal)) {
    const bytes = fs.readFileSync(journal), end = bytes.lastIndexOf(10) + 1;
    const [header, ...rows] = bytes.subarray(0, end - 1).toString().split('\n').map(JSON.parse);
    assert.deepEqual(header, manifest);
    for (const row of rows) results.set(row.index, row.result);
    if (end < bytes.length) fs.truncateSync(journal, end);
  } else if (journal) fs.writeFileSync(journal, JSON.stringify(manifest) + '\n', { flag: 'wx' });
  const pending = tasks.map((task, index) => ({ task, index })).filter(row => !results.has(row.index));
  const workers = Number(flags.workers || 4);
  assert.ok(Number.isInteger(workers) && workers > 0);
  const batches = Array.from({ length: Math.min(workers, pending.length) }, () => []);
  pending.forEach((row, i) => batches[i % batches.length].push(row));
  await Promise.all(batches.map(batch => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { batch, frozen } });
    worker.on('message', row => {
      results.set(row.index, row.result);
      if (journal) fs.appendFileSync(journal, JSON.stringify(row) + '\n');
    });
    worker.on('error', reject);
    worker.on('exit', code => code ? reject(new Error('Budget audit worker exited ' + code)) : resolve());
  })));
  assert.equal(results.size, tasks.length);
  const rows = tasks.map((_, i) => results.get(i));
  const result = { ...manifest, rows };
  if (flags.output) fs.writeFileSync(flags.output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(rows.map(r => ({ policy: r.policy, id: r.id, outcome: r.outcome })), null, 2));
}

if (!isMainThread) for (const { task, index } of workerData.batch) parentPort.postMessage({ index, result: extend(task, workerData.frozen) });
else if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
