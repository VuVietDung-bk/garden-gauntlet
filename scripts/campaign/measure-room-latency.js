// A real HTTP/WS + disposable PostgreSQL benchmark. IPC is used only to give
// the test host prerequisite stars and to position one final-save probe.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { launch, connect } = require('./test-harness');

const samples = Number(process.env.GG_PERF_SAMPLES || 20);
const delay = Number(process.env.GG_PERF_DB_DELAY_MS || 0);
const url = new URL(process.env.GG_TEST_PG_URL || 'postgresql://postgres@127.0.0.1:55413/postgres');
assert(['127.0.0.1', 'localhost'].includes(url.hostname), 'Use a disposable loopback PostgreSQL instance');
assert(Number.isInteger(samples) && samples >= 1 && Number.isFinite(delay) && delay >= 0);
const label = process.argv[2];
assert(label, 'Usage: node scripts/campaign/measure-room-latency.js REPORT.json');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const rows = [];
const traces = [];
const database = 'gg_perf_' + randomUUID().replaceAll('-', '');
const groups = [
  { name: 'solo-small', count: 1, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop2-small', count: 2, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop3-small', count: 3, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop2-wide', count: 2, stage: 'campaign-hard', map: 'medium', laps: 2 },
  { name: 'coop3-wide', count: 3, stage: 'campaign-hard', map: 'medium', laps: 2 },
  { name: 'online2-small', count: 2, map: 'tiny', laps: 5 },
  { name: 'online3-wide', count: 3, map: 'medium', laps: 2 }
];

async function proxyToPostgres() {
  const proxy = net.createServer(browser => {
    const postgres = net.connect({ host: url.hostname, port: Number(url.port || 5432) });
    const close = () => { browser.destroy(); postgres.destroy(); };
    browser.on('error', close).on('close', close);
    postgres.on('error', close).on('close', close);
    browser.pipe(postgres);
    postgres.on('data', chunk => setTimeout(() => { if (!browser.destroyed) browser.write(chunk); }, delay));
  });
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
  return proxy;
}
function id() { return randomUUID().replaceAll('-', ''); }
function record(group, operation, started, bytes, traceId, error) {
  rows.push({ group, operation, ms: Math.round((performance.now() - started) * 100) / 100, bytes, traceId, error });
}
function request(ws, group, operation, message, accept) {
  const started = performance.now(), traceId = id();
  const reply = ws.next(msg => msg.traceId === traceId && (accept(msg) || msg.t === 'error'));
  ws.send({ ...message, traceId });
  return reply.then(msg => {
    record(group, operation, started, Buffer.byteLength(JSON.stringify(msg)), traceId, msg.t === 'error' ? msg.code : undefined);
    assert.notEqual(msg.t, 'error', operation + ': ' + msg.code);
    return msg;
  }, error => { record(group, operation, started, null, traceId, 'timeout'); throw error; });
}
async function main() {
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  let server, proxy, buffer = '', players = [];
  try {
    await admin.query('CREATE DATABASE ' + database);
    const target = new URL(url);
    target.pathname = '/' + database;
    if (delay) {
      proxy = await proxyToPostgres();
      target.hostname = '127.0.0.1';
      target.port = proxy.address().port;
    }
    server = await launch({
      GG_DB_FILE: '', GG_PG_URL: target.href, GG_PG_SSL: 'false',
      GG_CAMPAIGN_TIMING: 'true', GG_STEP_MS: '300', GG_AI_MS: '500',
      GG_REAP_MS: '10'
    }, chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.startsWith('{"event":"gg.campaign.timing"')) traces.push(JSON.parse(line));
      }
    });
    const catalog = await (await fetch(server.url + '/campaign/catalog')).json();
    for (let i = 0; i < 3; i++) {
      const response = await fetch(server.url + '/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: id() + '@example.test', password: randomUUID(), displayName: 'QA player ' + i })
      });
      assert.equal(response.status, 201);
      players.push({ auth: await response.json() });
    }
    await server.call('grant-prerequisites', { userId: players[0].auth.user.id });
    for (const player of players) player.client = await connect(server.url, player.auth.accessToken);
    const [host] = players.map(p => p.client);
    for (const group of groups) {
      const users = players.slice(0, group.count).map(p => p.client);
      for (let sample = 0; sample < samples; sample++) {
        for (const client of users) client.messages.length = 0;
        const fresh = await connect(server.url);
        await request(fresh, group.name, 'auth-fresh', { t: 'auth', token: players[0].auth.accessToken }, m => m.t === 'authed');
        fresh.close();
        const pingAt = performance.now();
        host.send({ t: 'ping' });
        const pong = await host.next('pong');
        record(group.name, 'ping', pingAt, Buffer.byteLength(JSON.stringify(pong)));
        const stage = catalog.catalog.stages.find(x => x.id === group.stage);
        let room;
        if (group.stage && group.count === 1) {
          const started = performance.now();
          const first = host.next(m => m.t === 'state' && m.seq === 0);
          room = await request(host, group.name, 'solo-room', {
            t: 'create_campaign', stageId: group.stage, challengeIds: [], runType: 'solo'
          }, m => m.t === 'room' && m.status === 'playing');
          const state = await first;
          record(group.name, 'start-host', started, Buffer.byteLength(JSON.stringify(state)), state.traceId);
        } else {
          room = await request(host, group.name, 'create', group.stage ?
            { t: 'create_campaign', stageId: group.stage, challengeIds: [], runType: 'coop' } :
            { t: 'create_room', mapId: group.map, config: { gameMode: 'race', targetLaps: group.laps } },
          m => m.t === 'room' && m.status === 'lobby');
          for (const guest of users.slice(1)) {
            await request(guest, group.name, 'join', { t: 'join_room', code: room.code }, m => m.t === 'room');
          }
          if (group.stage) {
            room = await request(host, group.name, 'config', {
              t: 'campaign_config', stageId: group.stage, challengeIds: [stage.challenges[0].id]
            }, m => m.t === 'room' && m.campaign?.challengeIds.length === 1);
          } else {
            host.send({ t: 'lobby_set', targetSlot: group.count, seatKind: 'ai', slot: { aiLevel: group.map === 'tiny' ? 'baby' : 'hard' } });
            await host.next(m => m.t === 'room' && m.seats[group.count].kind === 'ai');
          }
          for (const user of users) await request(user, group.name, 'ready', group.stage ?
            { t: 'campaign_ready', ready: true, revision: room.campaign.revision } :
            { t: 'lobby_set', slot: { ready: true } }, m => m.t === 'room' && m.seats[m.youSlot].ready);
          const started = performance.now(), traceId = id();
          const wait = users.map(async (peer, index) => {
            const message = await peer.next(m => (m.t === 'state' && m.seq === 0) || (m.t === 'error' && m.traceId === traceId));
            record(group.name, index ? 'start-guest' : 'start-host', started, Buffer.byteLength(JSON.stringify(message)),
              traceId, message.t === 'error' ? message.code : undefined);
            assert.equal(message.t, 'state', message.code);
            assert.equal(message.game.mapId, group.map);
            assert.equal(message.game.players.length, group.count + 1);
            return message;
          });
          host.send(group.stage ? { t: 'campaign_start', revision: room.campaign.revision, traceId } : { t: 'start', traceId });
          await Promise.all(wait);
          room = await host.next(m => m.t === 'room' && m.status === 'playing');
        }
        await request(host, group.name, 'roll', { t: 'intent', a: 'roll' }, m => m.t === 'state' && m.seq > 0);
        if (group.stage) {
          // Scope this synthetic final position to save latency. All start measurements above used a real entry.
          await server.call('near-win', { code: room.code });
          const saveAt = performance.now();
          const pending = host.next(m => m.t === 'room' && m.campaign?.saveStatus === 'saving');
          const saved = host.next(m => m.t === 'room' && m.campaign?.saveStatus === 'saved');
          host.send({ t: 'intent', a: 'move' });
          await pending;
          record(group.name, 'finish-to-saving', saveAt);
          const pendingAt = performance.now();
          const receipt = await saved;
          record(group.name, 'saving-to-saved', pendingAt, Buffer.byteLength(JSON.stringify(receipt)), receipt.traceId);
          assert.equal(receipt.campaign.receipt.color, group.count === 1 ? 'blue' : 'gold');
        }
        users.forEach(user => user.send({ t: 'leave' }));
        await pause(35);
      }
      console.log(group.name, samples, 'completed');
    }
  } finally {
    players.forEach(p => p.client?.close());
    await server?.stop();
    if (proxy) await new Promise(resolve => proxy.close(resolve));
    await admin.query('DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)');
    await admin.end();
  }
}

function output() {
  const summary = groups.flatMap(({ name }) => [...new Set(rows.filter(row => row.group === name).map(row => row.operation))].map(operation => {
    const observed = rows.filter(row => row.group === name && row.operation === operation);
    const times = observed.filter(row => !row.error).map(row => row.ms).sort((a,b) => a-b);
    const q = p => times[Math.max(0, Math.ceil(times.length * p) - 1)] ?? null;
    return { group: name, operation, n: observed.length, median: q(.5), p95: q(.95), max: q(1),
      errors: observed.filter(r => r.error).length, timeouts: observed.filter(r => r.error === 'timeout').length,
      maxBytes: Math.max(0, ...observed.map(r => r.bytes || 0)) };
  }));
  fs.writeFileSync(label, JSON.stringify({ at: new Date().toISOString(), node: process.version, delay, samples, summary, rows, traces }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(output);
