/*
 * Persistence layer (ONLINE_PLAN.md §8, DB_PLAN.md A1+A2). Two interchangeable backends behind ONE
 * async interface, so callers (rest.js / rooms.js / auth) never change:
 *   - file / :memory:  — a tiny JSON-file store (default; zero deps; used by dev + tests).
 *   - postgres         — a free hosted DB (Supabase/Neon) gives persistence without a paid disk.
 *
 * The store is split into TWO SEGMENTS so a frequent write (a login, a finished match) never has to
 * rewrite the large blobs (A2):
 *   - CORE  — metadata: secret, users (no avatar), matches, presets, maps (no json), matchSeq.
 *   - BLOBS — the big values pulled out of the hot path: user avatars (data-URLs) and map JSON.
 * pg keeps them as two rows of gg_store (id=1 core, id=2 blobs); the file backend keeps two files
 * (db.json + db.blobs.json). Each segment flushes independently — touchLogin dirties only CORE.
 * Reads HYDRATE the blobs back onto the record, so every method returns the same shape as before.
 *
 * Backend selection (constructor):
 *   - an explicit `file` arg or GG_DB_FILE (incl. ':memory:') → file/mem (tests always pass this).
 *   - else GG_PG_URL / DATABASE_URL set → postgres.
 *   - else → default JSON files at server/.data/db.json (+ db.blobs.json).
 *
 * The in-memory `this.data` (core) + `this.blobs` are the runtime source of truth for BOTH backends;
 * writes mutate them and schedule a flush of the touched segment(s). Call `await db.init()` once at
 * boot before serving — file/mem resolve immediately; postgres connects, loads, and migrates.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

var SCHEMA_VERSION = 2;                                   // v1 = single doc, blobs inline; v2 = split
var MATCH_MAX = Number(process.env.GG_MATCH_MAX) || 1000; // A1: keep at most this many matches
var AVATAR_MAX = 200000, MAP_JSON_MAX = 200000;

function uuid() { return crypto.randomUUID(); }
function freshData() { return { schemaVersion: SCHEMA_VERSION, secret: null, users: [], matches: [], presets: [], maps: [], matchSeq: 0 }; }
function freshBlobs() { return { avatar: {}, mapJson: {} }; }
function blobPath(file) { return String(file).replace(/\.json$/i, '') + '.blobs.json'; }
function roomsPath(file) { return String(file).replace(/\.json$/i, '') + '.rooms.json'; }

// Pull inline blobs (v1) OUT of a core doc into a blobs object, stripping them from the doc. Safe to
// call on an already-split (v2) doc — the fields are simply absent, so it is a no-op there.
function extractBlobs(doc) {
  var blobs = freshBlobs();
  (doc.users || []).forEach(function (u) {
    if (u.avatar !== undefined) { if (u.avatar != null) blobs.avatar[u.id] = u.avatar; delete u.avatar; }
  });
  (doc.maps || []).forEach(function (m) {
    if (m.json !== undefined) { if (m.json != null) blobs.mapJson[m.id] = m.json; delete m.json; }
  });
  return blobs;
}

function Db(file, opts) {
  opts = opts || {};
  this.data = freshData();
  this.blobs = freshBlobs();
  this.roomsDoc = [];                                     // C1: live-room snapshot for restart resume
  this._flushTimer = null; this._flushing = false;
  this._dirtyCore = false; this._dirtyBlobs = false; this._dirtyRooms = false;
  this._flushDelay = opts.flushDelay || Number(process.env.GG_PG_FLUSH_MS) || 400;

  var explicitFile = file || process.env.GG_DB_FILE;
  var pgUrl = opts.pgUrl || process.env.GG_PG_URL || process.env.DATABASE_URL || null;
  if (explicitFile) {
    this.mode = explicitFile === ':memory:' ? 'mem' : 'file';
    this.file = explicitFile;
  } else if (pgUrl || opts.pgClient) {
    this.mode = 'pg';
    this.pgUrl = pgUrl;
    this._pgClient = opts.pgClient || null;   // injectable (tests use a fake client)
  } else {
    this.mode = 'file';
    this.file = path.join(__dirname, '.data', 'db.json');
  }
  this.mem = this.mode === 'mem';
  if (this.mode === 'file') { this.blobFile = blobPath(this.file); this.roomsFile = roomsPath(this.file); }

  if (this.mode !== 'pg') {
    this._load();
    if (!this.data.secret) { this.data.secret = crypto.randomBytes(32).toString('hex'); this._dirtyCore = true; }
    this._flush();   // persist a freshly-generated secret and/or a v1→v2 migration (mem: no-op)
  }
}

// Async boot. Resolve immediately for file/mem (already loaded); for postgres connect, ensure the
// table exists, load both segment rows, migrate a legacy single-doc if needed.
Db.prototype.init = function () {
  var self = this;
  if (this.mode !== 'pg') return Promise.resolve();
  return this._pgConnect()
    .then(function () { return self._pgQuery('CREATE TABLE IF NOT EXISTS gg_store (id int PRIMARY KEY, doc jsonb NOT NULL)', []); })
    .then(function () { return self._pgQuery('SELECT id, doc FROM gg_store WHERE id IN (1, 2, 3)', []); })
    .then(function (res) {
      var rows = (res && res.rows) || res || [], byId = {};
      rows.forEach(function (r) { var d = r.doc; if (typeof d === 'string') d = JSON.parse(d); byId[r.id] = d; });
      var core = byId[1];
      if (core && core.schemaVersion === SCHEMA_VERSION) {
        self.data = Object.assign(freshData(), core);
        self.blobs = byId[2] ? Object.assign(freshBlobs(), byId[2]) : freshBlobs();
      } else if (core) {                                     // legacy v1 single-row doc → split it
        self.blobs = extractBlobs(core); core.schemaVersion = SCHEMA_VERSION;
        self.data = Object.assign(freshData(), core);
      }
      self.roomsDoc = Array.isArray(byId[3]) ? byId[3] : [];
      if (!self.data.secret) self.data.secret = crypto.randomBytes(32).toString('hex');
      self._dirtyCore = true; self._dirtyBlobs = true;       // ensure the metadata rows exist post-boot
      return self._pgFlushNow();
    });
};

Db.prototype._pgConnect = function () {
  if (this._pgClient) return Promise.resolve();           // injected (tests)
  var pg = require('pg');                                   // only required when actually using postgres
  var ssl = process.env.GG_PG_SSL === 'false' ? false : { rejectUnauthorized: false };
  this._pool = new pg.Pool({ connectionString: this.pgUrl, ssl: ssl, max: 4 });
  this._pgClient = this._pool;                              // Pool exposes .query
  return Promise.resolve();
};
Db.prototype._pgQuery = function (sql, params) { return this._pgClient.query(sql, params || []); };
Db.prototype._pgUpsert = function (id, obj) {
  return this._pgQuery('INSERT INTO gg_store (id, doc) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET doc = $2', [id, JSON.stringify(obj)]);
};

// Upsert whichever segments are dirty NOW. Coalesces overlapping writes so we never lose the latest
// data, and only writes the segment(s) that actually changed (A2: a login won't rewrite avatars).
Db.prototype._pgFlushNow = function () {
  var self = this;
  this._flushing = true;
  var writes = [];
  if (this._dirtyCore) { this._dirtyCore = false; writes.push(this._pgUpsert(1, this.data)); }
  if (this._dirtyBlobs) { this._dirtyBlobs = false; writes.push(this._pgUpsert(2, this.blobs)); }
  if (this._dirtyRooms) { this._dirtyRooms = false; writes.push(this._pgUpsert(3, this.roomsDoc)); }
  return Promise.all(writes)
    .then(function () { self._flushing = false; if (self._dirtyCore || self._dirtyBlobs || self._dirtyRooms) return self._pgFlushNow(); })
    .catch(function () { self._flushing = false; /* best effort; data stays in memory */ });
};

