// Profile real replay positions plus an early-economy stress state, without pacing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { gzipSync, gunzipSync } = require('node:zlib');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const { hashState } = require('../ai-baseline/runtime');
const { loadReplayRules, archiveRules } = require('./replay-rules');
const { measure } = require('./profile');
const ROOT = path.resolve(__dirname, '../..');
const INPUT = path.join(ROOT, 'docs/ai/hard/milestone-inputs.json.gz');

function capture(replay) {
  const content = fs.readFileSync(replay, 'utf8');
  const [header, ...events] = content.trimEnd().split('\n').map(JSON.parse);
  const old = loadReplayRules(header);
  let state = header.initial;
  const inputs = {}, evidence = {};
  const picks = { 1349: 'warp-purchase', 1619: 'checkpoint-roll', 1627: 'checkpoint-thyme' };
  for (const event of events) {
    if (picks[event.seq]) {
      const name = picks[event.seq];
      const current = E.normalizeFortressIds(structuredClone(state));
      const actor = current.players[current.current];
      actor.aiLevel = 'hard';
      current.log = [];
      if (name === 'warp-purchase') {
        // Counterfactual: defer the recorded purchase to this Action phase.
        actor.gold += 500;
        actor.items.swap--;
        actor.shopStock.swap.n++;
      }
      inputs[name] = current;
      evidence[name] = { seq: event.seq, turn: state.turn, originalHash: hashState(state),
        inputHash: hashState(current), plants: current.fortresses.length,
        counterfactual: name === 'warp-purchase' ? 'Undo the prior Warp purchase: +500 sun, -1 held Warp, +1 stock' : null };
    }
    state = event.kind === 'human' ? old.G.applyIntent(state, event.action) : event.kind === 'walk' ?
      old.E.advanceMove(state, null) : old.AI.apply(state, event.action);
    assert.equal(hashState(state), event.hash, 'Replay divergence at ' + event.seq);
  }
  const early = structuredClone(require('../ui-fixtures/scenarios').scenes().find(s => s.id === 'large-dense').game);
  const missingGamble = structuredClone(inputs['checkpoint-roll']);
  missingGamble.players[missingGamble.current].items.gamble = 0;
  inputs['checkpoint-gamble-purchase'] = missingGamble;
  evidence['checkpoint-gamble-purchase'] = { ...evidence['checkpoint-roll'], inputHash: hashState(missingGamble),
    counterfactual: 'Remove the held Gamble; keep the shop, stock and 750 sun to test purchase plus use' };
  const actor = early.players[early.current];
  Object.assign(actor, { gold: 105, hp: 300, shopOwned: false, aiLevel: 'hard', items: {}, recharge: { sunbud: 1 } });
  for (const [i, fort] of early.fortresses.filter(f => f.owner === actor.id).entries()) {
    Object.assign(fort, { type: i < 3 ? 'sunbud' : 'puff', cooldownLeft: 0, disabledTurns: 0, lifeLeft: 5,
      usesLeft: 0, shieldLeft: 0 });
  }
  early.phase = 'action'; early.pending = null; early.dice = null;
  inputs['opening-bank'] = early;
  evidence['opening-bank'] = { inputHash: hashState(early), plants: early.fortresses.length,
    synthetic: 'Large 80-plant stress scene; actor has three Sunflowers, 105 sun and recharging Sunflower' };
  const result = { sourceReplay: hashState(content), transitionsVerified: events.length, evidence, inputs };
  fs.writeFileSync(INPUT, gzipSync(JSON.stringify(result)));
  return result;
}

async function main() {
  const flags = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')));
  const data = flags.capture ? capture(flags.capture) : JSON.parse(gunzipSync(fs.readFileSync(INPUT)));
  if (flags['guard-input']) {
    const guards = JSON.parse(gunzipSync(fs.readFileSync(flags['guard-input'])));
    Object.assign(data.inputs, guards.inputs);
    Object.assign(data.evidence, guards.evidence);
  }
  for (const [name, state] of Object.entries(data.inputs)) assert.equal(hashState(state), data.evidence[name].inputHash);
  const repeats = Number(flags.samples || 120);
  assert.ok(Number.isInteger(repeats) && repeats > 0);
  const probes = {};
  for (const [name, state] of Object.entries(data.inputs)) {
    const stats = {};
    const before = hashState(state);
    const action = AI.decide(state, { experimentalHard: true, stats });
    assert.equal(hashState(state), before);
    assert.notStrictEqual(AI.apply(state, action), state);
    assert.ok(stats.engineCalls <= 192);
    probes[name] = { action, ...stats };
  }
  assert.equal(probes['opening-bank'].waitForTwin, true);
  assert.equal(probes['warp-purchase'].action.type, 'buyItem');
  assert.equal(probes['warp-purchase'].action.itemId, 'swap');
  assert.equal(probes['checkpoint-thyme'].action.typeId, 'thyme');
  assert.deepEqual(probes['checkpoint-roll'].action, { type: 'useItem', itemId: 'gamble', target: { steps: 6 } });
  assert.deepEqual(probes['checkpoint-gamble-purchase'].action, { type: 'buyItem', itemId: 'gamble' });
  assert.ok(probes['checkpoint-roll'].checkpointPlans > 0);
  let runtime = { node: process.version }, cases;
  if (Object.hasOwn(flags, 'chromium')) {
    const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    try {
      const page = await browser.newPage();
      for (const file of ['data.js', 'engine.js', 'ai.js', 'ai-hard.js']) {
        await page.addScriptTag({ path: path.join(ROOT, 'public/game', file) });
      }
      runtime = { chromium: browser.version() };
      cases = await page.evaluate(({ inputs, source, repeats }) =>
        new Function('return (' + source + ')')()(inputs, self.GGAI, repeats),
      { inputs: data.inputs, source: measure.toString(), repeats });
    } finally { await browser.close(); }
  } else cases = measure(data.inputs, AI, repeats);
  console.log(JSON.stringify({ ...runtime, cpu: os.cpus()[0]?.model, source: archiveRules(),
    sourceReplay: data.sourceReplay, transitionsVerified: data.transitionsVerified,
    inputs: data.evidence, probes, cases }, null, 2));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
