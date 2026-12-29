const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');
const map = require('../../public/maps/tiny.json');

const viewports = [{ width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1280, height: 650 }];
const selectors = ['.board-area', '.game-hud', '.tabbar', '.game-dock'];
const outputDir = process.env.GG_WORKSPACE_LAYOUT_DIR || '/tmp/gg-workspace-layout';

function instrument(auth) {
  localStorage.setItem('gg_auth', JSON.stringify(auth));
  localStorage.setItem('gg_seen_guide', '1');
  window.documentScroll = [];
  let y = scrollY;
  addEventListener('scroll', () => {
    if (y !== scrollY) window.documentScroll.push(Math.sign(scrollY - y));
    y = scrollY;
  });
  let engine;
  Object.defineProperty(window, 'GGEngine', {
    configurable: true,
    get: () => engine,
    set(value) {
      engine = value;
      const create = value.createGame;
      value.createGame = (mapId, players, laps, config) => create(mapId, players, laps, { ...config, seed: 29104 });
    }
  });
}

async function runFlows(browser, url, viewport, baseline) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  try {
    const side = baseline ? 'before' : 'after';
    const registration = await context.request.post(url + '/auth/register', {
      data: { email: side + viewport.height + '@example.test', password: 'UX57-Local-pass', displayName: 'Layout QA' }
    });
    assert.equal(registration.status(), 201);
    await context.addInitScript(instrument, await registration.json());
    if (baseline) {
      for (const filename of ['app.js', 'styles.css']) {
        await context.route('**/' + filename, route => route.fulfill({ path: path.join(baseline, filename) }));
      }
    }
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
    const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    async function begin() {
      await flush();
      await page.evaluate(() => { window.documentScroll.length = 0; });
    }
    async function measure() {
      await flush();
      const directions = await page.evaluate(() => window.documentScroll);
      return { scrollEvents: directions.length, reversals: directions.slice(1).filter((d, i) => d !== directions[i]).length };
    }
    async function inFirstView(controls) {
      const viewportHeight = await page.evaluate(() => innerHeight);
      for (const control of controls) {
        const box = await control.boundingBox();
        assert(box && box.y >= 0 && box.y + box.height <= viewportHeight, 'Expected first-view control: ' + control);
      }
    }

    await page.goto(url);
    await page.addStyleTag({ content: '.game *, .game *::before, .game *::after { animation: none !important; transition: none !important; }' });
    await button(/Account/).click();
    await page.getByRole('heading', { name: 'Recent games' }).waitFor();
    const name = page.getByRole('textbox', { name: 'Display name' });
    await page.waitForFunction(() => !document.querySelector('input[maxlength="24"]').disabled);
    if (!baseline) await inFirstView([name, button('Save changes'), page.getByRole('heading', { name: 'Recent games' })]);
    await begin();
    await name.fill('Edited Layout QA');
    await button('Save changes').click();
    await page.getByText('Profile saved.').waitFor();
    if (!baseline) await button('Go to recent games').click();
    else await page.getByRole('heading', { name: 'Recent games' }).scrollIntoViewIfNeeded();
    const account = await measure();
    await page.screenshot({ path: path.join(outputDir, side + '-account-' + viewport.height + '.png') });

    await button('Home').click();
    await button('Map Maker').click();
    await button('Draw road').waitFor();
    if (!baseline) await inFirstView([button('Import JSON'), page.locator('.mm-grid-wrap'), button('Save new map'), button('Test play')]);
    await begin();
    const mapFile = JSON.stringify({ ...map, name: 'Layout import' });
    const upload = { name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(mapFile) };
    if (baseline) {
      await button('Upload JSON').scrollIntoViewIfNeeded();
      await page.locator('input[type=file]').setInputFiles(upload);
    } else {
      await button('Import JSON').click();
      await page.getByLabel('Map JSON file').setInputFiles(upload);
      await page.waitForFunction(value => document.querySelector('dialog textarea')?.value === value, mapFile);
      await button('Apply').click();
    }
    const mapName = page.getByRole('textbox', { name: 'Name', exact: true });
    await page.waitForFunction(() => document.querySelector('.mapmaker input[maxlength="60"]')?.value === 'Layout import');
    await mapName.fill('Verification Loop');
    await button('Save new map').click();
    await page.getByText('Saved Verification Loop.').waitFor();
    const mapShot = path.join(outputDir, side + '-maker-' + viewport.height + '.png');
    await page.screenshot({ path: mapShot });
    await button('Test play').click();
    const game = page.locator('.game');
    await game.waitFor();
    const maker = await measure();
    await page.mouse.move(2, 2);
    await flush();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const board = await game.screenshot({ path: path.join(outputDir, side + '-board-' + viewport.height + '.png'), animations: 'disabled' });
    const layout = await game.evaluate((el, samples) => Object.fromEntries(samples.map(selector => {
      const target = el.querySelector(selector);
      if (!target) throw Error('Missing match element ' + selector);
      const box = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      return [selector, { box: [box.x, box.y, box.width, box.height], color: style.color,
        background: style.backgroundColor, border: style.borderColor, fontSize: style.fontSize }];
    })), selectors);
    assert.deepEqual(errors, []);
    return { account, maker, board, layout };
  } finally {
    await context.close();
  }
}

async function comparePixels(browser, before, after) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async sources => {
      async function read(source) {
        const image = new Image();
        image.src = 'data:image/png;base64,' + source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, image.width, image.height);
      }
      const [a, b] = await Promise.all(sources.map(read));
      if (a.width !== b.width || a.height !== b.height) throw Error('Match image dimensions changed');
      let changedPixels = 0;
      let maxChannelDelta = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const delta = Math.max(...[0, 1, 2].map(c => Math.abs(a.data[i + c] - b.data[i + c])));
        if (delta) changedPixels++;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
      }
      return { changedPixels, maxChannelDelta };
    }, [before.toString('base64'), after.toString('base64')]);
  } finally {
    await page.close();
  }
}

async function main() {
  await fs.mkdir(outputDir, { recursive: true });
  const server = await launch();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    const report = [];
    for (const viewport of viewports) {
      const reference = process.env.GG_UX57_BASELINE;
      const before = reference && await runFlows(browser, server.url, viewport, reference);
      const after = await runFlows(browser, server.url, viewport);
      assert.equal(after.account.scrollEvents, 0);
      assert.equal(after.maker.scrollEvents, 0);
      let matchPixels = null;
      if (before) {
        assert.deepEqual(after.layout, before.layout);
        matchPixels = await comparePixels(browser, before.board, after.board);
        // The canvas can rasterize road edges slightly differently in separate browser contexts.
        assert(matchPixels.changedPixels <= 260 && matchPixels.maxChannelDelta <= 48,
          'The seeded in-match screenshot changed: ' + JSON.stringify({ viewport, ...matchPixels }));
      }
      report.push({ viewport, before: before ? { account: before.account, maker: before.maker } : null,
        after: { account: after.account, maker: after.maker }, matchPixels, matchLayout: after.layout });
    }
    await fs.writeFile(path.join(outputDir, 'layout.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser?.close();
    await server.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
