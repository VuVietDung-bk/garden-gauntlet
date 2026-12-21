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
const FILES = ['data.js', 'engine.js', 'maps.js', 'ai-hard.js', 'ai.js', 'appearance.js'];

function syncShared() {
  if (!fs.existsSync(gameDir)) fs.mkdirSync(gameDir, { recursive: true });
  FILES.forEach((f) => {
    const src = path.join(sharedDir, f);
    if (!fs.existsSync(src)) { console.error('Missing shared/' + f); process.exit(1); }
    fs.copyFileSync(src, path.join(gameDir, f));
  });
  return FILES.length;
}

if (require.main === module) {
  const n = syncShared();
  console.log('Synced ' + n + ' shared file(s) -> public/game/');
}

module.exports = syncShared;
