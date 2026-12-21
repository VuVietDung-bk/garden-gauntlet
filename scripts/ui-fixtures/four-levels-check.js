// Exercise the real four-level UI in a prepared release tree or the final root.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { createHash } = require('node:crypto');
const flags = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const root = path.resolve(flags.root || path.join(__dirname, '../..'));
const output = path.resolve(flags.out || 'docs/ai/easy/browser.json');
const shots = path.dirname(output) + '/references';

function observeBrowserModules() {
  const qa = window.__levelsQA = { state: null, games: [], decisions: [], applied: [], hardCalls: 0, depth: 0, frames: [] };
  function module(name, wrap) {
    let value;
    Object.defineProperty(window, name, { configurable: true, get: () => value, set: next => { value = next; wrap(next); } });
  }
  module('GGEngine', engine => {
    for (const name of ['createGame', 'runUpkeep', 'rollDice', 'commitMove', 'advanceMove', 'endTurn', 'buildFortress']) {
      const original = engine[name];
      engine[name] = function (...args) {
        const result = original.apply(this, args);
        if (!qa.depth && result?.players) {
          qa.state = result;
          if (name === 'createGame') qa.games.push(result.players.map(player => player.kind === 'ai' ? player.aiLevel : 'human'));
        }
        return result;
      };
    }
  });
  module('GGAI', ai => {
    const apply = ai.apply;
    ai.apply = function (...args) {
      const next = apply.apply(this, args);
      if (!qa.depth && next?.players) {
        qa.state = next;
        const [before, action] = args, actor = before.players[before.current];
        qa.applied.push({level: actor.aiLevel, type: action.type, memory: next.players[before.current].aiEasy});
      }
      return next;
    };
    const original = ai.decide;
    ai.decide = function (state, options) {
      qa.decisions.push({ level: state.players[state.current].aiLevel, phase: state.phase, defaultOptions: options === undefined });
      qa.depth++;
      try { return original.apply(this, arguments); } finally { qa.depth--; }
    };
  });
  module('GGHardAI', ai => {
    const original = ai.decide;
    ai.decide = function (...args) { qa.hardCalls++; return original.apply(this, args); };
  });
}

