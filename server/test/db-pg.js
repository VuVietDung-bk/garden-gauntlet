/*
 * Integration test. GG_TEST_PG_URL must point to a disposable PostgreSQL instance with
 * permission to create databases. Each case creates and drops its own database.
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
process.env.GG_MATCH_MAX = '5';
delete process.env.GG_DB_FILE;
delete process.env.GG_SECRET;
process.env.GG_MIGRATE_LEGACY = 'true';
const { Db } = require('../db');
const auth = require('../auth');

const testUrl = process.env.GG_TEST_PG_URL;
const ssl = process.env.GG_PG_SSL === 'false' ? false : { rejectUnauthorized: false };
const owner = '31822191-42ac-4277-9c74-db878ede8967';
const other = '68f29f4a-29a8-4163-920d-dd46e43c7edc';
const mapId = 'eb542291-7b59-4191-a8a0-c37549e0e966';
const presetId = '6d7fad31-b1bb-44e2-9171-0fb0e3d293fc';
const legacySecret = 'legacy-test-secret';
const hp = auth.hashPassword('test-password');
const created = 1780000000000;
const avatar = 'data:image/png;base64,dGVzdA==';
const mapJson = { name: 'Loop', start: [0, 0], checkpoints: [], paths: [{ waypoints: [[0, 0], [0, 2]], closed: true }] };
const preset = { id: presetId, ownerId: owner, name: 'Private', isPublic: false, config: { maxHp: 160, startItems: null }, createdAt: created, updatedAt: created + 1 };
const players = [{ slot: 3, userId: owner, name: 'Owner', kind: 'human', laps: 1, result: 'win' },
  { slot: 1, userId: null, name: 'Guest', kind: 'human', laps: 0, result: 'loss' }];
const match = { id: 19, at: created + 2, createdAt: created + 2, roomCode: 'ABC23', mapId: 'custom:' + mapId,
  config: { startItems: null, tileWeights: { gift: 10 } }, winnerSlot: 3, seed: 104, turns: 44, players };
const room = { code: 'ABC23', status: 'playing', mapId: 'upload:ABC23', targetLaps: 2, createdAt: created,
  config: { startGold: 250 }, game: { phase: 'fork', pending: { stepsLeft: 1, forkOptions: ['t1', 't2'] } },
  seats: [{ userId: owner, resumeToken: 'test-resume-token', playerId: 0, aiLevel: 'hard' }],
  mapDef: mapJson, seed: 104, seq: 8, actionLog: [{ slot: 0, a: 'roll' }] };

async function fixture(client, schemaVersion, invalid = false) {
  const user = { id: owner, email: 'owner@example.test', passHash: hp.hash, salt: hp.salt,
    displayName: 'Owner', createdAt: created, updatedAt: created, lastLogin: created + 1 };
  const map = { id: mapId, ownerId: invalid ? other : owner, ownerName: 'Owner', name: 'Loop',
    isPublic: true, createdAt: created, updatedAt: created + 1 };
  const core = { schemaVersion, secret: legacySecret, matchSeq: 27, users: [user], maps: [map], matches: [match], presets: [preset] };
  if (schemaVersion === undefined) {
    user.avatar = avatar;
    map.json = mapJson;
  }
  await client.query('CREATE TABLE public.gg_store (id int PRIMARY KEY, doc jsonb NOT NULL)');
  await client.query('GRANT ALL ON TABLE public.gg_store TO PUBLIC');
  const roles = await apiRoles(client);
  for (const { rolname } of roles) {
    await client.query(`GRANT SELECT, UPDATE ON public.gg_store TO ${rolname}`);
    await client.query(`GRANT SELECT (doc) ON public.gg_store TO ${rolname}`);
  }
  const docs = schemaVersion === 2 ?
    [[1, core], [2, { avatar: { [owner]: avatar }, mapJson: { [mapId]: mapJson } }], [3, [room]]] : [[1, core]];
  for (const [id, doc] of docs) {
    await client.query('INSERT INTO public.gg_store (id, doc) VALUES ($1, $2)', [id, JSON.stringify(doc)]);
  }
  return docs;
}

async function apiRoles(client) {
  const { rows } = await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')");
  return rows;
}

async function assertDenied(client, sql) {
  for (const { rolname } of await apiRoles(client)) {
    await client.query(`SET ROLE ${rolname}`);
    try {
      await assert.rejects(client.query(sql), { code: '42501' });
    } finally {
      await client.query('RESET ROLE');
    }
  }
}

async function isolated(admin, run) {
  const name = 'gg_test_' + randomUUID().replace(/-/g, '');
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(testUrl);
  url.pathname = '/' + name;
  process.env.GG_PG_URL = url.href;
  const client = new Client({ connectionString: url.href, ssl });
  const stores = [];
  const store = () => {
    const db = new Db();
    stores.push(db);
    return db;
  };
  try {
    await client.connect();
    await run(client, store);
  } finally {
    await Promise.all(stores.map((db) => db.close()));
    await client.end();
    await admin.query(`DROP DATABASE ${name}`);
  }
}

async function verifyLegacy(client, store, version) {
  const docs = await fixture(client, version);
  const token = auth.accessToken({ id: owner }, legacySecret);
  const hardening = await readFile(path.join(__dirname, '../migrations/001-lock-down-legacy.sql'), 'utf8');
  await client.query(hardening);
  await client.query(hardening);
  assert.equal((await client.query('SELECT doc FROM public.gg_store WHERE id = 1')).rows[0].doc.secret, legacySecret);
  await assertDenied(client, 'SELECT doc FROM public.gg_store');

  const db = store();
  await db.init();
  assert.deepEqual((await client.query('SELECT version FROM gg_private.schema_migrations ORDER BY version')).rows,[{version:2},{version:3}]);
  const user = await db.findUserByEmail('OWNER@EXAMPLE.TEST');
  assert.equal(user.id, owner);
  assert.equal(user.avatar, avatar);
  assert(auth.verifyPassword('test-password', user.passHash, user.salt));
  assert.equal(auth.verify(token, db.secret()).sub, owner);
  assert.equal(user.lastLogin, created + 1);
  assert.deepEqual((await db.getMap(mapId)).json, mapJson);
  assert.deepEqual(await db.listPresets(owner), [preset]);
  assert.deepEqual(await db.listMatchesForUser(owner), [match]);
  assert.deepEqual(db.loadRooms(), version === 2 ? [room] : []);
  assert.equal((await client.query("SELECT to_regclass('public.gg_store') AS legacy")).rows[0].legacy, null);
  const archived = await client.query('SELECT id, doc FROM gg_private.gg_store_legacy ORDER BY id');
  assert.deepEqual(archived.rows, docs.map(([id, doc]) => ({ id, doc: JSON.parse(JSON.stringify(doc)) })));
  assert.equal((await client.query(`
    SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'gg_private' AND c.relkind = 'r' AND NOT c.relrowsecurity
  `)).rows[0].count, 0);
  await assertDenied(client, 'SELECT * FROM gg_private.users');
  await assertDenied(client, 'SELECT * FROM gg_private.gg_store_legacy');

  const next = await db.addMatch({ ...match, id: undefined, seed: 111 });
  assert.equal(next.id, 28, 'matchSeq is preserved even when the highest old row is lower');
  const restart = store();
  await restart.init();
  assert.equal((await restart.listMatchesForUser(owner)).length, 2);
  assert.equal(restart.secret(), legacySecret);
  console.log(`legacy ${version || 1}: lockdown, import, archive, session and restart passed`);
}

async function verifyFresh(client, store) {
  const db = store();
  const second = store();
  await Promise.all([db.init(), second.init()]);
  assert.equal(db.secret(), second.secret());
  const account = { email: 'NEW@example.test', passHash: hp.hash, salt: hp.salt, displayName: 'New', avatar };
  const createdUsers = await Promise.all([db.createUser(account), second.createUser(account)]);
  assert.equal(createdUsers.filter(Boolean).length, 1, 'email uniqueness is atomic');
  const user = createdUsers.find(Boolean);
  const guest = await db.createUser({ ...account, email: 'guest@example.test' });
  await db.touchLogin(user.id);
  const updated = await db.updateUser(user.id, { displayName: ' New name ', avatar: '' });
  assert.equal(updated.displayName, 'New name');
  assert.equal(updated.avatar, '');
  assert.equal(await db.findUserById('not-a-uuid'), null);

  const newMap = await db.createMap({ ownerId: user.id, name: 'Map', json: mapJson });
  assert.equal(await second.updateMap(newMap.id, guest.id, { isPublic: true }), null);
  assert.equal(await db.deleteMap(newMap.id, guest.id), false);
  assert.equal((await db.listPublicMaps(1)).length, 0);
  assert.equal((await db.updateMap(newMap.id, user.id, { isPublic: true })).isPublic, true);
  assert.deepEqual(await db.listMapsForUser(user.id), await db.listPublicMaps(1));
  assert.equal(await db.getMap('not-a-uuid'), null);
  assert.equal(await db.deleteMap(newMap.id, user.id), true);

  const newPreset = await db.createPreset({ ownerId: user.id, name: 'Preset', config: { a: null } });
  assert.equal(await second.setPresetPublic(newPreset.id, guest.id, true), null);
  assert.equal(await db.deletePreset(newPreset.id, guest.id), false);
  assert.deepEqual((await db.setPresetPublic(newPreset.id, user.id, true)).config, { a: null });
  assert.equal((await db.listPublicPresets()).length, 1);
  assert.equal(await db.deletePreset(newPreset.id, user.id), true);

  const validMatch = { ...match, id: undefined, players: [{ ...players[0], userId: user.id }, players[1]] };
  await assert.rejects(db.addMatch({ ...validMatch, players: [{ ...players[0], userId: other }] }), { code: '23503' });
  assert.equal((await client.query('SELECT id FROM gg_private.matches')).rowCount, 0, 'partial match rolls back');
  await Promise.all(Array.from({ length: 8 }, (_, seed) => db.addMatch({ ...validMatch, seed })));
  const kept = await second.listMatchesForUser(user.id, 1000);
  assert.equal(kept.length, 5);
  assert(kept.every((row, i) => i === 0 || row.id < kept[i - 1].id));
  assert.deepEqual(await db.listMatchesForUser(guest.id), []);
  assert.equal((await client.query('SELECT match_id FROM gg_private.match_players')).rowCount, 10);

  const newRoom = { ...room, seats: [{ ...room.seats[0], userId: user.id }] };
  const oldRoom = { ...newRoom, code: 'OLD23' };
  await db.saveRooms([newRoom, oldRoom]);
  await assert.rejects(db.saveRooms([{ ...oldRoom, status: 'ended' }]), { code: '23514' });
  const afterFailure = store();
  await afterFailure.init();
  assert.deepEqual(afterFailure.loadRooms(), [newRoom, oldRoom]);
  await Promise.all([db.saveRooms([newRoom]), db.saveRooms([{ ...newRoom, seq: 9 }])]);
  const restart = store();
  await restart.init();
  assert.deepEqual(restart.loadRooms(), [{ ...newRoom, seq: 9 }]);
  assert.equal(restart.secret(), db.secret());
  await assertDenied(client, 'SELECT * FROM gg_private.settings');
  console.log('fresh: concurrent init, CRUD, duplicate email, atomic writes, history cap, room replacement passed');
}

async function main() {
  if (!testUrl) {
    console.log('SKIP: set GG_TEST_PG_URL to a disposable PostgreSQL instance');
    return;
  }
  const admin = new Client({ connectionString: testUrl, ssl });
  await admin.connect();
  try {
    await isolated(admin, (client, store) => verifyLegacy(client, store, undefined));
    await isolated(admin, (client, store) => verifyLegacy(client, store, 2));
    await isolated(admin, verifyFresh);
    await isolated(admin, async (client, store) => {
      await fixture(client, 2, true);
      const db = store();
      delete process.env.GG_MIGRATE_LEGACY;
      try {
        await assert.rejects(db.init(), /Stop the old server/);
        assert.equal((await client.query('SELECT id FROM public.gg_store')).rowCount, 3);
        await assertDenied(client, 'SELECT doc FROM public.gg_store');
      } finally {
        process.env.GG_MIGRATE_LEGACY = 'true';
      }
      await assert.rejects(db.init(), { code: '23503' });
      const { rows: [actual] } = await client.query(`
        SELECT relrowsecurity, to_regnamespace('gg_private') AS failed_schema
        FROM pg_class WHERE oid = 'public.gg_store'::regclass
      `);
      assert.deepEqual(actual, { relrowsecurity: true, failed_schema: null });
      assert.equal((await client.query('SELECT id FROM public.gg_store')).rowCount, 3);
      await assertDenied(client, 'SELECT doc FROM public.gg_store');
      await client.query("UPDATE public.gg_store SET doc = jsonb_set(doc, '{maps,0,ownerId}', to_jsonb($1::text)) WHERE id = 1", [owner]);
      await db.init();
      assert.deepEqual(await db.getMap(mapId).then((map) => map.json), mapJson);
      console.log('failed import: hardening survives, original rows preserved, retry passed');
    });
    console.log('POSTGRES INTEGRATION OK');
  } finally {
    await admin.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
