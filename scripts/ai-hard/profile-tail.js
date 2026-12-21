// Actual dense boards from the observation batch, not the old 80-plant fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const E = require('../../shared/engine');
const { archiveRules } = require('./replay-rules');
const { measure } = require('./profile');
const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));

async function main() {
  const directory = flags.inputs || 'docs/ai/hard/observations-before';
  const selected = new Map();
  if (flags['rooms-input']) {
    const data = JSON.parse(gunzipSync(fs.readFileSync(flags['rooms-input'])));
    assert.equal(data.rooms.length, 4);
    for (const room of data.rooms) {
      assert.ok(['medium', 'large'].includes(room.state.map.id));
      selected.set(room.name, { state: room.state, match: room.origin, turn: room.state.turn,
        seat: room.state.current });
    }
  }
  for (const file of flags['rooms-input'] ? [] : fs.readdirSync(directory).filter(f => f.endsWith('.json.gz'))) {
    const data = JSON.parse(gunzipSync(fs.readFileSync(path.join(directory, file))));
    for (const sample of data.samples) {
      const state = sample.state;
      const key = [state.map.id, state.gameMode, state.players.length,
        E.hasEffect(state.players[state.current], 'buildlock') ? 'frost' : 'unblocked'].join('-');
      if (state.fortresses.length < 480) continue;
      if (!selected.has(key) || selected.get(key).state.fortresses.length < state.fortresses.length)
        selected.set(key, { state, match: data.setup.id, turn: state.turn, seat: state.current });
    }
  }
  assert.ok(selected.size >= 3, 'Need real dense positions across modes/maps');
  const inputs = Object.fromEntries([...selected].map(([key, data]) => [key, { action: data.state }]));
  const repeats = Number(flags.samples || 60);
  const cold = {}, node = {};
  for (const [key, scenarios] of Object.entries(inputs)) {
    const stats = {}, start = performance.now();
    const action = AI.decide(scenarios.action, { experimentalHard: true, stats });
    cold[key] = { ms: performance.now() - start, action, calls: stats.engineCalls };
    node[key] = measure(scenarios, AI, repeats).action;
  }
  let browserResults, browserVersion;
  if (Object.hasOwn(flags, 'chromium')) {
    const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    try {
      const page = await browser.newPage();
      for (const file of ['data.js', 'engine.js', 'ai.js', 'ai-hard.js'])
        await page.addScriptTag({ path: path.resolve(__dirname, '../../shared', file) });
      browserVersion = browser.version();
      browserResults = await page.evaluate(({ inputs, fn, repeats }) => {
        const profile = new Function('return (' + fn + ')')();
        return Object.fromEntries(Object.entries(inputs).map(([key, scenarios]) =>
          [key, profile(scenarios, self.GGAI, repeats).action]));
      }, { inputs, fn: measure.toString(), repeats });
      for (const key of Object.keys(node)) {
        assert.deepEqual(browserResults[key].action, node[key].action);
        assert.equal(browserResults[key].engineCalls, node[key].engineCalls);
      }
    } finally { await browser.close(); }
  }
  const report = { source: archiveRules(), nodeVersion: process.version, cpu: os.cpus()[0]?.model,
    ...(flags['rooms-input'] ? { roomsInput: flags['rooms-input'] } : {}),
    browserVersion, scope: 'Actual recorded Action states; repeated same-position latency, not four-room load or mobile hardware.',
    inputs: Object.fromEntries([...selected].map(([key, { state, ...origin }]) => [key,
      { ...origin, plants: state.fortresses.length, freePlots: state.map.plots.length - state.fortresses.length }])),
    cold, node, chromium: browserResults };
  const out = flags.out || 'docs/ai/hard/profile-tail.json';
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ out, cases: report.inputs, node, chromium: browserResults }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
