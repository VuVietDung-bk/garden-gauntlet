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
function validateMap(json, M) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: 'map must be a JSON object' };
  if (typeof json.name !== 'string' || !json.name.trim()) return { ok: false, error: 'map needs a name' };
  if (!Array.isArray(json.start) || json.start.length !== 2) return { ok: false, error: 'start must be [x, y]' };
  if (!Array.isArray(json.paths) || json.paths.length < 1) return { ok: false, error: 'add at least one path' };
  if (json.paths.length > 200) return { ok: false, error: 'too many paths (max 200)' };
  var wps = 0;
  for (var i = 0; i < json.paths.length; i++) {
    var p = json.paths[i];
    if (!p || !Array.isArray(p.waypoints) || p.waypoints.length < 2) return { ok: false, error: 'each path needs at least 2 waypoints' };
    wps += p.waypoints.length;
  }
  if (wps > 4000) return { ok: false, error: 'too many waypoints (max 4000)' };
  var size = 0;
  try { size = JSON.stringify(json).length; } catch (e) { return { ok: false, error: 'map is not serializable' }; }
  if (size > 100000) return { ok: false, error: 'map is too large (max 100KB)' };

  var built;
  try { built = M.buildMap(json); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  if (!built.tiles || built.tiles.length < 2) return { ok: false, error: 'map has too few road tiles' };
  var startTile = built.tiles.filter(function (t) { return t.id === built.start; })[0];
  if (!startTile || !startTile.out || startTile.out.length < 1) return { ok: false, error: 'the start tile has no outgoing road (make the track a loop)' };
  return { ok: true, built: built };
}

module.exports = { loadMaps: loadMaps, validateMap: validateMap, MAPS_DIR: MAPS_DIR };
