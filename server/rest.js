const timing = require('./campaign-timing');
/*
 * REST endpoints (ONLINE_PLAN.md §8.1, §9) over the built-in http server — no Express.
 *   POST /auth/register  {email,password,displayName,avatar}  -> {user, accessToken, refreshToken}
 *   POST /auth/login     {email,password}                     -> {user, accessToken, refreshToken}
 *   POST /auth/refresh   {refreshToken}                       -> {accessToken}
 *   POST /auth/logout                                         -> {ok:true}  (stateless; client drops tokens)
 *   GET  /me             (Bearer access)                      -> {user}
 *   GET  /matches        (Bearer access)                      -> {matches}   history for this user
 *   GET  /presets        (Bearer access)                      -> {presets}
 *   POST /presets        (Bearer access) {name, config}       -> {preset}
 *   DELETE /presets/:id  (Bearer access)                      -> {ok:true}
 *
 * Usage from index.js:  if (rest.owns(url)) { rest.handle(req, res); return; }
 */
const auth = require('./auth');
const ratelimit = require('./ratelimit');
const M = require('../shared/maps.js');
const { validateMap } = require('./maps-loader');

var OWNED = /^\/(auth\/|me$|matches$|presets|maps|campaign\/(progress$|attempts\/))/;

// Wire shape for a map record — drops the internal ownerId, keeps a display name.
function mapWire(m) {
  return { id: m.id, name: m.name, ownerName: m.ownerName || null, isPublic: !!m.isPublic,
    json: m.json, createdAt: m.createdAt, updatedAt: m.updatedAt };
}

