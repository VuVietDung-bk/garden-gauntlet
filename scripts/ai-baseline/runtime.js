// Run legacy AI with its own Math.random, isolated from the process and the engine.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { gunzipSync } = require('node:zlib');

const ROOT = path.resolve(__dirname, '../..');
const BASELINE_REV = '2499604faa555d1970ef003c2b1e2fc4196405b5';
const RULE_FILES = ['shared/ai.js', 'shared/data.js', 'shared/engine.js', 'shared/maps.js',
  'server/maps-loader.js', 'public/maps/index.json'];

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hashState(value) {
  return digest(JSON.stringify(value));
}

function withRuntime(workingTree, use) {
  const root = workingTree ? ROOT : fs.mkdtempSync(path.join(tmpdir(), 'gg-ai-baseline-'));
  const archive = workingTree ? null : JSON.parse(gunzipSync(fs.readFileSync(
    path.join(ROOT, 'docs/baselines/B03/source.json.gz')
  )));
  if (archive && archive.ref !== BASELINE_REV) throw new Error('Unexpected baseline source commit');
  const ref = archive?.ref ?? null;
  const files = {};
  function read(file) {
    const contents = workingTree ? fs.readFileSync(path.join(ROOT, file)) : archive.files[file];
    files[file] = digest(contents);
    if (!workingTree) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), contents);
    }
    return contents;
  }

  try {
    for (const file of RULE_FILES) read(file);
    if (workingTree) read('shared/ai-hard.js');
    const mapIndex = JSON.parse(fs.readFileSync(path.join(root, 'public/maps/index.json')));
    for (const id of mapIndex.maps) read('public/maps/' + id + '.json');

    const E = require(path.join(root, 'shared/engine.js'));
    const D = require(path.join(root, 'shared/data.js'));
    const M = require(path.join(root, 'shared/maps.js'));
    require(path.join(root, 'server/maps-loader.js')).loadMaps(D, M);

    const file = path.join(root, 'shared/ai.js');
    if (workingTree) {
      const AI = require(file);
      const toRuntimeLevel = level => level === 'hard' ? 'medium' : level;
      const fromBaseline = game => ({ ...game, players: game.players.map(p => ({ ...p, aiLevel: toRuntimeLevel(p.aiLevel) })) });
      const baselineHash = game => hashState({ ...game, players: game.players.map(p => ({ ...p,
        aiLevel: p.aiLevel === 'medium' ? 'hard' : p.aiLevel
      })) });
      const ai = { decide: (game, random) => AI.decide(game, { random }), apply: AI.apply };
      return use({ D, E, ai, toRuntimeLevel, fromBaseline, baselineHash,
        source: { ref, mode: 'working-tree', files } });
    }
    const commonjs = { exports: {} };
    let sample;
    const context = vm.createContext({
      module: commonjs, require: createRequire(file), sample: () => sample()
    });
    vm.runInContext('Math.random = sample;\n' + fs.readFileSync(file, 'utf8'), context, { filename: file });
    const AI = commonjs.exports;
    const ai = {
      decide(game, random) {
        sample = random;
        try {
          return AI.decide(game);
        } finally {
          sample = undefined;
        }
      },
      apply: AI.apply
    };
    return use({ D, E, ai, toRuntimeLevel: level => level, fromBaseline: game => game, baselineHash: hashState,
      source: { ref, mode: 'git-reference', files } });
  } finally {
    if (!workingTree) fs.rmSync(root, { recursive: true, force: true });
  }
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
