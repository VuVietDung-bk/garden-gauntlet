/*
 * Build for the Node service: generate art/shared browser modules, then validate
 * assets, maps and Campaign content before the backend can be deployed.
 */
const fs = require('fs');
const path = require('path');
const syncShared = require('./sync-shared');
require('./build-art');

const publicDir = path.join(__dirname, '..', 'public');

// /shared -> public/game before checking, so a fresh checkout (game/ gitignored) is publishable
const synced = syncShared();
console.log('Synced ' + synced + ' shared file(s) -> public/game/');
const required = [
  'index.html', 'bootstrap.js', 'app.js', 'game/map-index.json', 'game/react.js', 'game/react-dom.js', 'game/htm.js', 'styles.css', 'board-marks.png',
  'game/bot-profiles.js','game/ai-eris.js','art/eris.webp','maps/eris-map.json','game/appearance.js', 'art/manifest.json', 'game/data.js', 'game/maps.js', 'game/engine.js', 'game/ai-hard.js', 'game/ai.js',
  'game/replay.js', 'game/rules.js', 'game/campaign.js', 'game/campaign.json', 'game/campaign-progress.js', 'game/campaign-rules.js', 'maps/index.json'
];

if (!fs.existsSync(publicDir)) {
  console.error('Missing public/ directory');
  process.exit(1);
}

let ok = true;
required.forEach((rel) => {
  const p = path.join(publicDir, rel);
  if (!fs.existsSync(p)) { console.error('Missing ' + rel); ok = false; }
});

if (!ok) process.exit(1);

// every map listed in maps/index.json must exist and parse
const index = JSON.parse(fs.readFileSync(path.join(publicDir, 'maps', 'index.json'), 'utf8'));
index.maps.forEach((id) => {
  const p = path.join(publicDir, 'maps', id + '.json');
  if (!fs.existsSync(p)) { console.error('Missing map file maps/' + id + '.json'); process.exit(1); }
  JSON.parse(fs.readFileSync(p, 'utf8'));
});

require('../server/campaign-loader').loadCampaign().then(({ catalog }) => {
  console.log('Garden Gauntlet build OK (' + index.maps.length + ' maps, ' + catalog.listStages().length + ' campaign stages) — publishing public/');
}).catch(error => { console.error('Invalid campaign catalogue:', error.message); process.exitCode = 1; });
