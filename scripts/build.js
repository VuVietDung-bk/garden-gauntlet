/*
 * Build step for Netlify. The game is fully static under public/, so "building"
 * only needs to verify the publish directory and its entry files exist.
 */
const fs = require('fs');
const path = require('path');

const publicDir = path.join(__dirname, '..', 'public');
const required = [
  'index.html', 'app.js', 'styles.css',
  'game/data.js', 'game/maps.js', 'game/engine.js',
  'maps/index.json'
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

console.log('Garden Gauntlet build OK (' + index.maps.length + ' maps) — publishing public/');
