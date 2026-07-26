/*
 * Postgres backend acceptance (ONLINE_PLAN.md §8 / deploy): the Db can run against Postgres by
 * storing the whole store as a single JSONB document. Uses an injected FAKE client (no real DB)
 * that simulates the gg_store row, so it runs headless. Checks: init creates+loads the row, all
 * record types persist, and a fresh Db over the same storage ("a redeploy") reads them back —
 * including the auth secret (so logins survive restarts).
 * Run: node server/test/db-pg.js
 */
delete process.env.GG_SECRET;              // exercise the doc-persisted secret path
delete process.env.GG_DB_FILE;             // don't let a file backend win
const { Db } = require('../db.js');
const auth = require('../auth.js');

function assert(c, m) { if (!c) { console.error('FAIL: ' + m); process.exit(1); } }

// A fake pg client backed by a shared { doc } cell, mimicking one JSONB row (id=1).
function fakeClient(store) {
  return {
    query: function (sql, params) {
      if (/CREATE TABLE/i.test(sql)) return Promise.resolve({ rows: [] });
      if (/^\s*SELECT doc/i.test(sql)) return Promise.resolve({ rows: store.doc != null ? [{ doc: store.doc }] : [] });
      if (/INSERT INTO gg_store/i.test(sql)) { store.doc = params[0]; return Promise.resolve({ rows: [] }); }
      return Promise.resolve({ rows: [] });
    }
  };
}

(async () => {
  const store = { doc: null };
  const db = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake', flushDelay: 5 });
  assert(db.mode === 'pg', 'selected the postgres backend');
  await db.init();
  const secret1 = db.secret();
  assert(secret1 && store.doc != null, 'init generated a secret and persisted the row');
  assert(typeof store.doc === 'string' && JSON.parse(store.doc).secret === secret1, 'the row holds the doc as JSON');
  console.log('init: table+row created, secret generated');

  const hp = auth.hashPassword('pw');
  const u = await db.createUser({ email: 'A@B.com', passHash: hp.hash, salt: hp.salt, displayName: 'Al' });
  await db.createPreset({ ownerId: u.id, name: 'P', config: { maxHp: 5 }, isPublic: true });
  await db.createMap({ ownerId: u.id, name: 'M', json: { name: 'M', start: [0, 0], paths: [] }, isPublic: false });
  await db.addMatch({ mapId: 'small', seed: 1, winnerSlot: 0, players: [{ slot: 0, userId: u.id, result: 'win' }] });
  await db._pgFlushNow();                                  // force the debounced write out
  console.log('wrote user + preset + map + match');

  // simulate a redeploy: a brand-new Db over the SAME storage
  const db2 = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake' });
  await db2.init();
  assert(db2.secret() === secret1, 'auth secret persisted across restart (logins survive)');
  assert(await db2.findUserByEmail('a@b.com'), 'user persisted (and email normalized)');
  assert((await db2.listPresets(u.id)).length === 1, 'preset persisted');
  assert((await db2.listPublicPresets()).length === 1, 'public preset visible');
  assert((await db2.listMapsForUser(u.id)).length === 1, 'map persisted');
  assert((await db2.listMatchesForUser(u.id)).length === 1, 'match history persisted');
  console.log('restart: everything read back from the same document');

  // a mutation on db2 must persist too (coalesced upsert)
  await db2.updateUser(u.id, { displayName: 'Alice' });
  await db2._pgFlushNow();
  const db3 = new Db(null, { pgClient: fakeClient(store), pgUrl: 'postgres://fake' });
  await db3.init();
  assert((await db3.findUserById(u.id)).displayName === 'Alice', 'profile edit persisted');
  console.log('edit persisted across another restart');

  console.log('PG ADAPTER OK');
  console.log('ALL PASS');
  process.exit(0);
})().catch((e) => { console.error('FAIL: ' + (e && e.stack || e)); process.exit(1); });
