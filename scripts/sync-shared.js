/*
 * Copy the single-source rules code from /shared into public/game so the static
 * client can load it via <script src="/game/*.js">. /shared is the source of truth
 * (server requires it directly); public/game/*.js are build artifacts (gitignored).
 * Run by scripts/build.js and by `prestart`; safe to run standalone: `node scripts/sync-shared.js`.
 */
const fs = require('fs');
const path = require('path');

const sharedDir = path.join(__dirname, '..', 'shared');
const gameDir = path.join(__dirname, '..', 'public', 'game');
const FILES = ['data.js', 'bot-profiles.js','ai-eris.js', 'engine.js', 'maps.js', 'ai-hard.js', 'ai.js', 'appearance.js', 'replay.js', 'campaign.js', 'campaign.json', 'campaign-progress.js','campaign-rules.js'];

function syncShared() {
  if (!fs.existsSync(gameDir)) fs.mkdirSync(gameDir, { recursive: true });
  FILES.forEach((f) => {
    const src = path.join(sharedDir, f);
    if (!fs.existsSync(src)) { console.error('Missing shared/' + f); process.exit(1); }
    fs.copyFileSync(src, path.join(gameDir, f));
  });
  const vendors = {
    'react.js': ['react', 'umd/react.production.min.js'],
    'react-dom.js': ['react-dom', 'umd/react-dom.production.min.js'],
    'htm.js': ['htm', 'dist/htm.umd.js']
  };
  for (const [file, [name, spec]] of Object.entries(vendors)) {
    const packageDir = path.join(__dirname, '..', 'node_modules', name);
    fs.copyFileSync(path.join(packageDir, spec), path.join(gameDir, file));
    fs.copyFileSync(path.join(packageDir, 'LICENSE'), path.join(gameDir, name + '.LICENSE.txt'));
  }
  const mapsDir = path.resolve(gameDir, '..', 'maps');
  const mapIds = JSON.parse(fs.readFileSync(path.join(mapsDir, 'index.json'), 'utf8')).maps;
  const { buildMap } = require('../shared/maps');
  const index = mapIds.map(id => {
    const map = buildMap(JSON.parse(fs.readFileSync(path.join(mapsDir, id + '.json'), 'utf8')));
    return { id, name: map.name, blurb: map.blurb, tiles: map.tiles.length, checkpoints: map.checkpoints.length,
      forks: map.tiles.filter(tile => tile.out.length > 1).length };
  });
  fs.writeFileSync(path.join(gameDir, 'map-index.json'), JSON.stringify(index));
  fs.writeFileSync(path.join(gameDir, 'rules.js'), 'window.GGReplayRules=' + JSON.stringify(require('./rules-version')()) + ';\n');
  return FILES.length + 8;
}

if (require.main === module) {
  const n = syncShared();
  console.log('Synced ' + n + ' shared file(s) -> public/game/');
}

module.exports = syncShared;
