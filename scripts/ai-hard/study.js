// Record an opt-in, local study match and compare the human's decisions with Hard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomInt, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const D = require('../../shared/data');
const E = require('../../shared/engine');
const M = require('../../shared/maps');
const AI = require('../../shared/ai');
const gameloop = require('../../server/gameloop');
const { loadMaps } = require('../../server/maps-loader');
const { hashState } = require('../ai-baseline/runtime');
const { archiveRules, loadReplayRules, HARD_FILE, sourceHash: SOURCE } = require('./replay-rules');

const TARGET_FIELDS = ['playerId', 'fortressId', 'x', 'y', 'steps', 'effect'];
const option = name => process.argv.find(arg => arg.startsWith(name + '='))?.slice(name.length + 1);

function intentFields(message) {
  const intent = gameloop.loggableIntent(message);
  if (intent.target && typeof intent.target === 'object') {
    intent.target = Object.fromEntries(TARGET_FIELDS.filter(key => Object.hasOwn(intent.target, key))
      .map(key => [key, intent.target[key]]));
  }
  return intent;
}

function createStudy() {
  loadMaps(D, M);
  const map = option('--study-map') ?? 'medium';
  assert.ok(D.MAP_LIST.some(entry => entry.id === map), 'Unknown study map: ' + map);
  const seed = Number(option('--study-seed') ?? randomInt(1, 2 ** 32));
  assert.ok(Number.isInteger(seed) && seed > 0 && seed < 2 ** 32, 'Invalid study seed');
  const players = D.PLAYERS.map((palette, id) => ({
    ...palette,
    name: [option('--study-name') ?? 'NguyenLong', 'Hard', 'Medium', 'Easy'][id],
    kind: id === 0 ? 'human' : 'ai', aiLevel: ['medium', 'hard', 'medium', 'easy'][id]
  }));
  const initial = E.runUpkeep(E.createGame(map, players, D.CONFIG.defaultTargetLaps, { seed, gameMode: 'race' }));
  const file = path.resolve(option('--study-output') ?? path.join(tmpdir(), 'garden-study-' + randomUUID() + '.jsonl'));
  const { rules, hard } = archiveRules();
  fs.writeFileSync(file, JSON.stringify({ schema: 1, rules, hard, initial }) + '\n',
    { flag: 'wx', mode: 0o600 });
  let seq = 0;
  function record(before, action, after, kind) {
    if (before === after) return after;
    const row = { seq: ++seq, turn: before.turn, phase: before.phase, player: before.current, kind, action,
      at: new Date().toISOString(), winner: after.winner, hash: hashState(after) };
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    if (after.winner !== null) console.log('Study completed. Replay: ' + file);
    return after;
  }

  return {
    scene: { id: 'study', code: 'STUDY', game: initial, aiTakeover: false },
    path: '/_study/' + randomUUID(),
    file,
    engine: {
      ...E,
      advanceMove(game, tile) { return record(game, null, E.advanceMove(game, tile), 'walk'); },
      endTurn(game) { return record(game, { type: 'endTurn' }, E.endTurn(game), 'fallback'); }
    },
    ai: {
      decide(game, options) { return AI.decide(game, { ...options, experimentalHard: true }); },
      apply(game, action) { return record(game, action, AI.apply(game, action), 'bot'); }
    },
    attach(rooms) {
      const intent = rooms.intent;
      rooms.intent = function (ws, message) {
        const room = this.roomOf(ws);
        const before = room?.game;
        const result = intent.call(this, ws, message);
        if (before) record(before, intentFields(message), room.game, 'human');
        return result;
      };
    }
  };
}

function intentFromAction(action) {
  const { type, tileId, ...rest } = action;
  return type === 'fork' ? { a: 'advance', tile: tileId } : intentFields({ a: type, ...rest });
}

function sameAction(a, b) {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.every(key => {
    const left = a[key], right = b[key];
    if (key === 'target') return TARGET_FIELDS.every(field => left?.[field] === right?.[field]);
    if (key === 'facing') return (left || 'N') === (right || 'N');
    return left === right;
  });
}

function report(file) {
  const text = fs.readFileSync(file, 'utf8');
  const [header, ...events] = text.slice(0, text.lastIndexOf('\n')).split('\n').map(line => JSON.parse(line));
  const { E, AI, G: gameloop, mode: ruleMode, hard: comparedHard } = loadReplayRules(header);
  let game = header.initial;
  const counts = { human: 0, bot: 0, walk: 0, fallback: 0 };
  const byAction = {};
  const differences = [];
  let verifiedHardDecisions = 0;
  for (const [index, event] of events.entries()) {
    assert.deepEqual([event.seq, event.turn, event.phase, event.player], [index + 1, game.turn, game.phase, game.current]);
    assert.ok(Object.hasOwn(counts, event.kind));
    counts[event.kind]++;
    if (event.kind === 'human') {
      const human = event.action;
      const hard = intentFromAction(AI.decide(game, { level: 'hard', experimentalHard: true }));
      const status = byAction[human.a] ??= { matches: 0, different: 0 };
      if (sameAction(human, hard)) status.matches++;
      else {
        status.different++;
        const player = game.players[game.current];
        differences.push({ seq: event.seq, turn: game.turn, phase: game.phase, tile: player.tile,
          laps: player.laps, hp: player.hp, sun: player.gold, human, hard });
      }
      game = gameloop.applyIntent(game, human);
    } else if (event.kind === 'walk') game = E.advanceMove(game, null);
    else {
      if (event.kind === 'bot' && game.players[game.current].aiLevel === 'hard' && header.hard === comparedHard) {
        assert.deepEqual(event.action, AI.decide(game, { experimentalHard: true }), 'Hard decision differs at transition ' + event.seq);
        verifiedHardDecisions++;
      }
      game = AI.apply(game, event.action);
    }
    assert.equal(hashState(game), event.hash, 'Replay diverged at transition ' + event.seq);
  }
  return { map: game.mapId, seed: game.config.seed, turn: game.turn, phase: game.phase,
    players: game.players.map(({ id, name, kind, aiLevel, laps, hp }) => ({ id, name, kind, aiLevel, laps, hp })),
    winner: game.winner, counts, ruleMode, recordedHard: header.hard, comparedHard,
    currentHard: SOURCE(HARD_FILE), verifiedHardDecisions, byAction, differences };
}

module.exports = { createStudy, report };
if (require.main === module) {
  assert.ok(process.argv[2], 'Usage: node scripts/ai-hard/study.js <replay.jsonl>');
  console.log(JSON.stringify(report(process.argv[2]), null, 2));
}
