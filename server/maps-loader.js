/*
 * Load the map JSON in public/maps/*.json into the shared data tables (D.MAPS / D.MAP_LIST),
 * exactly as the browser client does at startup — the server needs them populated before it
 * can call E.createGame. Idempotent: safe to call once at boot.
 */
const fs = require('fs');
const path = require('path');

const MAPS_DIR = path.join(__dirname, '..', 'public', 'maps');

function loadMaps(D, M) {
  const index = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, 'index.json'), 'utf8'));
  index.maps.forEach((id) => {
    const json = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, id + '.json'), 'utf8'));
    const m = M.buildMap(json);
    D.MAPS[m.id] = m;
    if (!D.MAP_LIST.some((e) => e.id === m.id)) {
      D.MAP_LIST.push({ id: m.id, name: m.name, blurb: m.blurb });
    }
  });
  return D.MAP_LIST.length;
}

// Validate a user-supplied map JSON before it is stored or played (ONLINE_PLAN.md §15.1, §9).
// The server never trusts a client map: it clamps size/shape, then builds the graph the same way
// the engine will (M.buildMap), which enforces axis-aligned waypoints and start/checkpoints on a
// road. Returns { ok:true, built } or { ok:false, error }. `M.buildMap` is pure — no side effects.
function validateMap(json, M) { return M.validateMap(json); }

module.exports = { loadMaps: loadMaps, validateMap: validateMap, MAPS_DIR: MAPS_DIR };
