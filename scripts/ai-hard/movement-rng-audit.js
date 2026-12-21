// Diagnose whether a movement policy changes with the unrevealed engine RNG.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const E = require('../../shared/engine');
const AI = require('../../shared/ai');
const { board, newState, tile } = require('./scenarios');
const { hashState } = require('../ai-baseline/runtime');
const { archiveRules } = require('./replay-rules');

function audit() {
  const state = E.rollDice(newState({ map: board(), laps: 2 }), 1);
  state.tileType[tile(state, 1, 2)] = 'debuff';
  const examples = new Map();
  let hardAction;
  for (let rng = 1; rng <= 512 && examples.size < 2; rng++) {
    const input = { ...state, rng };
    const before = hashState(input);
    const medium = AI.decide(input, { level: 'medium', random: () => 0.5 });
    const hard = AI.decide(input, { level: 'hard', experimentalHard: true });
    assert.equal(hashState(input), before);
    hardAction ??= hard;
    assert.deepEqual(hard, hardAction, 'Hard may not select from the hidden official event stream');
    let moved = E.commitMove(input);
    while (moved.phase === 'move') moved = E.advanceMove(moved, null);
    examples.set(medium.type, { rng, medium, hard,
      actualMove: { tile: moved.players[0].tile, hp: moved.players[0].hp,
        gold: moved.players[0].gold, effects: moved.players[0].effects },
      publicStateHash: hashState({ ...input, rng: null, config: { ...input.config, seed: null } }) });
  }
  assert.equal(examples.size, 2, 'Fixture must demonstrate two different Medium decisions');
  const rows = [...examples.values()];
  assert.equal(rows[0].publicStateHash, rows[1].publicStateHash);
  return { source: archiveRules(), kind: 'Diagnostic only; does not change Medium or the benchmark',
    inputHash: hashState(state), input: state, examples: rows,
    observation: 'Medium rolled movement simulates the official event stream. Hard uses its public-state samples.' };
}

if (require.main === module) {
  const result = audit();
  const destination = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
  if (destination) fs.writeFileSync(destination, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ ...result, input: undefined }, null, 2));
}
module.exports = { audit };
