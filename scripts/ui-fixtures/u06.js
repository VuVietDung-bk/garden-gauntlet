// Recreate the original B01 replay states so both versions of the browser UI
// can render the same game data at every comparison width.
const assert = require('node:assert/strict');
const E = require('../../shared/engine');
const { applyIntent } = require('../../server/gameloop');
const capture = require('../../docs/baselines/B01/capture.json');

module.exports = function uiComparisonScenes(scenes) {
  const { map, players, targetLaps, config } = capture.room;
  let game = E.runUpkeep(E.createGame(map, players, targetLaps, config));
  const initial = game;
  let placement, fork, cursor = 0;
  for (const intent of capture.replay) {
    while (cursor < intent.seqBefore && game.phase === 'move') {
      game = E.advanceMove(game, null);
      cursor++;
    }
    assert.equal(cursor, intent.seqBefore);
    assert.equal(game.turn, intent.turn);
    assert.equal(game.phase, intent.phase);
    if (!placement && intent.a === 'build') placement = game;
    if (!fork && game.phase === 'fork' && game.players[game.current].tile === capture.fork.from) fork = game;
    if (placement && fork) break;
    game = applyIntent(game, intent);
    cursor++;
  }
  assert.ok(placement && fork);
  const large = structuredClone(scenes.find(scene => scene.id === 'large-dense').game);
  large.phase = 'roll';
  large.dice = null;
  large.pending = null;
  large.chosenRoll = false;
  return [
    { id: 'u06-b01-roll', code: 'UC001', game: initial },
    { id: 'u06-b01-placement', code: 'UC002', game: placement },
    { id: 'u06-b01-fork', code: 'UC003', game: fork },
    { id: 'u06-large-roll', code: 'UC004', game: large }
  ];
};