Db.prototype._load = function () {
  if (this.mode !== 'file') return;
  try {
    if (!fs.existsSync(this.file)) return;
    var core = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (core.schemaVersion === SCHEMA_VERSION) {
      this.data = Object.assign(freshData(), core);
      if (fs.existsSync(this.blobFile)) this.blobs = Object.assign(freshBlobs(), JSON.parse(fs.readFileSync(this.blobFile, 'utf8')));
    } else {                                                 // legacy v1 file with inline blobs → split
      this.blobs = extractBlobs(core); core.schemaVersion = SCHEMA_VERSION;
      this.data = Object.assign(freshData(), core);
      this._dirtyCore = true; this._dirtyBlobs = true;       // persist the migrated split on first flush
    }
    if (fs.existsSync(this.roomsFile)) { var rd = JSON.parse(fs.readFileSync(this.roomsFile, 'utf8')); if (Array.isArray(rd)) this.roomsDoc = rd; }
  } catch (e) { /* corrupt/missing -> start fresh */ }
};

Db.prototype._writeFile = function (fp, obj) {
  try {
    var dir = path.dirname(fp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    var tmp = fp + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, fp);
  } catch (e) { /* best effort */ }
};

// Mark a segment dirty ('core' | 'blobs') and schedule/perform its flush. No arg = flush whatever is
// already dirty (used at boot). mem never persists; pg debounces; file writes the dirty segment now.
Db.prototype._flush = function (seg) {
  if (seg === 'core') this._dirtyCore = true;
  else if (seg === 'blobs') this._dirtyBlobs = true;
  else if (seg === 'rooms') this._dirtyRooms = true;
  if (this.mode === 'mem') { this._dirtyCore = this._dirtyBlobs = this._dirtyRooms = false; return; }
  if (this.mode === 'pg') {
    if (this._flushTimer || this._flushing) return;          // already scheduled / in-flight; flags remembered
    var self = this;
    this._flushTimer = setTimeout(function () { self._flushTimer = null; self._pgFlushNow(); }, this._flushDelay);
    return;
  }
  if (this._dirtyCore) { this._writeFile(this.file, this.data); this._dirtyCore = false; }
  if (this._dirtyBlobs) { this._writeFile(this.blobFile, this.blobs); this._dirtyBlobs = false; }
  if (this._dirtyRooms) { this._writeFile(this.roomsFile, this.roomsDoc); this._dirtyRooms = false; }
};

