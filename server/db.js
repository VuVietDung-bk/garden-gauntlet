/*
 * Db selects a backend while keeping the async persistence interface used by REST and rooms.
 * The local backend stores metadata, large blobs and live-room snapshots in separate JSON files.
 * Postgres reads and writes relational tables through db-postgres.js.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PostgresStore } = require('./db-postgres');

var SCHEMA_VERSION = 2;                                   // v1 = single doc, blobs inline; v2 = split
var MATCH_MAX = Math.max(1, Math.floor(Number(process.env.GG_MATCH_MAX) || 1000));
var AVATAR_MAX = 200000;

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

function Db(file) {
  var explicitFile = file || process.env.GG_DB_FILE;
  var pgUrl = process.env.GG_PG_URL || process.env.DATABASE_URL;
  if (!explicitFile && pgUrl) return new PostgresStore(pgUrl, { matchMax: MATCH_MAX, avatarMax: AVATAR_MAX });

  this.data = freshData();
  this.blobs = freshBlobs();
  this.roomsDoc = [];
  this.file = explicitFile || path.join(__dirname, '.data', 'db.json');
  this.mem = this.file === ':memory:';
  this.mode = this.mem ? 'mem' : 'file';
  this.blobFile = blobPath(this.file);
  this.roomsFile = roomsPath(this.file);
  this.campaignFile = String(this.file).replace(/\.json$/i, '') + '.campaign.json';

  this._load();
  if (!this.data.secret) {
    this.data.secret = crypto.randomBytes(32).toString('hex');
    this._dirtyCore = true;
  }
  this._flush();
}

Db.prototype.init = function () { return this.recoverCampaignResults(); };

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

// Flush the dirty file segments. An argument also marks that segment dirty.
Db.prototype._flush = function (seg) {
  if (seg === 'core') this._dirtyCore = true;
  else if (seg === 'blobs') this._dirtyBlobs = true;
  else if (seg === 'rooms') this._dirtyRooms = true;
  if (this.mode === 'mem') { this._dirtyCore = this._dirtyBlobs = this._dirtyRooms = false; return; }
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
  var email = String(u.email).toLowerCase();
  if (this.data.users.some(function (existing) { return existing.email === email; })) return Promise.resolve(null);
  var now = Date.now();
  var user = {
    id: uuid(), email: email, passHash: u.passHash, salt: u.salt,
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
// users/matches/blobs. The RoomManager throttles how often it calls this. ----
Db.prototype.saveRooms = function (arr, options) {
  var saved = JSON.parse(JSON.stringify(Array.isArray(arr) ? arr : []));
  if (options && options.durable && !this.mem) {
    try { require('./campaign-file').write(this.roomsFile, saved); this.roomsDoc = saved; return Promise.resolve(); }
    catch (error) { return Promise.reject(error); }
  }
  this.roomsDoc = saved; this._flush('rooms'); return Promise.resolve();
};
Db.prototype.loadRooms = function () { return this.roomsDoc || []; };

require('./campaign-file').install(Db);
module.exports = { Db: Db, uuid: uuid };
