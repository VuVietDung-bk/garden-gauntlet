// Check a plausible late-game intervention against the engine before changing AI.
const assert = require('node:assert/strict'), fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { loadReplayRules } = require('./replay-rules');
const replay = JSON.parse(gunzipSync(fs.readFileSync('docs/ai/hard/income-400-702-review.json.gz')));
const source = replay.executedHardSource;
const { E, AI } = loadReplayRules({ schema: 1, ...source }, { preferArchive: true });
const origin = replay.captures.find(c => c.turn === 591 && c.state.phase === 'action' && c.action.type === 'endTurn');
assert.ok(origin);
const actual = origin.state, untouched = JSON.stringify(actual);
const plot = actual.map.plots.find(p => !actual.fortresses.some(f => f.plotId === p.id));
function addShot(input) {
  const built = E.buildFortress(input, plot.id, 'cactus', 'N'); assert.notEqual(built, input);
  const fort = built.fortresses.at(-1);
  const shot = E.fireSniper(built, fort.id, 1); assert.notEqual(shot, built);
  return { state: shot, cost: input.players[0].gold - shot.players[0].gold,
    targetHP: shot.players[1].hp, knockoutBeforeMove: !!shot.simulatedKnockouts[1] };
}
const rows = [];
for (const seed of [191219, 191220]) for (let face = 1; face <= 6; face++) {
  for (const variant of ['pass', 'extra-shot', 'constructed-pre-move-KO']) {
    // Replace the captured RNG before any action, including upkeep/wipes.
    let base = { ...actual, rng: seed, simulatedKnockouts: {}, log: [] };
    if (variant === 'constructed-pre-move-KO') {
      base = structuredClone(base); base.players[1].hp = 120;
    }
    const intervention = variant === 'pass' ? { state: base, cost: 0 } : addShot(base);
    let s = E.endTurn(intervention.state), actions = [], firstRoll = true;
    for (let step = 0; s.winner === null && s.current === 1 && s.phase !== 'action'; step++) {
      assert.ok(step < 50, 'Rival move must terminate');
      if (s.phase === 'move') { s = E.advanceMove(s, null); continue; }
      const action = AI.decide(s, { level: 'medium', random: () => 0.5 });
      actions.push(action);
      if (action.type === 'roll' && firstRoll) { s = E.rollDice(s, face); firstRoll = false; }
      else { const next = AI.apply(s, action); assert.notEqual(next, s); s = next; }
    }
    const row = { variant, seed, face, cost: intervention.cost,
      hpAfterShot: intervention.targetHP, knockoutBeforeMove: intervention.knockoutBeforeMove || false,
      winner: s.winner, targetHP: s.players[1].hp, targetTile: s.players[1].tile,
      targetLaps: s.players[1].laps, knockout: !!s.simulatedKnockouts[1], actions };
    if (variant === 'constructed-pre-move-KO') {
      assert.ok(row.knockoutBeforeMove); assert.equal(row.winner, null);
    } else {
      assert.equal(row.winner, 1, 'A nonlethal extra shot must not be credited as stopping this finish');
      if (variant === 'extra-shot') { assert.equal(row.cost, 2400); assert.ok(row.knockout); }
    }
    rows.push(row);
  }
}
assert.equal(JSON.stringify(actual), untouched);
const out = 'docs/ai/hard/income-finish-timing.json';
fs.writeFileSync(out, JSON.stringify({ source, origin: { match: replay.id, turn: 591,
  actorGold: actual.players[0].gold, rivalHP: actual.players[1].hp, rivalTile: actual.players[1].tile }, rows,
  conclusion: 'In the actual state, an additional paid 120-damage Banana shot leaves 55 HP. Existing guns cause a KO on winning Start, but the engine still awards the lap/win. In a separately constructed 120-HP control, the same shot causes a KO before movement and prevents the immediate finish.',
  scope: '36 engine continuations: six forced first faces and two public RNG streams, with actual Medium preroll/rolled/fork replies. Only the positive control changes HP. Not a whole-match intervention, an exhaustive defense search or a proposed engine-rule change.' }, null, 2) + '\n');
console.log(JSON.stringify({ out, checks: rows.length, extraShotStillWins: rows.filter(r => r.variant === 'extra-shot' && r.winner === 1).length,
  preMoveKOStops: rows.filter(r => r.variant === 'constructed-pre-move-KO' && r.winner === null).length }));