// The signing secret for auth tokens. Prefer GG_SECRET (set it in production so tokens stay valid
// across redeploys and the secret never lives on disk); otherwise fall back to a persisted random
// one (fine for local/dev).
Db.prototype.secret = function () { return process.env.GG_SECRET || this.data.secret; };

// ---- hydration: reattach the blob to a record so callers see the same shape as before ----
Db.prototype._hydrateUser = function (u) {
  if (!u) return null;
  var av = this.blobs.avatar[u.id];
  return Object.assign({}, u, { avatar: av != null ? av : null });
};
Db.prototype._hydrateMap = function (m) {
  if (!m) return null;
  var j = this.blobs.mapJson[m.id];
  return Object.assign({}, m, { json: j != null ? j : null });
};

// ---- users ----
Db.prototype.findUserByEmail = function (email) {
  var e = String(email || '').toLowerCase(), self = this;
  return Promise.resolve(self._hydrateUser(this.data.users.filter(function (u) { return u.email === e; })[0]));
};
Db.prototype.findUserById = function (id) {
  var self = this;
  return Promise.resolve(self._hydrateUser(this.data.users.filter(function (u) { return u.id === id; })[0]));
};
Db.prototype.createUser = function (u) {
  var now = Date.now();
  var user = {
    id: uuid(), email: String(u.email).toLowerCase(), passHash: u.passHash, salt: u.salt,
    displayName: u.displayName, createdAt: now, updatedAt: now, lastLogin: now
  };
  this.data.users.push(user); this._flush('core');
  if (typeof u.avatar === 'string') { this.blobs.avatar[user.id] = u.avatar.slice(0, AVATAR_MAX); this._flush('blobs'); }
  return Promise.resolve(this._hydrateUser(user));
};
Db.prototype.touchLogin = function (id) {                    // hot path — dirties CORE only (A2)
  var u = this.data.users.filter(function (x) { return x.id === id; })[0];
  if (u) { u.lastLogin = u.updatedAt = Date.now(); this._flush('core'); }
  return Promise.resolve();
};
// Profile edit (§8): display name (core) + avatar (blob). Each dirties only its own segment.
Db.prototype.updateUser = function (id, patch) {
  var u = this.data.users.filter(function (x) { return x.id === id; })[0];
  if (!u) return Promise.resolve(null);
  var touched = false;
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) { u.displayName = patch.displayName.trim().slice(0, 24); touched = true; }
  if (typeof patch.avatar === 'string') { this.blobs.avatar[id] = patch.avatar.slice(0, AVATAR_MAX); this._flush('blobs'); touched = true; }
  if (touched) { u.updatedAt = Date.now(); this._flush('core'); }
  return Promise.resolve(this._hydrateUser(u));
};

// ---- match history (§9) ----
Db.prototype.addMatch = function (m) {
  var now = Date.now();
  var rec = Object.assign({ id: ++this.data.matchSeq, at: now, createdAt: now }, m);  // `at` kept for back-compat
  this.data.matches.push(rec);
  if (this.data.matches.length > MATCH_MAX) this.data.matches = this.data.matches.slice(-MATCH_MAX); // A1: bound growth
  this._flush('core');
  return Promise.resolve(rec);
};
// Matches a given user took part in, newest first.
Db.prototype.listMatchesForUser = function (userId, limit) {
  var out = this.data.matches.filter(function (m) {
    return (m.players || []).some(function (p) { return p.userId === userId; });
  }).slice().sort(function (a, b) { return b.id - a.id; });
  return Promise.resolve(out.slice(0, limit || 50));
};

