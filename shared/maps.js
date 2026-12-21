/*
 * Garden Gauntlet — map loader.
 * Maps are plain JSON under public/maps/. Edit them to make your own board.
 *
 * Schema (see maps/small.json):
 * {
 *   "id": "small",
 *   "name": "Sprout Yard",
 *   "blurb": "shown on the setup card",
 *   "requireCheckpoints": true,        // a lap only counts once every checkpoint is visited
 *   "start": [x, y],
 *   "checkpoints": [[x, y], ...],
 *   "paths": [                          // roads are ONE-WAY, in waypoint order
 *     { "waypoints": [[x,y], [x,y], ...], "closed": false }
 *   ]
 * }
 * Consecutive waypoints must share a row or a column (axis-aligned); the loader
 * fills in every cell between them. Two paths that share a cell join there:
 * a shared cell with 2 outgoing roads becomes a fork, with 2 incoming a merge.
 */
(function (root) {
  'use strict';
  var D = (typeof require !== 'undefined') ? require('./data.js') : root.GGData;

  function keyOf(x, y) { return x + ',' + y; }

  function expandWaypoints(wps, closed) {
    var list = closed ? wps.concat([wps[0]]) : wps;
    var pts = [];
    for (var i = 0; i < list.length - 1; i++) {
      var a = list[i], b = list[i + 1];
      var dx = Math.sign(b[0] - a[0]), dy = Math.sign(b[1] - a[1]);
      if (dx !== 0 && dy !== 0) throw new Error('Waypoints must be axis-aligned: ' + JSON.stringify(a) + '->' + JSON.stringify(b));
      var x = a[0], y = a[1];
      if (i === 0) pts.push([x, y]);
      var guard = 0;
      while ((x !== b[0] || y !== b[1]) && guard++ < 10000) { x += dx; y += dy; pts.push([x, y]); }
    }
    if (closed && pts.length > 1) {
      var f = pts[0], l = pts[pts.length - 1];
      if (f[0] === l[0] && f[1] === l[1]) pts.pop();
    }
    return pts;
  }

  function buildMap(json) {
    var tileMap = {}, order = [], nextId = 0;
    function get(x, y) {
      var k = keyOf(x, y), t = tileMap[k];
      if (!t) { t = { id: 't' + (nextId++), x: x, y: y, out: {}, kind: 'path' }; tileMap[k] = t; order.push(t); }
      return t;
    }
    (json.paths || []).forEach(function (p) {
      var pts = expandWaypoints(p.waypoints, !!p.closed);
      for (var i = 0; i < pts.length - 1; i++) {
        var a = get(pts[i][0], pts[i][1]), b = get(pts[i + 1][0], pts[i + 1][1]);
        if (a.id !== b.id) a.out[b.id] = true;
      }
      if (p.closed) {
        var last = get(pts[pts.length - 1][0], pts[pts.length - 1][1]), first = get(pts[0][0], pts[0][1]);
        if (last.id !== first.id) last.out[first.id] = true;
      }
    });

    var tiles = order.map(function (t) { return { id: t.id, x: t.x, y: t.y, out: Object.keys(t.out), kind: 'path' }; });
    var byCoord = {};
    tiles.forEach(function (t) { byCoord[keyOf(t.x, t.y)] = t; });

    var startTile = byCoord[keyOf(json.start[0], json.start[1])];
    if (!startTile) throw new Error(json.id + ': start ' + JSON.stringify(json.start) + ' is not on a road');
    startTile.kind = 'start';
    var checkpoints = [];
    (json.checkpoints || []).forEach(function (c) {
      var t = byCoord[keyOf(c[0], c[1])];
      if (!t) throw new Error(json.id + ': checkpoint ' + JSON.stringify(c) + ' is not on a road');
      t.kind = 'checkpoint'; checkpoints.push(t.id);
    });

    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    tiles.forEach(function (t) {
      if (t.x < minX) minX = t.x; if (t.y < minY) minY = t.y;
      if (t.x > maxX) maxX = t.x; if (t.y > maxY) maxY = t.y;
    });
    minX -= 2; minY -= 2; maxX += 2; maxY += 2;

    // buildable plots: non-road cells within plotReach of a road
    var pathSet = {};
    tiles.forEach(function (t) { pathSet[keyOf(t.x, t.y)] = true; });
    var reach = D.CONFIG.plotReach, plots = [];
    for (var x = minX; x <= maxX; x++) {
      for (var y = minY; y <= maxY; y++) {
        if (pathSet[keyOf(x, y)]) continue;
        var near = false;
        for (var dx = -reach; dx <= reach && !near; dx++) {
          for (var dy = -reach; dy <= reach && !near; dy++) if (pathSet[keyOf(x + dx, y + dy)]) near = true;
        }
        if (near) plots.push({ id: 'p' + plots.length, x: x, y: y });
      }
    }

    return {
      id: json.id, name: json.name, blurb: json.blurb || '',
      requireCheckpoints: json.requireCheckpoints !== false,
      tiles: tiles, start: startTile.id, checkpoints: checkpoints, plots: plots,
      bounds: { minX: minX, minY: minY, maxX: maxX, maxY: maxY }
    };
  }

  // Fetch maps/index.json then every listed map file. Fills GGData.MAPS / MAP_LIST.
  function loadMaps() {
    return fetch('maps/index.json')
      .then(function (r) { if (!r.ok) throw new Error('maps/index.json ' + r.status); return r.json(); })
      .then(function (idx) {
        return Promise.all(idx.maps.map(function (id) {
          return fetch('maps/' + id + '.json').then(function (r) {
            if (!r.ok) throw new Error('maps/' + id + '.json ' + r.status);
            return r.json();
          });
        }));
      })
      .then(function (list) {
        D.MAPS = {}; D.MAP_LIST = [];
        list.forEach(function (json) {
          var m = buildMap(json);
          D.MAPS[m.id] = m;
          D.MAP_LIST.push({ id: m.id, name: m.name, blurb: m.blurb });
        });
        return D.MAPS;
      });
  }

  function validateMap(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: 'map must be a JSON object' };
    if (typeof json.name !== 'string' || !json.name.trim()) return { ok: false, error: 'map needs a name' };
    function coordinate(cell) { return Array.isArray(cell) && cell.length === 2 && cell.every(Number.isSafeInteger); }
    if (!coordinate(json.start)) return { ok: false, error: 'start must be an integer [x, y] cell' };
    if (json.checkpoints != null && (!Array.isArray(json.checkpoints) || !json.checkpoints.every(coordinate))) {
      return { ok: false, error: 'checkpoints must be integer [x, y] cells' };
    }
    if (!Array.isArray(json.paths) || json.paths.length < 1) return { ok: false, error: 'add at least one path' };
    if (json.paths.length > 200) return { ok: false, error: 'too many paths (max 200)' };
    var wps = 0;
    for (var i = 0; i < json.paths.length; i++) {
      var p = json.paths[i];
      if (!p || !Array.isArray(p.waypoints) || p.waypoints.length < 2) return { ok: false, error: 'each path needs at least 2 waypoints' };
      if (!p.waypoints.every(coordinate)) return { ok: false, error: 'waypoints must be integer [x, y] cells' };
      wps += p.waypoints.length;
    }
    if (wps > 4000) return { ok: false, error: 'too many waypoints (max 4000)' };
    var size = 0;
    try { size = JSON.stringify(json).length; } catch (e) { return { ok: false, error: 'map is not serializable' }; }
    if (size > 100000) return { ok: false, error: 'map is too large (max 100KB)' };

    var built;
    try { built = buildMap(json); }
    catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    if (!built.tiles || built.tiles.length < 2) return { ok: false, error: 'map has too few road tiles' };
    var startTile = built.tiles.filter(function (t) { return t.id === built.start; })[0];
    if (!startTile || !startTile.out || startTile.out.length < 1) return { ok: false, error: 'the start tile has no outgoing road (make the track a loop)' };
    return { ok: true, built: built };
  }

  var API = { buildMap: buildMap, validateMap: validateMap, loadMaps: loadMaps, expandWaypoints: expandWaypoints };
  root.GGMaps = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof self !== 'undefined' ? self : this);