async function main() {
  fs.mkdirSync(shots, { recursive: true });
  let browser, server;
  const errors = [], logs = [];
  try {
    const script = "const app=require('./server/index');app.server.on('listening',()=>console.log('GG_TEST_URL=http://127.0.0.1:'+app.server.address().port));";
    server = spawn(process.execPath, ['-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: '0', GG_DB_FILE: ':memory:', GG_AI_MS: '600000', GG_STEP_MS: '8' } });
    server.stderr.on('data', chunk => logs.push(chunk.toString()));
    const url = await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
      server.stdout.on('data', chunk => {
        stdout += chunk.toString();
        const match = stdout.match(/GG_TEST_URL=(http:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      server.once('close', code => { clearTimeout(timeout); reject(new Error('Test server exited ' + code + ': ' + logs.join(''))); });
    });
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    const api = await browser.newContext();
    async function auth(name) {
      const response = await api.request.post(url + '/auth/register', { data: {
        email: name.toLowerCase() + '@example.test', password: 'Local-level-test-123', displayName: name
      } });
      assert.equal(response.status(), 201);
      return response.json();
    }
    async function page(identity, viewport, instrument = false) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      await context.addInitScript(({ auth }) => {
        localStorage.setItem('gg_auth', JSON.stringify(auth));
        localStorage.setItem('gg_seen_guide', '1'); localStorage.setItem('gg_confirm', '0');
      }, { auth: identity });
      if (instrument) await context.addInitScript(observeBrowserModules);
      const view = await context.newPage();
      view.on('pageerror', error => errors.push(error.message));
      view.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload);
        if (frame.t === 'error') errors.push(frame.code + ': ' + frame.msg);
        if (frame.game) view.lastGame = frame.game;
        if (frame.t === 'room') view.lastRoom = frame;
      }));
      if (instrument) await view.route('**/app.js', async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace('var AI_DELAY = 600;', 'var AI_DELAY = 5;')
          .replace('var STEP_DELAY = 360;', 'var STEP_DELAY = 8;');
        await route.fulfill({ response, body });
      });
      await view.goto(url);
      return view;
    }
    const hostAuth = await auth('LevelHost'), guestAuth = await auth('LevelGuest'), viewerAuth = await auth('LevelViewer');
    const driven = { decisions: [], hardCalls: 0 };
    for (const selected of [['baby', 'easy', 'hard'], ['baby', 'easy', 'medium']]) {
      const local = await page(hostAuth, { width: 1440, height: 900 }, true);
      await local.getByRole('button', { name: /Local hotseat/ }).click();
      await local.getByRole('button', { name: '4 players', exact: true }).click();
      for (let i = 0; i < selected.length; i++) {
        const select = local.getByRole('combobox', { name: 'Seat ' + (i + 2) + ' controller' });
        assert.deepEqual(await select.locator('option').evaluateAll(opts => opts.map(o => o.value)), ['human', 'baby', 'easy', 'medium', 'hard']);
        await select.selectOption(selected[i]);
      }
      await local.getByRole('button', { name: 'Start game', exact: true }).click();
      await local.locator('.game-hud').waitFor();
      assert.deepEqual(await local.evaluate(() => window.__levelsQA.games[0]), ['human', ...selected]);
      for (const level of selected) assert.ok(await local.locator('.seat-number').filter({ hasText: level[0].toUpperCase() + level.slice(1) + ' AI' }).count());
      await local.getByRole('button', { name: /Roll$/ }).click();
      await local.getByRole('button', { name: /^Move \d/ }).click();
      await local.getByRole('button', { name: /End turn/i }).click();
      await local.waitForFunction(() => window.__levelsQA.state.turn >= 5 && window.__levelsQA.state.current === 0, null, { timeout: 60000 });
      const sample = await local.evaluate(() => ({ decisions: window.__levelsQA.decisions, applied: window.__levelsQA.applied, hardCalls: window.__levelsQA.hardCalls, game: window.__levelsQA.state }));
      for (const level of selected) assert(sample.decisions.some(d => d.level === level && d.defaultOptions));
      assert.equal(sample.game.aiLevelVersion, 2);
      assert(sample.game.players.find(p => p.kind === 'ai' && p.aiLevel === 'easy').aiEasy);
      assert(sample.applied.some(a => a.level === 'easy' && a.type === 'roll' && a.memory));
      driven.decisions.push(...sample.decisions); driven.hardCalls += sample.hardCalls;
      await local.screenshot({ path: shots + '/four-levels-' + selected[2] + '.png', fullPage: true });
      await local.close();
    }
    assert(driven.hardCalls > 0);
    const host = await page(hostAuth, { width: 1440, height: 900 });
    const guest = await page(guestAuth, { width: 390, height: 844 });
    await host.getByRole('button', { name: /Online multiplayer/ }).click();
    await host.getByRole('radio', { name: /2v2/ }).check();
    await host.getByRole('button', { name: 'Create room', exact: true }).click();
    await host.getByRole('heading', { name: 'Room lobby' }).waitFor();
    const code = await host.locator('.cc-code').textContent();
    await guest.getByRole('button', { name: /Online multiplayer/ }).click();
    await guest.getByRole('button', { name: 'Join a room', exact: true }).click();
    await guest.locator('.code-input').fill(code);
    await guest.getByRole('button', { name: 'Join room', exact: true }).click();
    await guest.getByRole('heading', { name: 'Room lobby' }).waitFor();
    const levels = [];
    for (const level of ['baby', 'easy', 'medium', 'hard']) {
      await host.getByRole('combobox', { name: 'Seat 3 controller' }).selectOption(level);
      const label = level[0].toUpperCase() + level.slice(1) + ' AI';
      await guest.locator('.lobby-seat').nth(2).locator('.ls-details').filter({ hasText: label }).waitFor();
      assert.equal(await guest.getByRole('combobox', { name: /Seat \d controller/ }).count(), 0);
      levels.push(level);
    }
    await host.getByRole('combobox', { name: 'Seat 3 controller' }).selectOption('easy');
    await host.getByRole('combobox', { name: 'Seat 4 controller' }).selectOption('hard');
    await guest.locator('.lobby-seat').nth(3).locator('.ls-details').filter({ hasText: 'Hard AI' }).waitFor();
    assert.deepEqual(host.lastRoom.aiLevels, ['baby', 'easy', 'medium', 'hard']);
    await guest.screenshot({ path: shots + '/four-levels-guest-lobby.png', fullPage: true });
    await host.getByRole('button', { name: 'Ready up', exact: true }).click();
    await guest.getByRole('button', { name: 'Ready up', exact: true }).click();
    await host.getByRole('button', { name: 'Start game', exact: true }).click();
    await host.locator('.game-hud').waitFor(); await guest.locator('.game-hud').waitFor();
    const onlineRoles = host.lastGame.players.map(player => player.kind === 'ai' ? player.aiLevel : 'human');
    assert.deepEqual(onlineRoles, ['human', 'human', 'easy', 'hard']);
    await host.reload();
    await host.locator('.game-hud').waitFor();
    assert.deepEqual(host.lastGame.players.map(player => player.kind === 'ai' ? player.aiLevel : 'human'), onlineRoles);
    await guest.locator('[data-info="true"]').click();
    await guest.locator('.seat-number').filter({ hasText: 'Hard AI' }).waitFor();
    const viewer = await page(viewerAuth, { width: 1440, height: 900 });
    await viewer.getByRole('button', { name: 'Watch a game', exact: true }).click();
    await viewer.locator('.code-input').fill(code);
    await viewer.getByRole('button', { name: /Watch$/ }).click();
    await viewer.locator('.game-hud').waitFor();
    await viewer.locator('.seat-number').filter({ hasText: 'Hard AI' }).waitFor();
    await viewer.locator('.seat-number').filter({ hasText: 'Easy AI' }).waitFor();
    assert.equal(await viewer.locator('.sheet-switch[data-tool]').count(), 0);
    assert.equal(await viewer.getByRole('button', { name: /Roll$/ }).count(), 0);
    await viewer.screenshot({ path: shots + '/four-levels-spectator.png', fullPage: true });
    assert.deepEqual(errors, []); assert.deepEqual(logs, []);
    const source = Object.fromEntries(['shared/data.js', 'shared/ai.js', 'shared/ai-hard.js', 'public/app.js', 'public/index.html'].map(file =>
      [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
    fs.writeFileSync(output, JSON.stringify({ scope: root, staged: root !== path.resolve(__dirname, '../..'),
      browser: browser.version(), source, local: { levels: ['baby', 'easy', 'medium', 'hard'], ...driven },
      online: { hostViewport: [1440, 900], guestViewport: [390, 844], testedLevels: levels, roles: onlineRoles,
        reloadPreservedLevels: true, spectatorReadOnly: true }, errors }, null, 2) + '\n');
    console.log('Four-level UI passed: local default Hard routing, host/guest selection, game labels, reload and spectator.');
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null) { const closed = once(server, 'close'); server.kill('SIGTERM'); await closed; }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
