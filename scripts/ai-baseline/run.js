// Reproducible headless benchmark. Run without arguments to check the archived baseline.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');
const { withRuntime } = require('./runtime');
const { captureFixtures, verifyFixtures, MODES } = require('./fixtures');
const { schedule, runMatch, replayMatch, summarize, testLimits, MAPS, PAIRS, MATCHUPS } = require('./matches');

const archived = path.resolve(__dirname, '../../docs/baselines/B03');
const args = process.argv.slice(2);
const workingTree = args.includes('--working-tree');
const redrive = args.includes('--redrive');
const [command = 'verify', ...operands] = args.filter(arg => arg !== '--working-tree' && arg !== '--redrive');
const dir = path.resolve((command === 'replay' ? operands[1] : operands[0]) || archived);
const read = file => fs.readFileSync(path.join(dir, file));
const writeJson = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2) + '\n');

function reportIssues(match) {
  const { outcome: o, id, engineSeed, policySeed } = match;
  if (o.status !== 'won' || o.capHits) {
    const firstRejected = match.events.find(e => e.rejected);
    console.log(JSON.stringify({ id, engineSeed, policySeed, status: o.status, stop: o.stop,
      rejections: o.rejections, firstRejected, capHits: o.capHits }));
  }
}

function capture(runtime) {
  fs.mkdirSync(dir, { recursive: true });
  const { manifest, inputs } = captureFixtures(runtime);
  writeJson('decisions.json', manifest);
  fs.writeFileSync(path.join(dir, 'inputs.json.gz'), gzipSync(JSON.stringify(inputs)));
  const jobs = schedule(runtime);
  const matches = jobs.map((job, i) => {
    const match = runMatch(runtime, job);
    replayMatch(runtime, match);
    reportIssues(match);
    if ((i + 1) % 12 === 0) console.log('Captured ' + (i + 1) + '/' + jobs.length);
    return match;
  });
  fs.writeFileSync(path.join(dir, 'matches.jsonl.gz'), gzipSync(matches.map(m => JSON.stringify(m)).join('\n') + '\n'));
  const byMode = Object.fromEntries(MODES.map(mode => [
    mode, Object.fromEntries(MATCHUPS.map(levels => {
      const matchup = levels.join('-');
      return [matchup, summarize(matches.filter(m => m.mode === mode && m.matchup === matchup))];
    }))
  ]));
  writeJson('report.json', { version: 1, source: runtime.source, node: process.version,
    system: { platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model ?? null },
    matrix: { maps: MAPS, modes: MODES, pairsPerMap: PAIRS, matchups: MATCHUPS, sides: ['AB', 'BA'] },
    limits: jobs[0].limits, decisionFixtures: manifest.length, ...summarize(matches), byMode });
}

function traces() {
  return gunzipSync(read('matches.jsonl.gz')).toString().trimEnd().split('\n').map(line => JSON.parse(line));
}

function verify(runtime) {
  const manifest = JSON.parse(read('decisions.json'));
  assert.equal(manifest.length, 30);
  verifyFixtures(runtime, manifest, JSON.parse(gunzipSync(read('inputs.json.gz'))));
  const stored = JSON.parse(read('report.json'));
  if (!workingTree) assert.deepEqual(runtime.source, stored.source, 'source provenance');
  const matches = traces();
  const jobs = schedule(runtime);
  assert.deepEqual(matches.map(m => m.id), jobs.map(m => m.id), 'benchmark grid');
  for (const match of matches) {
    replayMatch(runtime, match);
    if (redrive) {
      const replayed = runMatch(runtime, match);
      const withoutTime = events => events.map(({ decisionUs, ...e }) => e);
      assert.deepEqual(withoutTime(replayed.events), withoutTime(match.events), match.id + ' decisions');
      assert.deepEqual(replayed.outcome, match.outcome, match.id + ' outcome');
    }
    reportIssues(match);
  }
  const totals = summarize(matches);
  for (const [key, value] of Object.entries(totals)) assert.deepEqual(value, stored[key], key);
  for (const [mode, rows] of Object.entries(stored.byMode)) {
    for (const [matchup, stats] of Object.entries(rows)) {
      assert.deepEqual(summarize(matches.filter(m => m.mode === mode && m.matchup === matchup)), stats, mode + '/' + matchup);
    }
  }
  console.log(`Verified ${manifest.length} decision fixtures and ${matches.length} match replays${redrive ? ' with fresh decisions' : ''}.`);
}

withRuntime(workingTree, runtime => {
  testLimits(runtime);
  if (command === 'capture') {
    if (!operands[0] || workingTree) throw new Error('Use capture <output-dir> with the pinned reference');
    capture(runtime);
  } else if (command === 'verify') {
    verify(runtime);
  } else if (command === 'replay') {
    const match = traces().find(m => m.id === operands[0]);
    if (!match) throw new Error('Unknown match ID: ' + operands[0]);
    console.log(JSON.stringify({ id: match.id, engineSeed: match.engineSeed, policySeed: match.policySeed,
      outcome: replayMatch(runtime, match) }, null, 2));
  } else {
    throw new Error('Use capture <output-dir>, verify [output-dir] [--redrive], or replay <id> [output-dir]');
  }
});
