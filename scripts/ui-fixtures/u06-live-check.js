// Exercise the U06 playtest fixture through the live room while the viewport rotates.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const browsers = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { scenes } = require('./scenarios');
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const keyboard = process.argv.includes('--keyboard');
const desktopTouch = process.argv.includes('--desktop-touch');
assert.ok(!(keyboard && desktopTouch), 'Choose keyboard or desktop-touch');
const mobileEmulation = !keyboard && !desktopTouch;
const output = process.argv.find(arg => arg.startsWith('--out='))?.slice(6);
const screenshot = process.argv.find(arg => arg.startsWith('--screenshot='))?.slice(13);
const browserEngine = process.argv.find(arg => arg.startsWith('--browser='))?.slice(10) || 'chromium';
assert.ok(['chromium', 'webkit'].includes(browserEngine), 'Unsupported fixture browser');
const executablePath = browserEngine === 'chromium' ? process.env.GG_CHROMIUM : process.env.GG_WEBKIT;

async function tabTo(page, locator) {
  await locator.waitFor();
  for (let tab = 0; tab < 60; tab++) {
    if (await locator.evaluate(element => document.activeElement === element)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail('Tab could not reach ' + locator);
}

async function main() {
  const fixture = spawn(process.execPath, ['scripts/ui-fixtures/serve.js', '--live'], {
    env: { ...process.env, GG_FIXTURE_HOST: '127.0.0.1', GG_FIXTURE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  let browser, page;
  try {
    const url = await Promise.race([
      once(fixture.stdout, 'data').then(([out]) => out.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),
      once(fixture, 'exit').then(([code]) => { throw new Error('Fixture exited with code ' + code); })
    ]);
    assert.ok(url, 'Fixture did not announce its address');
    browser = await browsers[browserEngine].launch({ executablePath });
    page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: mobileEmulation, hasTouch: !keyboard, reducedMotion: 'reduce'
    });
    const activate = async locator => {
      if (!keyboard) return locator.tap();
      await tabTo(page, locator);
      await page.keyboard.press('Enter');
    };
    const choose = async (locator, value) => {
      if (!keyboard) return locator.selectOption(value);
      await tabTo(page, locator);
      const position = await locator.evaluate((select, key) =>
        Array.from(select.options).findIndex(option => option.value === key), value);
      assert.ok(position >= 0, 'Missing option ' + value);
      await page.keyboard.press('Home');
      for (let index = 0; index < position; index++) await page.keyboard.press('ArrowDown');
      assert.equal(await locator.inputValue(), value);
    };
    const sent = [], states = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('websocket', ws => {
      ws.on('framesent', ({ payload }) => {
        const message = JSON.parse(payload);
        if (message.t === 'intent') sent.push(message);
      });
      ws.on('framereceived', ({ payload }) => {
        const message = JSON.parse(payload);
        if (message.game) states.push(message.game);
        if (message.t === 'error') errors.push(message.msg);
      });
    });
    const scene = scenes().find(({ id }) => id === 'medium-roll');
    const actor = scene.game.current;
    await page.goto(url + '/_ui/medium-roll/seat-' + actor);
    await page.locator('.game-hud').getByText(scene.game.players[actor].name, { exact: true }).waitFor();
    await activate(page.getByRole('button', { name: /Roll$/ }));
    await activate(page.getByRole('button', { name: 'Move 6' }));
    const branch = page.getByRole('button', { name: /Lower lane/ });
    await activate(branch);
    assert.equal(await branch.getAttribute('aria-pressed'), 'true');
    await page.setViewportSize({ width: 820, height: 390 });
    assert.equal(await branch.getAttribute('aria-pressed'), 'true');
    await activate(page.getByRole('button', { name: /Take branch.*B/i }));
    await page.getByRole('button', { name: /End turn/i }).waitFor();
    await activate(page.locator('.sheet-switch[data-tool="build"]'));
    await activate(page.locator('.fort-btn').filter({ has: page.getByText('Peashooter', { exact: true }) }));
    const plot = page.getByRole('combobox', { name: 'Plot' });
    await choose(plot, 'p65');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await plot.inputValue(), 'p65');
    await activate(page.getByRole('button', { name: 'Choose plot' }));
    await activate(page.getByRole('button', { name: 'East' }));
    await activate(page.getByRole('button', { name: 'Plant', exact: true }));
    const beforeBuild = await page.locator('.fortress').count();
    await activate(page.getByRole('button', { name: 'Plant it' }));
    await page.getByRole('button', { name: 'Plant it' }).waitFor({ state: 'hidden' });
    await page.waitForFunction(count => document.querySelectorAll('.fortress').length === count + 1, beforeBuild);
    const final = states.at(-1);
    const placed = final?.fortresses.find(fort => fort.plotId === 'p65');
    assert.ok(placed, 'Room did not broadcast the planted Peashooter');
    assert.equal(placed.type, 'pea');
    assert.equal(placed.facing, 'E');
    assert.equal(placed.owner, actor);
    assert.equal(final.turn, scene.game.turn);
    assert.deepEqual(sent.map(message => message.a), ['roll', 'move', 'advance', 'build']);
    assert.equal(sent[2].tile, 't35');
    assert.deepEqual(errors, []);
    if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
    const report = {
      browserEngine, [browserEngine]: browser.version(),
      browserExecutable: executablePath || browsers[browserEngine].executablePath(),
      harnessSha256: createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
      ...(screenshot ? { screenshot } : {}),
      touchEmulated: !keyboard, mobileEmulation, ...(keyboard ? { input: 'keyboard' } : {}), seed: scene.game.config.seed,
      turn: final.turn, player: actor, branch: 't35', placed: { type: placed.type, plot: placed.plotId, facing: placed.facing },
      sizes: [[390, 844], [820, 390], [390, 844]], intents: sent.map(message => message.a),
      source: Object.fromEntries(['public/index.html', 'public/app.js', 'public/styles.css',
        'public/game/data.js', 'public/game/maps.js', 'public/game/engine.js', 'public/game/ai.js',
        'public/game/ai-hard.js', 'public/game/appearance.js', 'public/art/manifest.json'].map(file => {
        const bytes = fs.readFileSync(file);
        return [file, { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }];
      })),
      scope: browserEngine + ' desktop: touch emulation or keyboard, live fixture Roll/Move/Fork/Build while rotating the viewport. Not a physical Android/iOS or novice playtest.'
    };
    if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (output && page && !page.isClosed()) {
      const failure = output.replace(/\.json$/, '') + '.failure';
      const layout = await page.evaluate(() => ({
        viewport: { width: innerWidth, height: innerHeight, devicePixelRatio,
          clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight },
        visualViewport: window.visualViewport && { width: visualViewport.width, height: visualViewport.height,
          scale: visualViewport.scale, offsetLeft: visualViewport.offsetLeft, offsetTop: visualViewport.offsetTop },
        targets: [...document.querySelectorAll('button')].filter(b => /branch|Roll|Move/.test(b.textContent)).map(b => {
          const r = b.getBoundingClientRect(), style = getComputedStyle(b);
          return { text: b.textContent, rect: { x: r.x, y: r.y, width: r.width, height: r.height },
            pointerEvents: style.pointerEvents, position: style.position,
            hitLayers: document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).slice(0, 6)
              .map(e => ({ tag: e.tagName, class: e.getAttribute('class') })) };
        })
      })).catch(e => ({ error: e.message }));
      await page.screenshot({ path: failure + '.png' }).catch(() => {});
      fs.writeFileSync(failure + '.json', JSON.stringify({ browserEngine, mobileEmulation,
        requestedViewport: page.viewportSize(), error: error.message, layout }, null, 2) + '\n');
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    fixture.kill();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
