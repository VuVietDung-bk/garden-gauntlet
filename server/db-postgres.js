const timing = require('./campaign-timing');
const crypto = require('node:crypto');
const { transaction, lock } = require('./pg-utils');
const { migrate } = require('./migrations');

const USER_COLUMNS = `id, email, pass_hash AS "passHash", salt, display_name AS "displayName",
  avatar, created_at::float8 AS "createdAt", updated_at::float8 AS "updatedAt", last_login::float8 AS "lastLogin"`;
const PRESET_COLUMNS = `id, owner_id AS "ownerId", name, config, is_public AS "isPublic",
  created_at::float8 AS "createdAt", updated_at::float8 AS "updatedAt"`;
const MAP_COLUMNS = `id, owner_id AS "ownerId", owner_name AS "ownerName", name, is_public AS "isPublic",
  map_json AS json, created_at::float8 AS "createdAt", updated_at::float8 AS "updatedAt"`;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

class PostgresStore {
  constructor(connectionString, { matchMax, avatarMax }) {
    const { Pool } = require('pg');
    const ssl = process.env.GG_PG_SSL === 'false' ? false : { rejectUnauthorized: false };
    this.pool = new Pool({ connectionString, ssl, max: 4 });
    this.mode = 'pg';
    this.matchMax = matchMax;
    this.avatarMax = avatarMax;
    this.roomsDoc = [];
    this.roomWrites = Promise.resolve();
    this.pool.on('error', (error) => console.error('Postgres idle connection failed:', error.code || error.name));
  }

  async init() {
    await migrate(this.pool);
    await transaction(this.pool, async (client) => {
      await client.query(`
        INSERT INTO gg_private.settings (signing_secret) VALUES ($1)
        ON CONFLICT (singleton) DO NOTHING
      `, [crypto.randomBytes(32).toString('hex')]);
      const { rows: [settings] } = await client.query('SELECT signing_secret FROM gg_private.settings WHERE singleton');
      this.signingSecret = settings.signing_secret;

      const { rows } = await client.query(`
        SELECT snapshot || jsonb_build_object('code', code, 'status', status, 'mapId', map_id) AS room
        FROM gg_private.live_rooms ORDER BY (snapshot->>'createdAt')::bigint, code
      `);
      this.roomsDoc = rows.map(({ room }) => room);
    });
    await this.recoverCampaignResults();
  }

  close() { return this.pool.end(); }
  secret() { return process.env.GG_SECRET || this.signingSecret; }

  async tracedQuery(query, values) {
    if (!timing.active()) return this.pool.query(query, values);
    const client = await timing.span('pg.pool', () => this.pool.connect());
    let releaseError;
    try { return await timing.span('pg.query', () => client.query(query, values)); }
    catch (error) { releaseError = error; throw error; }
    finally { client.release(releaseError); }
  }

  async one(query, values) {
    const { rows } = await this.tracedQuery(query, values);
    return rows[0] || null;
  }

  async many(query, values) {
    const { rows } = await this.tracedQuery(query, values);
    return rows;
  }

  async findUserByEmail(email) {
    return this.one(`SELECT ${USER_COLUMNS} FROM gg_private.users WHERE email = $1`,
      [String(email || '').toLowerCase()]);
  }

  async findUserById(id) {
    if (!UUID.test(id)) return null;
    return this.one(`SELECT ${USER_COLUMNS} FROM gg_private.users WHERE id = $1`, [id]);
  }

  async createUser(user) {
    const avatar = typeof user.avatar === 'string' ? user.avatar.slice(0, this.avatarMax) : null;
    return this.one(`
      INSERT INTO gg_private.users (id, email, pass_hash, salt, display_name, avatar, created_at, updated_at, last_login)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $7)
      ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}
    `, [crypto.randomUUID(), String(user.email).toLowerCase(), user.passHash, user.salt, user.displayName, avatar, Date.now()]);
  }

  async touchLogin(id) {
    if (!UUID.test(id)) return;
    await this.pool.query('UPDATE gg_private.users SET last_login = $2, updated_at = $2 WHERE id = $1', [id, Date.now()]);
  }

  async updateUser(id, patch) {
    if (!UUID.test(id)) return null;
    const name = typeof patch.displayName === 'string' ? patch.displayName.trim().slice(0, 24) : '';
    const avatar = typeof patch.avatar === 'string' ? patch.avatar.slice(0, this.avatarMax) : null;
    if (!name && avatar === null) return this.findUserById(id);
    return this.one(`
      UPDATE gg_private.users SET display_name = COALESCE($2, display_name), avatar = COALESCE($3, avatar),
        updated_at = CASE WHEN $2::text IS NULL THEN updated_at ELSE $4 END
      WHERE id = $1 RETURNING ${USER_COLUMNS}
    `, [id, name || null, avatar, Date.now()]);
  }

