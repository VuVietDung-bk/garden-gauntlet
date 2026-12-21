// Run unpaced decisions on Large and on a custom board with nine junctions.
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const AI = require('../../shared/ai');
const E = require('../../shared/engine');
const { scenes } = require('../ui-fixtures/scenarios');
const { stressBoard, newState } = require('./scenarios');

const dense = scenes().find(scene => scene.id === 'large-dense').game;
const reservedPuffs = process.argv.includes('--reserved-puffs');
if (reservedPuffs) {
  // Synthetic stress state: force the maximum three reservations the search examines.
  // Standard recharge/lifespan usually leave fewer Puffs alive simultaneously.
  for (const fort of dense.fortresses.filter(f => f.owner === dense.current).slice(0, 3)) {
    Object.assign(fort, { type: 'puff', facing: 'N', lifeLeft: 5, paidCost: 5,
      cooldownLeft: 0, disabledTurns: 0, shieldLeft: 0, usesLeft: 0 });
  }
  dense.players[dense.current].gold = 1000;
  dense.players[dense.current].shovelOwned = false;
}
function phases(base) {
  const scenarios = Object.fromEntries(['roll', 'rolled', 'action'].map(phase => {
    const state = structuredClone(base);
    const player = state.players[state.current];
    player.aiLevel = 'hard';
    player.hp = 90;
    player.items.aegis = 2;
    player.items.heal = 1;
    player.items.gamble = 1;
    state.phase = 'roll';
    state.pending = null;
    state.dice = null;
    if (phase === 'rolled') return [phase, E.rollDice(state, 4)];
    state.phase = phase;
    return [phase, state];
  }));
  let fork = E.commitMove(E.rollDice(scenarios.roll, 4));
  while (fork.phase === 'move') fork = E.advanceMove(fork, null);
  assert.equal(fork.phase, 'fork');
  return { ...scenarios, fork };
}

function measure(scenarios, ai, repeats) {
  const warmups = Math.max(6, Math.floor(repeats / 6));
  const statsByPhase = {};
  for (const [phase, state] of Object.entries(scenarios)) {
    for (let i = 0; i < warmups; i++) ai.decide(state, { experimentalHard: true });
    const records = [];
    for (let i = 0; i < repeats; i++) {
      const stats = {};
      const start = performance.now();
      const action = ai.decide(state, { experimentalHard: true, stats });
      records.push({ duration: performance.now() - start, action, ...stats });
      if (ai.apply(state, action) === state) throw new Error('Engine rejected ' + JSON.stringify(action));
    }
    const values = records.map(record => record.duration).sort((a, b) => a - b);
    const percentile = p => Number(values[Math.ceil(p * values.length) - 1].toFixed(2));
    const { action, engineCalls, capped } = records[0];
    statsByPhase[phase] = { repeats, p50Ms: percentile(0.50), p95Ms: percentile(0.95), p99Ms: percentile(0.99), action, engineCalls, capped };
  }
  return statsByPhase;
}

const custom = newState({ map: stressBoard(), seed: 20261217 });
E.addEffect(custom, custom.players[0], 'haste', 2, 5);
const customPhases = phases(custom);
for (const state of [customPhases.roll, customPhases.rolled]) {
  E.addEffect(state, state.players[0], 'detour', 1, 2);
}
async function main() {
  const teams = process.argv.includes('--teams');
  const repeats = Number(process.argv.find(arg => arg.startsWith('--samples='))?.slice('--samples='.length) ?? 30);
  assert.ok(Number.isInteger(repeats) && repeats >= 1, '--samples must be a positive integer');
  const large = teams ? structuredClone(dense) : dense;
  if (teams) {
    large.gameMode = large.config.gameMode = '2v2';
    for (const player of large.players) player.team = player.id === 0 || player.id === 3 ? 0 : 1;
  }
  const boards = { large: phases(large), custom: customPhases };
  const metadata = {
    ...(reservedPuffs ? { reservedPuffs: 3, syntheticReservations: true } : {}),
    cpu: os.cpus()[0]?.model, mode: large.gameMode, map: large.mapId, seed: large.config.seed, plants: large.fortresses.length,
    custom: { map: custom.mapId, seed: custom.config.seed, junctions: custom.map.tiles.filter(t => t.out.length > 1).length,
      checkpoints: custom.map.checkpoints.length }
  };
  let runtime = { node: process.version };
  let results;
  if (process.argv.includes('--chromium')) {
    const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    try {
      const page = await browser.newPage();
      for (const file of ['data.js', 'engine.js', 'ai.js', 'ai-hard.js']) {
        await page.addScriptTag({ path: path.resolve(__dirname, '../../public/game', file) });
      }
      runtime = { chromium: browser.version() };
      results = await page.evaluate(({ inputs, source, repeats }) => {
        const profile = new Function('return (' + source + ')')();
        return Object.fromEntries(Object.entries(inputs).map(([board, scenarios]) => [board, profile(scenarios, self.GGAI, repeats)]));
      }, { inputs: boards, source: measure.toString(), repeats });
    } finally {
      await browser.close();
    }
  } else {
    results = Object.fromEntries(Object.entries(boards).map(([board, scenarios]) => [board, measure(scenarios, AI, repeats)]));
  }
  console.log(JSON.stringify({ ...runtime, ...metadata, cases: results.large,
    custom: { ...metadata.custom, cases: results.custom }
  }, null, 2));
}

module.exports = { measure };
if (require.main === module) main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
