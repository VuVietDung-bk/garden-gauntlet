/*
 * Persistence layer (ONLINE_PLAN.md §8). Portable-first: a tiny JSON-file store with an ASYNC
 * interface, so a Postgres adapter can drop in later without touching callers. Zero new deps —
 * fits the repo's no-install ethos and runs/tests headless with no external service.
 *
 * The schema mirrors §8.2: users, match_history, config_presets. (custom_maps -> 2c.)
 * Set GG_DB_FILE to choose the file; ':memory:' keeps everything in RAM (tests).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function uuid() { return crypto.randomUUID(); }

function Db(file) {
  this.file = file || process.env.GG_DB_FILE || path.join(__dirname, '.data', 'db.json');
  this.mem = this.file === ':memory:';
  this.data = { secret: null, users: [], matches: [], presets: [], maps: [], matchSeq: 0 };
  this._load();
  if (!this.data.secret) { this.data.secret = crypto.randomBytes(32).toString('hex'); this._flush(); }
}

Db.prototype._load = function () {
  if (this.mem) return;
  try {
    if (fs.existsSync(this.file)) {
      var raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = Object.assign(this.data, raw);
    }
  } catch (e) { /* corrupt/missing -> start fresh */ }
};

Db.prototype._flush = function () {
  if (this.mem) return;
  try {
    var dir = path.dirname(this.file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    var tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);        // atomic-ish replace
  } catch (e) { /* best effort */ }
};

// The signing secret for auth tokens. Prefer GG_SECRET (set it in production so tokens stay valid
// across redeploys and the secret never lives on disk); otherwise fall back to a persisted random
// one (fine for local/dev).
Db.prototype.secret = function () { return process.env.GG_SECRET || this.data.secret; };

// ---- users ----
Db.prototype.findUserByEmail = function (email) {
  var e = String(email || '').toLowerCase();
  return Promise.resolve(this.data.users.filter(function (u) { return u.email === e; })[0] || null);
};
Db.prototype.findUserById = function (id) {
  return Promise.resolve(this.data.users.filter(function (u) { return u.id === id; })[0] || null);
};
Db.prototype.createUser = function (u) {
  var user = {
    id: uuid(), email: String(u.email).toLowerCase(), passHash: u.passHash, salt: u.salt,
    displayName: u.displayName, avatar: u.avatar || null,
    createdAt: Date.now(), lastLogin: Date.now()
  };
  this.data.users.push(user); this._flush();
  return Promise.resolve(user);
};
Db.prototype.touchLogin = function (id) {
  var u = this.data.users.filter(function (x) { return x.id === id; })[0];
  if (u) { u.lastLogin = Date.now(); this._flush(); }
  return Promise.resolve();
};
// Profile edit (§8): display name + avatar (emoji or a small data-URL). Persisted to the store.
Db.prototype.updateUser = function (id, patch) {
  var u = this.data.users.filter(function (x) { return x.id === id; })[0];
  if (!u) return Promise.resolve(null);
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) u.displayName = patch.displayName.trim().slice(0, 24);
  if (typeof patch.avatar === 'string') u.avatar = patch.avatar.slice(0, 200000);   // 64px jpeg data-URL fits easily
  this._flush();
  return Promise.resolve(u);
};

// ---- match history (§9) ----
Db.prototype.addMatch = function (m) {
  var rec = Object.assign({ id: ++this.data.matchSeq, at: Date.now() }, m);
  this.data.matches.push(rec); this._flush();
  return Promise.resolve(rec);
};
// Matches a given user took part in, newest first.
Db.prototype.listMatchesForUser = function (userId, limit) {
  var out = this.data.matches.filter(function (m) {
    return (m.players || []).some(function (p) { return p.userId === userId; });
  }).slice().sort(function (a, b) { return b.id - a.id; });
  return Promise.resolve(out.slice(0, limit || 50));
};

// ---- config presets (§9) ----
Db.prototype.listPresets = function (ownerId) {
  return Promise.resolve(this.data.presets.filter(function (p) { return p.ownerId === ownerId; })
    .slice().sort(function (a, b) { return b.createdAt - a.createdAt; }));
};
// Presets other people shared publicly (§15.1), newest first, capped.
Db.prototype.listPublicPresets = function (limit) {
  return Promise.resolve(this.data.presets.filter(function (p) { return p.isPublic; })
    .slice().sort(function (a, b) { return b.createdAt - a.createdAt; }).slice(0, limit || 50));
};
Db.prototype.createPreset = function (p) {
  var rec = { id: uuid(), ownerId: p.ownerId, name: String(p.name || 'Preset').slice(0, 60), config: p.config || {}, isPublic: !!p.isPublic, createdAt: Date.now() };
  this.data.presets.push(rec); this._flush();
  return Promise.resolve(rec);
};
Db.prototype.setPresetPublic = function (id, ownerId, isPublic) {
  var p = this.data.presets.filter(function (x) { return x.id === id && x.ownerId === ownerId; })[0];
  if (!p) return Promise.resolve(null);
  p.isPublic = !!isPublic; this._flush();
  return Promise.resolve(p);
};
Db.prototype.deletePreset = function (id, ownerId) {
  var before = this.data.presets.length;
  this.data.presets = this.data.presets.filter(function (p) { return !(p.id === id && p.ownerId === ownerId); });
  var removed = this.data.presets.length < before;
  if (removed) this._flush();
  return Promise.resolve(removed);
};

// ---- custom maps (§15.1) ----
// A map record stores the raw map JSON (validated by the server before it lands here). The
// engine builds the graph from `json` on demand; sharing is just an `isPublic` flag.
Db.prototype.createMap = function (m) {
  var rec = {
    id: uuid(), ownerId: m.ownerId, ownerName: m.ownerName || null,
    name: String(m.name || 'Untitled map').slice(0, 60), json: m.json,
    isPublic: !!m.isPublic, createdAt: Date.now(), updatedAt: Date.now()
  };
  this.data.maps.push(rec); this._flush();
  return Promise.resolve(rec);
};
Db.prototype.getMap = function (id) {
  return Promise.resolve(this.data.maps.filter(function (m) { return m.id === id; })[0] || null);
};
Db.prototype.listMapsForUser = function (ownerId) {
  return Promise.resolve(this.data.maps.filter(function (m) { return m.ownerId === ownerId; })
    .slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; }));
};
Db.prototype.listPublicMaps = function (limit) {
  return Promise.resolve(this.data.maps.filter(function (m) { return m.isPublic; })
    .slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; }).slice(0, limit || 100));
};
Db.prototype.updateMap = function (id, ownerId, patch) {
  var m = this.data.maps.filter(function (x) { return x.id === id && x.ownerId === ownerId; })[0];
  if (!m) return Promise.resolve(null);
  if (typeof patch.name === 'string' && patch.name.trim()) m.name = patch.name.trim().slice(0, 60);
  if (patch.json !== undefined) m.json = patch.json;
  if (typeof patch.isPublic === 'boolean') m.isPublic = patch.isPublic;
  m.updatedAt = Date.now(); this._flush();
  return Promise.resolve(m);
};
Db.prototype.deleteMap = function (id, ownerId) {
  var before = this.data.maps.length;
  this.data.maps = this.data.maps.filter(function (m) { return !(m.id === id && m.ownerId === ownerId); });
  var removed = this.data.maps.length < before;
  if (removed) this._flush();
  return Promise.resolve(removed);
};

module.exports = { Db: Db, uuid: uuid };