  async addMatch(match) {
    return transaction(this.pool, async (client) => {
      await lock(client, 'garden-gauntlet:match-history');
      const { roomCode, mapId, config, winnerSlot, seed, turns, players, at, createdAt, ...extra } = match;
      const now = Date.now();
      const { rows: [record] } = await client.query(`
        INSERT INTO gg_private.matches (at_ms, created_at, room_code, map_id, config, winner_slot, seed, turns, extra)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::float8 AS id
      `, [at ?? now, createdAt ?? now, roomCode, mapId, config == null ? null : JSON.stringify(config), winnerSlot, seed, turns, extra]);

      await client.query(`
        INSERT INTO gg_private.match_players (match_id, position, slot, user_id, name, kind, laps, result, extra)
        SELECT $1, p.position, (p.player->>'slot')::integer, (p.player->>'userId')::uuid,
          p.player->>'name', p.player->>'kind', (p.player->>'laps')::integer, p.player->>'result',
          p.player - ARRAY['slot','userId','name','kind','laps','result']
        FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS p(player, position)
      `, [record.id, JSON.stringify(players || [])]);

      await client.query(`
        DELETE FROM gg_private.matches
        WHERE id < (SELECT id FROM gg_private.matches ORDER BY id DESC OFFSET ($1::integer - 1) LIMIT 1)
      `, [this.matchMax]);
      return { ...match, id: record.id, at: at ?? now, createdAt: createdAt ?? now };
    });
  }

  async listMatchesForUser(userId, limit) {
    if (!UUID.test(userId)) return [];
    const { rows } = await this.pool.query(`
      SELECT m.extra || jsonb_build_object(
        'id', m.id, 'at', m.at_ms, 'createdAt', m.created_at, 'roomCode', m.room_code,
        'mapId', m.map_id, 'config', m.config, 'winnerSlot', m.winner_slot, 'seed', m.seed, 'turns', m.turns
      ) AS match, roster.players
      FROM (
        SELECT DISTINCT match_id FROM gg_private.match_players
        WHERE user_id = $1 ORDER BY match_id DESC LIMIT $2
      ) recent
      JOIN gg_private.matches m ON m.id = recent.match_id
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(p.extra || jsonb_strip_nulls(jsonb_build_object(
          'slot', p.slot, 'name', p.name, 'kind', p.kind, 'laps', p.laps, 'result', p.result
        )) || jsonb_build_object('userId', p.user_id) ORDER BY p.position) AS players
        FROM gg_private.match_players p WHERE p.match_id = m.id
      ) roster
      ORDER BY m.id DESC
    `, [userId, limit || 50]);
    return rows.map(({ match, players }) => ({ ...match, players }));
  }

  async listPresets(ownerId) {
    if (!UUID.test(ownerId)) return [];
    return this.many(`SELECT ${PRESET_COLUMNS} FROM gg_private.presets WHERE owner_id = $1
      ORDER BY created_at DESC, id`, [ownerId]);
  }

  async listPublicPresets(limit) {
    return this.many(`SELECT ${PRESET_COLUMNS} FROM gg_private.presets WHERE is_public
      ORDER BY created_at DESC, id LIMIT $1`, [limit || 50]);
  }

  async createPreset(preset) {
    return this.one(`
      INSERT INTO gg_private.presets (id, owner_id, name, config, is_public, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING ${PRESET_COLUMNS}
    `, [crypto.randomUUID(), preset.ownerId, String(preset.name || 'Preset').slice(0, 60),
      JSON.stringify(preset.config || {}), !!preset.isPublic, Date.now()]);
  }

  async setPresetPublic(id, ownerId, isPublic) {
    if (!UUID.test(id) || !UUID.test(ownerId)) return null;
    return this.one(`UPDATE gg_private.presets SET is_public = $3, updated_at = $4
      WHERE id = $1 AND owner_id = $2 RETURNING ${PRESET_COLUMNS}`, [id, ownerId, !!isPublic, Date.now()]);
  }

  async deletePreset(id, ownerId) {
    if (!UUID.test(id) || !UUID.test(ownerId)) return false;
    const result = await this.pool.query('DELETE FROM gg_private.presets WHERE id = $1 AND owner_id = $2', [id, ownerId]);
    return result.rowCount > 0;
  }

  async createMap(map) {
    return this.one(`
      INSERT INTO gg_private.maps (id, owner_id, owner_name, name, map_json, is_public, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING ${MAP_COLUMNS}
    `, [crypto.randomUUID(), map.ownerId, map.ownerName || null, String(map.name || 'Untitled map').slice(0, 60),
      map.json == null ? null : JSON.stringify(map.json), !!map.isPublic, Date.now()]);
  }

