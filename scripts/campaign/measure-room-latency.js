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
const browserSamples = Number(process.env.GG_PERF_BROWSER_SAMPLES || 0);
const backgroundCount = Number(process.env.GG_PERF_BACKGROUND_ROOMS || 0);
const groupFilter = process.env.GG_PERF_GROUPS?.split(',');
const url = new URL(process.env.GG_TEST_PG_URL || 'postgresql://postgres@127.0.0.1:55413/postgres');
assert(['127.0.0.1', 'localhost'].includes(url.hostname), 'Use a disposable loopback PostgreSQL instance');
assert(Number.isInteger(samples) && samples >= 1 && Number.isFinite(delay) && delay >= 0);
const label = process.argv[2];
assert(label, 'Usage: node scripts/campaign/measure-room-latency.js REPORT.json');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const rows = [];
const traces = [];
const browserRows = [];
let bootMs;
const database = 'gg_perf_' + randomUUID().replaceAll('-', '');
const groups = [
  { name: 'solo-small', count: 1, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop2-small', count: 2, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop3-small', count: 3, stage: 'campaign-baby', map: 'tiny', laps: 5 },
  { name: 'coop2-wide', count: 2, stage: 'campaign-hard', map: 'medium', laps: 2 },
  { name: 'coop3-wide', count: 3, stage: 'campaign-hard', map: 'medium', laps: 2 },
  { name: 'online2-small', count: 2, map: 'tiny', laps: 5 },
  { name: 'online3-wide', count: 3, map: 'medium', laps: 2 }
].filter(group => !groupFilter || groupFilter.includes(group.name));

async function delayProxy(host, port, outbound, inbound) {
  const proxy = net.createServer({ allowHalfOpen: true }, client => {
    const target = net.connect({ host, port, allowHalfOpen: true });
    const close = () => { client.destroy(); target.destroy(); };
    client.on('error', close);
    target.on('error', close);
    function relay(sender, receiver, ms) {
      if (!ms) return sender.pipe(receiver);
      sender.on('data', chunk => setTimeout(() => {
        if (!receiver.destroyed) receiver.write(chunk);
      }, ms));
      sender.on('end', () => setTimeout(() => {
        if (!receiver.destroyed) receiver.end();
      }, ms));
    }
    relay(client, target, outbound);
    relay(target, client, inbound);
  });
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
  return proxy;
}
async function measureBrowser(server) {
  const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
  // This adds 250 ms on the player path independently of the DB delay.
  const proxy = await delayProxy('127.0.0.1', Number(new URL(server.url).port), 125, 125);
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
  try {
    const pages = [];
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      const response = await context.request.post(origin + '/auth/register', {
        data: { email: id() + '@example.test', password: randomUUID(), displayName: 'Timing QA ' + width }
      });
      assert.equal(response.status(), 201);
      await context.addInitScript(auth => {
        localStorage.setItem('gg_auth', JSON.stringify(auth));
        localStorage.setItem('gg_seen_guide', '1');
      }, await response.json());
      await context.addInitScript(() => {
        // Use the same DOM boundary on releases without the built-in marks.
        const rows = window.ggStartProbe = [];
        let started = null;
        document.addEventListener('click', event => {
          if (event.target.closest('button')?.textContent.trim() === 'Start stage') {
            started = performance.now();
          }
        }, true);
        new MutationObserver(() => {
          if (started === null || !document.querySelector('.game')) return;
          const clicked = started;
          const domMs = performance.now() - clicked;
          started = null;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            rows.push({ domMs, domPaintMs: performance.now() - clicked });
          }));
        }).observe(document, { childList: true, subtree: true });
      });
      pages.push(await context.newPage());
    }
    const [host, guest] = pages;
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    await host.goto(origin + '/?perf=1');
    await host.getByRole('button', { name: /^Campaign/ }).click();
    await button(host, 'Invite friends').click();
    await host.locator('.campaign-lobby').waitFor();
    const code = await host.evaluate(() => JSON.parse(localStorage.gg_session).code);
    await guest.goto(origin + '/?perf=1&campaign=' + code);
    await guest.locator('.campaign-lobby').waitFor();
    for (let sample = 0; sample < browserSamples; sample++) {
      for (const page of pages) {
        await button(page, 'Ready').click();
        await button(page, 'Not ready').waitFor();
      }
      await button(host, 'Start stage').click();
      for (const page of pages) await page.locator('.game').waitFor();
      await host.waitForFunction(sample => window.ggStartProbe.length > sample, sample);
      const stats = await host.evaluate(() => {
        const probe = window.ggStartProbe.at(-1);
        const list = window.ggCampaignTimings;
        if (!list) return probe;
        const click = list.findLast(row => row.phase === 'click' && row.type === 'campaign_start');
        const send = list.findLast(row => row.phase === 'send' && row.type === 'campaign_start');
        const pending = list.findLast(row => row.phase === 'pending.commit' && row.type === 'campaign_start');
        const state = list.findLast(row => row.phase === 'receive' && row.type === 'state' && row.seq === 0);
        const paint = list.findLast(row => row.phase === 'screen.afterPaint' && row.type === 'state' && row.seq === 0);
        if (!click || !send || !pending || !state || !paint || send.traceId !== pending.traceId || send.traceId !== state.traceId) return null;
        return { ...probe, pendingMs: pending.ms - click.ms, stateMs: state.ms - click.ms, paintMs: paint.ms - click.ms,
          traceId: send.traceId, bytes: state.bytes };
      });
      assert(stats, 'browser timing marks should correlate at all phases');
      browserRows.push(stats);
      const active = await host.evaluate(() => JSON.parse(localStorage.gg_session).code);
      await server.call('near-win', { code: active });
      await button(host, 'Move 1').click();
      await host.getByText('Result saved.', { exact: true }).waitFor();
      if (sample < browserSamples - 1) {
        await button(host, 'Restart stage').click();
        for (const page of pages) await page.locator('.campaign-lobby').waitFor();
      }
    }
  } finally {
    await browser.close();
    await new Promise(resolve => proxy.close(resolve));
  }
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
  let server, proxy, buffer = '', players = [], background = [];
  try {
    await admin.query('CREATE DATABASE ' + database);
    const target = new URL(url);
    target.pathname = '/' + database;
    if (delay) {
      proxy = await delayProxy(url.hostname, Number(url.port || 5432), 0, delay);
      target.hostname = '127.0.0.1';
      target.port = proxy.address().port;
    }
    const bootAt = performance.now();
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
    bootMs = Math.round(performance.now() - bootAt);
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
    for (let i = 0; i < backgroundCount; i++) {
      const visitor = await connect(server.url);
      background.push(visitor);
      visitor.send({ t: 'create_room', mapId: 'large' });
      await visitor.next('room');
      visitor.send({ t: 'lobby_set', targetSlot: 1, seatKind: 'ai', slot: { aiLevel: 'baby' } });
      await visitor.next(m => m.t === 'room' && m.seats[1].kind === 'ai');
      visitor.send({ t: 'lobby_set', slot: { ready: true } });
      await visitor.next(m => m.t === 'room' && m.seats[0].ready);
      visitor.send({ t: 'start' });
      await visitor.next('state');
    }
    if (background.length) await server.call('persist');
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
    if (browserSamples) await measureBrowser(server);
  } finally {
    players.forEach(p => p.client?.close());
    background.forEach(client => client.close());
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
  fs.writeFileSync(label, JSON.stringify({ at: new Date().toISOString(), node: process.version, delay, samples, bootMs, backgroundCount, summary, browserRows, rows, traces }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(output);
