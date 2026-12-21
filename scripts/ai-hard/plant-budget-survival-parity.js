// The shopping experiment is scoped to Race/2v2. Verify Survival decisions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const AI = require('../../shared/ai');
const E = require('../../shared/engine');
const { archiveRules, loadReplayRules } = require('./replay-rules');
const frozen = require('../../docs/ai/hard/strategic-clusters-v2-freeze.json');
const previous = loadReplayRules({ schema: 1, rules: frozen.source.rules, hard: frozen.source.hard }, { preferArchive: true });
const inputs = JSON.parse(gunzipSync(fs.readFileSync('docs/baselines/B03/inputs.json.gz')));
const rows = [];
for (const [id, base] of Object.entries(inputs).filter(([id]) => id.startsWith('survival/hard/'))) {
  for (const hp of [20, 80, 170, 290]) for (const stocked of [false, true]) {
    let state = E.normalizeFortressIds(structuredClone(base));
    const phase = state.phase;
    state.phase = 'action'; state.players[state.current].gold = 1000;
    state = E.buyShop(state); state.phase = phase;
    const actor = state.players[state.current]; actor.hp = hp;
    actor.items = stocked ? { antidote: 2, heal: 2, aegis: 2 } : {};
    E.addEffect(state, actor, 'poison', 3, 10); E.addEffect(state, actor, 'slow', 2, 2);
    const oldStats = {}, stats = {}, before = JSON.stringify(state);
    const old = previous.AI.decide(state, { experimentalHard: true, stats: oldStats });
    const action = AI.decide(state, { experimentalHard: true, stats });
    assert.equal(JSON.stringify(state), before);
    assert.deepEqual(action, old, [id, hp, stocked].join(':'));
    assert.equal(stats.engineCalls, oldStats.engineCalls);
    rows.push({ id, hp, stocked, action, engineCalls: stats.engineCalls });
  }
}
console.log(JSON.stringify({ source: archiveRules(), control: frozen.source, verifiedDecisions: rows.length, rows }, null, 2));
