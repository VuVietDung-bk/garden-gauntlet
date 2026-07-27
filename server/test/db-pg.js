/*
 * Postgres backend acceptance (ONLINE_PLAN.md §8 / deploy, DB_PLAN.md A2): the Db runs against
 * Postgres by storing the store as TWO JSONB rows — id=1 core metadata, id=2 blobs (avatars + map
 * JSON). Uses an injected FAKE client (no real DB) that simulates the gg_store table, so it runs
 * headless. Checks: init creates+loads the rows, all record types persist (blobs included), and a
 * fresh Db over the same storage ("a redeploy") reads them back — including the auth secret.
 * Run: node server/test/db-pg.js
 */
delete process.env.GG_SECRET;              // exercise the doc-persisted secret path
delete process.env.GG_DB_FILE;             // don't let a file backend win
process.env.GG_MATCH_MAX = '5';            // A1: tiny cap so the prune is observable in-test
const { Db } = require('../db.js');
const auth = require('../auth.js');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

// A fake pg client backed by a shared { rows: {id: docJson} } cell, mimicking the gg_store table.
function fakeClient(store) {
  return {
    query: function (sql, params) {
      if (/CREATE TABLE/i.test(sql)) return Promise.resolve({ rows: [] });
      if (/^\s*SELECT/i.test(sql)) {
        return Promise.resolve({ rows: Object.keys(store.rows).map(function (id) { return { id: Number(id), doc: store.rows[id] }; }) });
      }
      if (/INSERT INTO gg_store/i.test(sql)) { store.rows[params[0]] = params[1]; return Promise.resolve({ rows: [] }); }
      return Promise.resolve({ rows: [] });
    }
  };
}

(async () => {
  const store = { rows: {} };
  const db = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake', flushDelay: 5 });
  assert(db.mode === 'pg', 'selected the postgres backend');
  await db.init();
  const secret1 = db.secret();
  assert(secret1 && store.rows[1] != null, 'init generated a secret and persisted the core row');
  assert(typeof store.rows[1] === 'string' && JSON.parse(store.rows[1]).secret === secret1, 'core row holds the doc as JSON');
  assert(JSON.parse(store.rows[1]).schemaVersion === 2, 'core row is stamped schemaVersion 2');
  console.log('init: table+rows created, secret generated, schemaVersion 2');

  const hp = auth.hashPassword('pw');
  const u = await db.createUser({ email: 'A@B.com', passHash: hp.hash, salt: hp.salt, displayName: 'Al', avatar: 'data:image/png;base64,ABC123' });
  await db.createPreset({ ownerId: u.id, name: 'P', config: { maxHp: 5 }, isPublic: true });
  const map = await db.createMap({ ownerId: u.id, name: 'M', json: { name: 'M', start: [0, 0], paths: [] }, isPublic: false });
  await db.addMatch({ mapId: 'small', seed: 1, winnerSlot: 0, players: [{ slot: 0, userId: u.id, result: 'win' }] });
  await db._pgFlushNow();                                  // force the debounced write out
  // the big blobs must live in the id=2 row, NOT the hot core row (A2)
  assert(store.rows[2] != null && JSON.parse(store.rows[2]).avatar[u.id] === 'data:image/png;base64,ABC123', 'avatar stored in the blob row');
  assert(JSON.parse(store.rows[1]).users[0].avatar === undefined, 'avatar is NOT in the core row');
  assert(JSON.parse(store.rows[1]).maps[0].json === undefined, 'map json is NOT in the core row');
  console.log('wrote user + preset + map + match; blobs isolated in the id=2 row');

  // simulate a redeploy: a brand-new Db over the SAME storage
  const db2 = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake' });
  await db2.init();
  assert(db2.secret() === secret1, 'auth secret persisted across restart (logins survive)');
  const u2 = await db2.findUserByEmail('a@b.com');
  assert(u2, 'user persisted (and email normalized)');
  assert(u2.avatar === 'data:image/png;base64,ABC123', 'avatar hydrated back from the blob row after restart');
  assert((await db2.listPresets(u.id)).length === 1, 'preset persisted');
  assert((await db2.listPublicPresets()).length === 1, 'public preset visible');
  assert((await db2.listMapsForUser(u.id)).length === 1, 'map persisted');
  assert((await db2.getMap(map.id)).json.name === 'M', 'map JSON hydrated back from the blob row after restart');
  assert((await db2.listMatchesForUser(u.id)).length === 1, 'match history persisted');
  console.log('restart: metadata + blobs read back and rehydrated');

  // a mutation on db2 must persist too (coalesced upsert)
  await db2.updateUser(u.id, { displayName: 'Alice' });
  await db2._pgFlushNow();
  const db3 = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake' });
  await db3.init();
  assert((await db3.findUserById(u.id)).displayName === 'Alice', 'profile edit persisted');
  console.log('edit persisted across another restart');

  // ---- A1: match history is capped (GG_MATCH_MAX = 5) ----
  for (let i = 0; i < 8; i++) await db3.addMatch({ mapId: 'small', seed: i, winnerSlot: 0, players: [{ slot: 0, userId: u.id, result: 'win' }] });
  const kept = await db3.listMatchesForUser(u.id, 1000);
  assert(kept.length === 5, 'A1: match history pruned to the cap (got ' + kept.length + ', want 5)');
  assert(kept[0].seed === 7, 'A1: the NEWEST matches are the ones kept (got seed ' + kept[0].seed + ')');
  console.log('A1: match history bounded to GG_MATCH_MAX, oldest dropped');

  // ---- A2: a legacy v1 single-doc row (blobs inline, no schemaVersion) migrates on load ----
  const legacy = { rows: {} };
  legacy.rows[1] = JSON.stringify({
    secret: 'legacysecret', matchSeq: 1,
    users: [{ id: 'u1', email: 'old@x.com', displayName: 'Old', avatar: 'data:image/png;base64,LEGACY' }],
    maps: [{ id: 'm1', ownerId: 'u1', name: 'OldMap', isPublic: true, json: { name: 'OldMap', start: [0, 0], paths: [] } }],
    matches: [], presets: []
  });
  const dbL = new Db(null, { pgClient: fakeClient(legacy), pgUrl: 'postgres://fake', flushDelay: 5 });
  await dbL.init();
  const ol = await dbL.findUserById('u1');
  assert(ol && ol.avatar === 'data:image/png;base64,LEGACY', 'migration: legacy avatar hydrated');
  assert((await dbL.getMap('m1')).json.name === 'OldMap', 'migration: legacy map json hydrated');
  await dbL._pgFlushNow();
  assert(JSON.parse(legacy.rows[1]).schemaVersion === 2, 'migration: core row rewritten as v2');
  assert(JSON.parse(legacy.rows[1]).users[0].avatar === undefined, 'migration: avatar stripped from core row');
  assert(legacy.rows[2] != null && JSON.parse(legacy.rows[2]).mapJson.m1.name === 'OldMap', 'migration: blobs written to the id=2 row');
  console.log('A2: legacy v1 doc migrated to the split v2 layout');

  console.log('PG ADAPTER OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
