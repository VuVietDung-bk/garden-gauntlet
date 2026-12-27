// Shared current-runtime harness, source fingerprints and isolated policy RNG.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const RULE_FILES = ['shared/ai.js', 'shared/data.js', 'shared/engine.js', 'shared/maps.js',
  'server/maps-loader.js', 'public/maps/index.json'];

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hashState(value) {
  return digest(JSON.stringify(value));
}

function withRuntime(workingTree, use) {
  if (workingTree !== true) throw new Error('The retired B03 baseline is not a current test input; use a separate historical checkout.');
  const files = {};
  for (const file of [...RULE_FILES, 'shared/ai-hard.js', 'shared/bot-profiles.js', 'shared/ai-eris.js']) {
    files[file] = digest(fs.readFileSync(path.join(ROOT, file)));
  }
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/maps/index.json')));
  for (const id of index.maps) {
    const file = 'public/maps/' + id + '.json';
    files[file] = digest(fs.readFileSync(path.join(ROOT, file)));
  }
  const E = require(path.join(ROOT, 'shared/engine.js'));
  const D = require(path.join(ROOT, 'shared/data.js'));
  const M = require(path.join(ROOT, 'shared/maps.js'));
  require(path.join(ROOT, 'server/maps-loader.js')).loadMaps(D, M);
  const AI = require(path.join(ROOT, 'shared/ai.js'));
  const toRuntimeLevel = level => level === 'hard' ? 'medium' : level;
  const fromBaseline = game => ({ ...game, players: game.players.map(p => ({ ...p, aiLevel: toRuntimeLevel(p.aiLevel) })) });
  const baselineHash = game => hashState({ ...game, players: game.players.map(p => ({ ...p,
    aiLevel: p.aiLevel === 'medium' ? 'hard' : p.aiLevel
  })) });
  const ai = { decide: (game, random) => AI.decide(game, { random }), apply: AI.apply };
  return use({ D, E, ai, toRuntimeLevel, fromBaseline, baselineHash,
    source: { ref: null, mode: 'working-tree', files } });
}

// Mulberry32 for the policy only. createGame and all engine draws use game.rng instead.
function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let bits = Math.imul(state ^ (state >>> 15), state | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = { withRuntime, randomStream, hashState };