function createRest(db) {
  // NB: read db.secret() per request (not cached) — with the Postgres backend the secret is only
  // loaded after db.init(), which runs after createRest().
  // Brute-force guard for the auth endpoints (§15.4): N attempts per window, per client IP.
  var authLimiter = ratelimit.slidingWindow({
    limit: Number(process.env.GG_RL_AUTH) || 10,
    windowMs: Number(process.env.GG_RL_AUTH_MS) || 60000
  });

  function sendJson(res, code, obj) {
    var body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  }
  function readBody(req) {
    return new Promise(function (resolve) {
      var data = '';
      req.on('data', function (c) { data += c; if (data.length > 1e6) req.destroy(); });
      req.on('end', function () { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve(null); } });
      req.on('error', function () { resolve(null); });
    });
  }
  function bearer(req) { var h = req.headers['authorization'] || ''; var m = /^Bearer (.+)$/.exec(h); return m ? m[1] : null; }
  function currentUser(req) {
    var tok = bearer(req);
    var p = tok && auth.verify(tok, db.secret());
    if (!p || p.typ !== 'access') return Promise.resolve(null);
    return db.findUserById(p.sub);
  }
  function issue(user) {
    var secret = db.secret();
    return { user: auth.publicUser(user), accessToken: auth.accessToken(user, secret), refreshToken: auth.refreshToken(user, secret) };
  }

  // Note: the static built-in maps live at /maps/*.json — those must NOT be routed to REST.
  // The custom-map API is /maps and /maps/<uuid> (never a .json path).
  function owns(url) {
    if (/^\/maps\/.*\.json$/i.test(url)) return false;
    return OWNED.test(url);
  }

  async function handle(req, res) {
    var url = req.url.split('?')[0];
    var method = req.method;
    try {
      // Throttle the credential endpoints before doing any work (§15.4). Read paths (/me,
      // /matches, /presets) are token-gated already and left un-throttled.
      if (url.indexOf('/auth/') === 0 && method === 'POST' && url !== '/auth/logout') {
        if (!authLimiter.hit(ratelimit.clientIp(req))) return sendJson(res, 429, { error: 'too_many', msg: 'too many attempts, try again shortly' });
      }
      if (url === '/auth/register' && method === 'POST') {
        var b = await readBody(req);
        if (!b) return sendJson(res, 400, { error: 'bad_json' });
        if (!auth.validEmail(b.email)) return sendJson(res, 400, { error: 'bad_email' });
        if (typeof b.password !== 'string' || b.password.length < 6) return sendJson(res, 400, { error: 'weak_password', msg: 'at least 6 characters' });
        var name = (typeof b.displayName === 'string' && b.displayName.trim()) ? b.displayName.trim().slice(0, 24) : b.email.split('@')[0].slice(0, 24);
        if (await db.findUserByEmail(b.email)) return sendJson(res, 409, { error: 'email_taken' });
        var hp = auth.hashPassword(b.password);
        var user = await db.createUser({ email: b.email, passHash: hp.hash, salt: hp.salt, displayName: name, avatar: b.avatar || null });
        if (!user) return sendJson(res, 409, { error: 'email_taken' });
        return sendJson(res, 201, issue(user));
      }
      if (url === '/auth/login' && method === 'POST') {
        var lb = await readBody(req);
        if (!lb) return sendJson(res, 400, { error: 'bad_json' });
        var u = await db.findUserByEmail(lb.email);
        if (!u || !auth.verifyPassword(lb.password, u.passHash, u.salt)) return sendJson(res, 401, { error: 'bad_credentials' });
        await db.touchLogin(u.id);
        return sendJson(res, 200, issue(u));
      }
      if (url === '/auth/refresh' && method === 'POST') {
        var rb = await readBody(req);
        var rp = rb && rb.refreshToken && auth.verify(rb.refreshToken, db.secret());
        if (!rp || rp.typ !== 'refresh') return sendJson(res, 401, { error: 'bad_refresh' });
        var ru = await db.findUserById(rp.sub);
        if (!ru) return sendJson(res, 401, { error: 'bad_refresh' });
        return sendJson(res, 200, { accessToken: auth.accessToken(ru, db.secret()) });
      }
      if (url === '/auth/logout' && method === 'POST') { return sendJson(res, 200, { ok: true }); }

      if (url === '/me' && method === 'GET') {
        var me = await currentUser(req);
        if (!me) return sendJson(res, 401, { error: 'unauthorized' });
        return sendJson(res, 200, { user: auth.publicUser(me) });
      }
      if (url === '/me' && (method === 'PATCH' || method === 'PUT')) {
        var mu2 = await currentUser(req);
        if (!mu2) return sendJson(res, 401, { error: 'unauthorized' });
        var pb = await readBody(req);
        if (!pb) return sendJson(res, 400, { error: 'bad_json' });
        var updated = await db.updateUser(mu2.id, { displayName: pb.displayName, avatar: pb.avatar });
        return sendJson(res, 200, { user: auth.publicUser(updated) });
      }

      if (url === '/matches' && method === 'GET') {
        var mu = await currentUser(req);
        if (!mu) return sendJson(res, 401, { error: 'unauthorized' });
        return sendJson(res, 200, { matches: await db.listMatchesForUser(mu.id, 50) });
      }

      if (url === '/campaign/progress' || url.indexOf('/campaign/attempts/') === 0) {
        var campaignUser = await timing.span('progress.account',()=>currentUser(req));
        if (!campaignUser) return sendJson(res, 401, { error: 'unauthorized' });
        res.setHeader('Cache-Control', 'no-store');
        if (method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' });
        if (url === '/campaign/progress') return sendJson(res, 200, await timing.span('progress.read',()=>db.getCampaignOverview(campaignUser.id)));
        var attempt = await db.getCampaignAttemptForUser(url.slice('/campaign/attempts/'.length), campaignUser.id);
        return sendJson(res, attempt ? 200 : 404, attempt ? { attempt: attempt } : { error: 'not_found' });
      }

      if (url === '/presets') {
        var pu = await currentUser(req);
        if (!pu) return sendJson(res, 401, { error: 'unauthorized' });
        var pq = req.url.split('?')[1] || '';
        if (method === 'GET') {
          if (/(^|&)scope=public(&|$)/.test(pq)) return sendJson(res, 200, { presets: await db.listPublicPresets(50) });
          return sendJson(res, 200, { presets: await db.listPresets(pu.id) });
        }
        if (method === 'POST') {
          var pb = await readBody(req);
          if (!pb || typeof pb.name !== 'string') return sendJson(res, 400, { error: 'bad_json' });
          return sendJson(res, 201, { preset: await db.createPreset({ ownerId: pu.id, name: pb.name, config: pb.config || {}, isPublic: !!pb.isPublic }) });
        }
        return sendJson(res, 405, { error: 'method_not_allowed' });
      }
      if (url.indexOf('/presets/') === 0) {
        var du = await currentUser(req);
        if (!du) return sendJson(res, 401, { error: 'unauthorized' });
        var pid = url.slice('/presets/'.length);
        if (method === 'DELETE') { var okp = await db.deletePreset(pid, du.id); return sendJson(res, okp ? 200 : 404, { ok: okp }); }
        if (method === 'PATCH' || method === 'PUT') {
          var ppb = await readBody(req);
          if (!ppb) return sendJson(res, 400, { error: 'bad_json' });
          var pp = await db.setPresetPublic(pid, du.id, !!ppb.isPublic);
          return sendJson(res, pp ? 200 : 404, pp ? { preset: pp } : { error: 'not_found' });
        }
        return sendJson(res, 405, { error: 'method_not_allowed' });
      }

      // ---- custom maps (§15.1) ----
      if (url === '/maps') {
        if (method === 'GET') {
          var gu = await currentUser(req);
          var summary = new URL(req.url, 'http://localhost').searchParams.get('view') === 'picker';
          function mapItem(record) {
            var map = mapWire(record);
            if (summary) delete map.json;
            return map;
          }
          var pub = (await db.listPublicMaps(100)).map(mapItem);
          var mine = gu ? (await db.listMapsForUser(gu.id)).map(mapItem) : [];
          return sendJson(res, 200, { mine: mine, public: pub });
        }
        if (method === 'POST') {
          var cu = await currentUser(req);
          if (!cu) return sendJson(res, 401, { error: 'unauthorized' });
          var mb = await readBody(req);
          if (!mb || !mb.json) return sendJson(res, 400, { error: 'bad_json' });
          var v = validateMap(mb.json, M);
          if (!v.ok) return sendJson(res, 400, { error: 'bad_map', msg: v.error });
          var name = (typeof mb.name === 'string' && mb.name.trim()) ? mb.name : (mb.json.name || 'Untitled map');
          var created = await db.createMap({ ownerId: cu.id, ownerName: cu.displayName, name: name, json: mb.json, isPublic: !!mb.isPublic });
          return sendJson(res, 201, { map: mapWire(created) });
        }
        return sendJson(res, 405, { error: 'method_not_allowed' });
      }
      if (url.indexOf('/maps/') === 0) {
        var mid = decodeURIComponent(url.slice('/maps/'.length));
        var rec = await db.getMap(mid);
        var mu = await currentUser(req);
        if (method === 'GET') {
          if (!rec || (!rec.isPublic && (!mu || rec.ownerId !== mu.id))) return sendJson(res, 404, { error: 'not_found' });
          return sendJson(res, 200, { map: mapWire(rec) });
        }
        if (!mu) return sendJson(res, 401, { error: 'unauthorized' });
        if (!rec || rec.ownerId !== mu.id) return sendJson(res, 404, { error: 'not_found' });
        if (method === 'PATCH' || method === 'PUT') {
          var upb = await readBody(req);
          if (!upb) return sendJson(res, 400, { error: 'bad_json' });
          if (upb.json !== undefined) {
            var v2 = validateMap(upb.json, M);
            if (!v2.ok) return sendJson(res, 400, { error: 'bad_map', msg: v2.error });
          }
          var upd = await db.updateMap(mid, mu.id, { name: upb.name, json: upb.json, isPublic: upb.isPublic });
          return sendJson(res, 200, { map: mapWire(upd) });
        }
        if (method === 'DELETE') { var okm = await db.deleteMap(mid, mu.id); return sendJson(res, okm ? 200 : 404, { ok: okm }); }
        return sendJson(res, 405, { error: 'method_not_allowed' });
      }

      return sendJson(res, 404, { error: 'not_found' });
    } catch (e) {
      return sendJson(res, 500, { error: 'server_error' });
    }
  }

  return { owns: owns, handle: handle, currentUser: currentUser, secret: function () { return db.secret(); } };
}

module.exports = { createRest: createRest };