  async getMap(id) {
    if (!UUID.test(id)) return null;
    return this.one(`SELECT ${MAP_COLUMNS} FROM gg_private.maps WHERE id = $1`, [id]);
  }

  async listMapsForUser(ownerId) {
    if (!UUID.test(ownerId)) return [];
    return this.many(`SELECT ${MAP_COLUMNS} FROM gg_private.maps WHERE owner_id = $1 ORDER BY updated_at DESC, id`, [ownerId]);
  }

  async listPublicMaps(limit) {
    return this.many(`SELECT ${MAP_COLUMNS} FROM gg_private.maps WHERE is_public ORDER BY updated_at DESC, id LIMIT $1`, [limit || 100]);
  }

  async updateMap(id, ownerId, patch) {
    if (!UUID.test(id) || !UUID.test(ownerId)) return null;
    const name = typeof patch.name === 'string' ? patch.name.trim().slice(0, 60) : '';
    const isPublic = typeof patch.isPublic === 'boolean' ? patch.isPublic : null;
    const json = patch.json === undefined ? null : JSON.stringify(patch.json);
    return this.one(`
      UPDATE gg_private.maps SET name = COALESCE($3, name), is_public = COALESCE($4, is_public),
        map_json = COALESCE($5, map_json), updated_at = $6
      WHERE id = $1 AND owner_id = $2 RETURNING ${MAP_COLUMNS}
    `, [id, ownerId, name || null, isPublic, json, Date.now()]);
  }

  async deleteMap(id, ownerId) {
    if (!UUID.test(id) || !UUID.test(ownerId)) return false;
    const result = await this.pool.query('DELETE FROM gg_private.maps WHERE id = $1 AND owner_id = $2', [id, ownerId]);
    return result.rowCount > 0;
  }

  saveRooms(rooms) {
    const [snapshot, saved] = timing.span('snapshot.serialize', () => {
      const json = JSON.stringify(Array.isArray(rooms) ? rooms : []);
      return [json, JSON.parse(json)];
    });
    if (timing.active()) timing.counter('snapshotBytes', Buffer.byteLength(snapshot));
    const queued = performance.now();
    // Keep writes in call order, including the deletion of ended rooms.
    this.roomWrites = this.roomWrites.catch(() => {}).then(async () => {
      timing.counter('snapshotQueueMs', Math.round((performance.now() - queued) * 100) / 100);
      await transaction(this.pool, async (client) => {
        await client.query(`
          INSERT INTO gg_private.live_rooms AS live (code, status, map_id, snapshot)
          SELECT r->>'code', r->>'status', r->>'mapId', r - ARRAY['code','status','mapId']
          FROM jsonb_array_elements($1::jsonb) AS r
          ON CONFLICT (code) DO UPDATE SET status = EXCLUDED.status, map_id = EXCLUDED.map_id,
            snapshot = EXCLUDED.snapshot
          WHERE (live.status, live.map_id, live.snapshot) IS DISTINCT FROM
            (EXCLUDED.status, EXCLUDED.map_id, EXCLUDED.snapshot)
        `, [snapshot]);
        await client.query('DELETE FROM gg_private.live_rooms WHERE code <> ALL($1)', [saved.map(({ code }) => code)]);
      });
      this.roomsDoc = saved;
    });
    return this.roomWrites;
  }

  saveRoom(room) {
    const snapshot = timing.span('snapshot.serialize', () => JSON.stringify(room));
    if (timing.active()) timing.counter('snapshotBytes', Buffer.byteLength(snapshot));
    const queued = performance.now();
    // The shared queue orders this single-row write with full snapshot saves and
    // removals. It must not bypass an earlier full write still in flight.
    this.roomWrites = this.roomWrites.catch(() => {}).then(async () => {
      timing.counter('snapshotQueueMs', Math.round((performance.now() - queued) * 100) / 100);
      await this.tracedQuery(`
        INSERT INTO gg_private.live_rooms AS live (code,status,map_id,snapshot)
        VALUES ($1,$2,$3,$4::jsonb - ARRAY['code','status','mapId'])
        ON CONFLICT (code) DO UPDATE SET status=EXCLUDED.status,map_id=EXCLUDED.map_id,snapshot=EXCLUDED.snapshot
      `,[room.code,room.status,room.mapId,snapshot]);
      this.roomsDoc = this.roomsDoc.filter(saved => saved.code !== room.code).concat(JSON.parse(snapshot));
    });
    return this.roomWrites;
  }

  loadRooms() { return this.roomsDoc; }
}

require('./campaign-postgres').install(PostgresStore);
module.exports = { PostgresStore };