// ---- config presets (§9) — no blobs ----
Db.prototype.listPresets = function (ownerId) {
  return Promise.resolve(this.data.presets.filter(function (p) { return p.ownerId === ownerId; })
    .slice().sort(function (a, b) { return b.createdAt - a.createdAt; }));
};
Db.prototype.listPublicPresets = function (limit) {
  return Promise.resolve(this.data.presets.filter(function (p) { return p.isPublic; })
    .slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).slice(0, limit || 50));
};
Db.prototype.createPreset = function (p) {
  var now = Date.now();
  var rec = { id: uuid(), ownerId: p.ownerId, name: String(p.name || 'Preset').slice(0, 60), config: p.config || {}, isPublic: !!p.isPublic, createdAt: now, updatedAt: now };
  this.data.presets.push(rec); this._flush('core');
  return Promise.resolve(rec);
};
Db.prototype.setPresetPublic = function (id, ownerId, isPublic) {
  var p = this.data.presets.filter(function (x) { return x.id === id && x.ownerId === ownerId; })[0];
  if (!p) return Promise.resolve(null);
  p.isPublic = !!isPublic; p.updatedAt = Date.now(); this._flush('core');
  return Promise.resolve(p);
};
Db.prototype.deletePreset = function (id, ownerId) {
  var before = this.data.presets.length;
  this.data.presets = this.data.presets.filter(function (p) { return !(p.id === id && p.ownerId === ownerId); });
  var removed = this.data.presets.length < before;
  if (removed) this._flush('core');
  return Promise.resolve(removed);
};

// ---- custom maps (§15.1) — the raw map JSON is a BLOB; metadata stays in core ----
Db.prototype.createMap = function (m) {
  var rec = {
    id: uuid(), ownerId: m.ownerId, ownerName: m.ownerName || null,
    name: String(m.name || 'Untitled map').slice(0, 60),
    isPublic: !!m.isPublic, createdAt: Date.now(), updatedAt: Date.now()
  };
  this.data.maps.push(rec); this._flush('core');
  if (m.json != null) { this.blobs.mapJson[rec.id] = m.json; this._flush('blobs'); }
  return Promise.resolve(this._hydrateMap(rec));
};
Db.prototype.getMap = function (id) {
  return Promise.resolve(this._hydrateMap(this.data.maps.filter(function (m) { return m.id === id; })[0]));
};
Db.prototype.listMapsForUser = function (ownerId) {
  var self = this;
  return Promise.resolve(this.data.maps.filter(function (m) { return m.ownerId === ownerId; })
    .slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; }).map(function (m) { return self._hydrateMap(m); }));
};
Db.prototype.listPublicMaps = function (limit) {
  var self = this;
  return Promise.resolve(this.data.maps.filter(function (m) { return m.isPublic; })
    .slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; }).slice(0, limit || 100).map(function (m) { return self._hydrateMap(m); }));
};
Db.prototype.updateMap = function (id, ownerId, patch) {
  var m = this.data.maps.filter(function (x) { return x.id === id && x.ownerId === ownerId; })[0];
  if (!m) return Promise.resolve(null);
  if (typeof patch.name === 'string' && patch.name.trim()) m.name = patch.name.trim().slice(0, 60);
  if (typeof patch.isPublic === 'boolean') m.isPublic = patch.isPublic;
  m.updatedAt = Date.now(); this._flush('core');
  if (patch.json !== undefined) { this.blobs.mapJson[id] = patch.json; this._flush('blobs'); }
  return Promise.resolve(this._hydrateMap(m));
};
Db.prototype.deleteMap = function (id, ownerId) {
  var before = this.data.maps.length;
  this.data.maps = this.data.maps.filter(function (m) { return !(m.id === id && m.ownerId === ownerId); });
  var removed = this.data.maps.length < before;
  if (removed) { delete this.blobs.mapJson[id]; this._flush('core'); this._flush('blobs'); }
  return Promise.resolve(removed);
};

// ---- live-room snapshot (C1) — its own segment, so frequent game-state snapshots never rewrite
// users/matches/blobs. The RoomManager throttles how often it calls this; the flush is debounced. ----
Db.prototype.saveRooms = function (arr) { this.roomsDoc = Array.isArray(arr) ? arr : []; this._flush('rooms'); return Promise.resolve(); };
Db.prototype.loadRooms = function () { return this.roomsDoc || []; };

module.exports = { Db: Db, uuid: uuid };
