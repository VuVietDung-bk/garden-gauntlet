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
  fs.writeFileSync(path.join(gameDir, 'rules.js'), 'window.GGReplayRules=' + JSON.stringify(require('./rules-version')()) + ';\n');
  return FILES.length + 1;
}

if (require.main === module) {
  const n = syncShared();
  console.log('Synced ' + n + ' shared file(s) -> public/game/');
}

module.exports = syncShared;
