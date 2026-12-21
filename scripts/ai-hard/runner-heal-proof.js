const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { loadReplayRules } = require('./replay-rules');
const { geometry } = require('./geometry');
const input = 'docs/ai/hard/race-704-map-review.json.gz';
const replay = JSON.parse(gunzipSync(fs.readFileSync(input)));
const { E, AI } = loadReplayRules({ schema: 1, ...replay.source }, { preferArchive: true });
const c = replay.captures.find(c => c.reason === 'requested-turn' && c.turn === 169 && c.state.phase === 'rolled');
assert.ok(c);
const s = { ...c.state, rng: 17032026, log: [], simulatedKnockouts: {} }, actor = s.players[s.current];
assert.equal(actor.hp, 45); assert.equal(actor.gold, 457); assert.equal(s.dice, 6);
const bought = AI.apply(s, { type: 'buyItem', itemId: 'heal' });
const healed = AI.apply(bought, { type: 'useItem', itemId: 'heal', target: null });
assert.notEqual(bought, s); assert.notEqual(healed, bought);
function walk(start) {
  const queue = [E.commitMove(start)], results = [];
  for (let i = 0; i < queue.length; i++) {
    assert.ok(i < 1000);
    const current = queue[i], p = current.players[actor.id];
    if (!['move', 'fork'].includes(current.phase)) {
      results.push({ tile: p.tile, remaining: geometry(current.map).toWin(current, p), hp: p.hp, gold: p.gold,
        effects: p.effects, knockedOut: current.simulatedKnockouts[p.id] || 0 });
    } else for (const choice of current.phase === 'fork' ? current.pending.forkOptions : [null]) queue.push(E.advanceMove(current, choice));
  }
  return results;
}
const plain = walk(s), berry = walk(healed);
assert.ok(plain.every(p => p.knockedOut === 1));
assert.ok(berry.every(p => p.knockedOut === 0));
assert.ok(Math.max(...berry.map(p => p.remaining)) < Math.min(...plain.map(p => p.remaining)));
const report = { source: replay.source, input, turn: s.turn, actual: c.action, paid: actor.gold - healed.players[actor.id].gold,
  plain, berry, assumptions: 'Actual known roll 6. All selectable forks, fixed separate public land-event seed; no other player acts during the move. Proves this Berry preserves progress, not the whole-game winner.' };
fs.writeFileSync('docs/ai/hard/runner-heal-proof.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
