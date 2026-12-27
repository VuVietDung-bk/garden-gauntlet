// Trusted source bundles keep study replays reproducible after game rules change.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { gzipSync, gunzipSync } = require('node:zlib');
const { hashState } = require('../ai-baseline/runtime');

const ROOT = path.resolve(__dirname, '../..');
const DIRECTORY = path.join(ROOT, 'docs/ai/hard/rules');
const LEGACY_RULE_FILES = ['shared/data.js', 'shared/maps.js', 'shared/engine.js', 'server/gameloop.js', 'shared/ai.js'];
const RULE_FILES = [...LEGACY_RULE_FILES, 'shared/bot-profiles.js', 'shared/ai-eris.js'];
const HARD_FILE = 'shared/ai-hard.js';
const FILES = [...RULE_FILES, HARD_FILE];
const sourceHash = file => hashState(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const identity = (rules, hard) => hashState({ rules: Object.fromEntries(RULE_FILES.filter(f => Object.hasOwn(rules,f)).map(f => [f, rules[f]])), hard });

function validateHeader(header) {
  assert.equal(header.schema, 1, 'Unsupported study replay');
  const keys=Object.keys(header.rules).sort();
  assert.ok([LEGACY_RULE_FILES,RULE_FILES].some(files=>JSON.stringify([...files].sort())===JSON.stringify(keys)), 'Unknown replay rule files');
  for (const digest of [...Object.values(header.rules), header.hard]) {
    assert.match(digest, /^[a-f0-9]{64}$/, 'Invalid replay source digest');
  }
}

function archiveRules(root = ROOT, directory = DIRECTORY) {
  const files = Object.fromEntries(FILES.map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  const rules = Object.fromEntries(RULE_FILES.map(file => [file, hashState(files[file])]));
  const hard = hashState(files[HARD_FILE]);
  const bundle = { schema: 1, rules, hard, files };
  const id = identity(rules, hard);
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, id + '.json.gz');
  if (fs.existsSync(destination)) {
    assert.deepEqual(JSON.parse(gunzipSync(fs.readFileSync(destination))), bundle, 'Rule bundle changed');
  } else {
    // Several independent fixture runners can freeze the same policy at once.
    // Publish a complete file atomically, without replacing an existing bundle.
    const temporary = fs.mkdtempSync(path.join(directory, '.rules-'));
    try {
      const file = path.join(temporary, 'bundle.gz');
      fs.writeFileSync(file, gzipSync(JSON.stringify(bundle)), { flag: 'wx' });
      try { fs.linkSync(file, destination); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        assert.deepEqual(JSON.parse(gunzipSync(fs.readFileSync(destination))), bundle, 'Rule bundle changed');
      }
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  }
  return { rules, hard, bundle: id };
}

function loadReplayRules(header, { preferArchive = false, directory = DIRECTORY } = {}) {
  validateHeader(header);
  if (!preferArchive && Object.keys(header.rules).every(file => header.rules[file] === sourceHash(file))) {
    return { E: require('../../shared/engine'), AI: require('../../shared/ai'),
      G: require('../../server/gameloop'), D: require('../../shared/data'),
      mode: 'current', rules: header.rules, hard: sourceHash(HARD_FILE) };
  }
  const id = identity(header.rules, header.hard);
  // The replay supplies hashes only. It cannot select source paths or executable text.
  const file = path.join(directory, id + '.json.gz');
  assert.ok(fs.existsSync(file), 'Missing trusted rule bundle for replay: ' + id);
  const bundle = JSON.parse(gunzipSync(fs.readFileSync(file)));
  assert.equal(bundle.schema, 1);
  assert.deepEqual(bundle.rules, header.rules, 'Archived rules differ from replay');
  assert.equal(bundle.hard, header.hard, 'Archived policy differs from replay');
  const bundledFiles=[...Object.keys(header.rules),HARD_FILE];
  assert.deepEqual(Object.keys(bundle.files).sort(), [...bundledFiles].sort(), 'Unknown bundled source files');
  for (const name of bundledFiles) assert.equal(hashState(bundle.files[name]),
    name === HARD_FILE ? header.hard : header.rules[name], 'Archived source digest differs: ' + name);

  const loaded = new Map();
  function load(name) {
    assert.ok(bundledFiles.includes(name), 'Unexpected dependency in archived rules: ' + name);
    if (loaded.has(name)) return loaded.get(name).exports;
    const module = new Module(path.join(DIRECTORY, id, name));
    loaded.set(name, module);
    module.require = relative => {
      assert.ok(relative.startsWith('.'), 'Archived rules may only import their bundled dependencies');
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), relative));
      return load(target.endsWith('.js') ? target : target + '.js');
    };
    module._compile(bundle.files[name], module.id);
    return module.exports;
  }
  return { E: load('shared/engine.js'), AI: load('shared/ai.js'), G: load('server/gameloop.js'),
    D: load('shared/data.js'), mode: 'archived', bundle: id, rules: bundle.rules, hard: bundle.hard };
}

module.exports = { archiveRules, loadReplayRules, RULE_FILES, HARD_FILE, sourceHash };
