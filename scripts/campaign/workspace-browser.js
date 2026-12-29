const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');

const browserOptions = { executablePath: process.env.GG_CHROMIUM };
const fullName = name => ({ name, exact: true });
const button = (page, name) => page.getByRole('button', fullName(name));
const heading = (page, name) => page.getByRole('heading', fullName(name));
const cell = (page, point) => page.locator('[data-cell="' + point + '"]');
const size = { width: 1280, height: 650 };

async function register(context, server, name) {
  const r = await context.request.post(server.url + '/auth/register', {
    data: { email: name + '@example.test', password: 'Local-workspace-qa', displayName: name }
  });
  assert.equal(r.status(), 201);
  return r.json();
}

async function login(context, auth) {
  await context.addInitScript(value => {
    if (!localStorage.getItem('gg_auth')) localStorage.setItem('gg_auth', JSON.stringify(value));
    localStorage.setItem('gg_seen_guide', '1');
  }, auth);
}

async function accountAndGuide(page, server, auth) {
  let releaseProfile;
  const profilePending = new Promise(resolve => { releaseProfile = resolve; });
  const details = [
    { id: 'fixture-0', mapId: 'custom:old', createdAt: '2026-05-28T00:00:00Z',
      gameMode: '2v2', winnerSlot: 3, players: [{ userId: auth.user.id, slot: 0, name: 'Workspace', result: 'loss' }] },
    { id: 'fixture-1', mapName: 'Campaign test garden', gameMode: 'race', turns: 12, createdAt: '2026-05-29T00:00:00Z',
      campaign: { runType: 'coop', boss: { profileId: 'eris' }, challengeIds: ['c1', 'c2'], earned: 3 },
      players: [{ userId: auth.user.id, slot: 0, name: 'Workspace', result: 'win' }] },
    { id: 'fixture-2', mapName: 'Old Survival map', gameMode: 'survival', createdAt: '2026-05-27T00:00:00Z',
      players: [{ userId: auth.user.id, slot: 0, name: 'Workspace', result: 'loss' }] }
  ];
  details.push(...Array.from({ length: 47 }, (_, index) => ({ id: 'old-' + index, mapId: 'unknown' })));
  let profileLoads = 0;
  let profileWrites = 0;
  await page.route('**/me', async route => {
    if (route.request().method() === 'GET') {
      if (++profileLoads === 1) {
        await profilePending;
        return route.fulfill({ status: 503, json: {} });
      }
      if (profileLoads === 2) {
        return route.fulfill({ json: { user: { ...auth.user, avatar: 'data:image/png;base64,YWJj' } } });
      }
    }
    if (route.request().method() === 'PATCH' && ++profileWrites === 1) return route.fulfill({ status: 503, json: {} });
    return route.continue();
  });
  let historyLoads = 0;
  await page.route('**/matches', route => {
    historyLoads++;
    const matches = historyLoads >= 3 ? details : [];
    return route.fulfill({ status: historyLoads === 1 ? 503 : 200, json: { matches } });
  });
  await page.goto(server.url);
  await page.getByRole('button', { name: /Account/ }).click();
  const name = page.getByRole('textbox', fullName('Display name'));
  try {
    await page.getByText('Loading profile…', { exact: true }).waitFor();
    assert(await name.isDisabled());
  } finally { releaseProfile(); }
  await page.getByRole('alert').filter({ hasText: 'Could not load your profile' }).waitFor();
  await button(page, 'Retry profile').click();
  await page.getByRole('img', fullName('Avatar preview unavailable')).waitFor();
  await button(page, 'Retry history').click();
  await page.getByText('No games recorded yet.').waitFor();
  await page.locator('.account-profile input[type=file]').setInputFiles({
    name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid')
  });
  await page.getByRole('alert').filter({ hasText: 'Choose another photo.' }).waitFor();
  await button(page, 'Choose emoji').focus();
  await page.keyboard.press('Enter');
  await button(page, 'Cactus').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.textContent === 'Choose emoji');
  await name.fill('Workspace edited');
  await button(page, 'Home').click();
  await page.getByText('Discard the unsaved changes to your name or avatar?').waitFor();
  await button(page, 'Keep editing').click();
  await page.goBack();
  await page.getByText('Discard the unsaved changes to your name or avatar?').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await name.inputValue(), 'Workspace edited');
  await button(page, 'Save changes').click();
  await page.getByRole('alert').filter({ hasText: 'Could not save your profile' }).waitFor();
  assert.equal(await name.inputValue(), 'Workspace edited');
  await button(page, 'Save changes').click();
  await page.getByText('Profile saved.', { exact: true }).waitFor();
  await page.goBack();
  await button(page, 'How to play').waitFor();
  await page.goForward();
  await heading(page, 'Recent games').waitFor();
  await page.goto(server.url + '/?screen=account#recent-games');
  await page.waitForFunction(() => document.activeElement.id === 'recent-games');
  const history = page.getByRole('region', fullName('Match history list'));
  await history.waitFor();
  assert.equal(await history.getByRole('listitem').count(), 50);
  await history.getByRole('listitem').filter({ hasText: 'Custom garden' }).getByText('Win', { exact: true }).waitFor();
  await history.getByRole('listitem').filter({ hasText: 'Old Survival map' }).getByText('Loss', { exact: true }).waitFor();
  assert(await history.evaluate(list => list.scrollHeight > list.clientHeight));
  await page.getByRole('button', { name: /View Campaign co-op/ }).click();
  const dialog = page.getByRole('dialog', fullName('Match details'));
  await dialog.getByText('Eris · 2 challenges · 3 stars earned').waitFor();
  assert.equal(await dialog.getByRole('button', { name: /Download|Replay/i }).count(), 0);
  await page.keyboard.press('Escape');
  await button(page, 'Home').click();
  await button(page, 'How to play').focus();
  await page.keyboard.press('Enter');
  await page.getByText('Plant a Sunflower', { exact: true }).waitFor();
  const guide = page.getByRole('dialog');
  await button(page, 'Full rules').focus();
  await page.keyboard.press('Enter');
  await guide.getByRole('heading', fullName('Full rules')).waitFor();
  await button(page, 'Almanac').focus();
  await page.keyboard.press('Enter');
  await guide.getByRole('heading', fullName('Almanac')).waitFor();
  await guide.getByText('Peashooter', { exact: true }).first().waitFor();
  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    assert(await guide.evaluate(el => el.contains(document.activeElement)));
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.textContent.trim() === 'How to play');
  console.log('Account and Guide: delayed/failed profile, image error, keyboard emoji and Guide, dirty history navigation, 50 matches and detail fallback');
}

async function workspace(page, context, server, auth) {
  await button(page, 'Map Maker').click();
  await button(page, 'Draw road').waitFor();
  const create = button(page, 'Save new map');
  assert(await create.isDisabled());
  await button(page, 'New map').click();
  await button(page, 'Use Acorn Patch template').click();
  await page.getByText('Template opened.').waitFor();
  assert(await create.isEnabled());
  await button(page, 'New map').click();
  await button(page, 'Blank grid').click();
  await button(page, 'Discard changes').click();
  await page.getByText('Blank grid opened.').waitFor();

  await cell(page, '0,0').focus();
  await page.keyboard.press('Enter');
  for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  for (const point of ['4,4', '0,4']) await cell(page, point).click();
  await page.getByText('This road cannot make a full lap.', { exact: false }).waitFor();
  await button(page, 'Locate Closed route issue').click();
  await page.waitForFunction(() => document.activeElement.dataset.cell === '0,4');
  await page.getByLabel('Loop back to first point').check();
  await button(page, 'Start').click();
  await cell(page, '1,1').click();
  await page.getByRole('alert').filter({ hasText: 'Choose a road cell for Start.' }).waitFor();
  await cell(page, '0,0').click();
  await button(page, 'Checkpoint').click();
  await cell(page, '0,0').click();
  await page.getByRole('alert').filter({ hasText: 'Start and checkpoints need separate road cells.' }).waitFor();
  await cell(page, '4,4').click();
  await button(page, 'New road').click();
  for (const point of ['0,0', '2,0', '2,3', '2,4']) await cell(page, point).click();
  await page.locator('.mm-branch').first().waitFor();
  await button(page, 'Undo').click();
  assert(await create.isDisabled());
  await cell(page, '2,4').click();

  const grid = page.locator('.mm-grid');
  const firstCell = () => grid.locator('[data-cell]').first().getAttribute('data-cell');
  let first = await firstCell();
  await cell(page, '2,4').focus();
  await page.keyboard.press('Shift+ArrowRight');
  assert.notEqual(await firstCell(), first);
  await button(page, 'Pan').click();
  const canvas = await grid.boundingBox();
  first = await firstCell();
  await page.mouse.move(canvas.x + 150, canvas.y + 125);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 90, canvas.y + 125, { steps: 4 });
  await page.mouse.up();
  assert.notEqual(await firstCell(), first);
  assert.equal(await page.evaluate(() => scrollY), 0);

  const name = page.getByRole('textbox', fullName('Name'));
  await name.fill('QA Branch');
  await page.route('**/maps', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await create.click();
  await page.getByRole('alert').filter({ hasText: 'Could not save' }).waitFor();
  assert.equal(await name.inputValue(), 'QA Branch');
  await create.click();
  await page.getByText('Saved QA Branch.').waitFor();
  await button(page, 'Test play').click();
  await page.locator('.game-hud').waitFor();
  await button(page, 'Garden Gauntlet').click();
  await page.getByRole('dialog').getByRole('button', { name: /Leave/ }).click();
  await heading(page, 'Map Maker').waitFor();
  assert.equal(await name.inputValue(), 'QA Branch');
  assert.equal(await page.getByLabel('Current road').inputValue(), '1');

  await button(page, 'Share').click();
  await page.getByText('This map stays in My maps.', { exact: false }).waitFor();
  await page.getByRole('radio', fullName('Community')).check();
  await page.getByText('Other players can find this map', { exact: false }).waitFor();
  await button(page, 'Apply').click();
  const headers = { Authorization: 'Bearer ' + auth.accessToken };
  const guest = await register(context, server, 'workspace-guest');
  const guestHeaders = { Authorization: 'Bearer ' + guest.accessToken };
  async function library(credentials) {
    const r = await context.request.get(server.url + '/maps?view=picker', { headers: credentials });
    assert.equal(r.status(), 200);
    return r.json();
  }
  assert.equal((await library(guestHeaders)).public.some(map => map.name === 'QA Branch'), false);
  await button(page, 'Save map').click();
  await page.getByText('Saved QA Branch.').waitFor();
  assert((await library(guestHeaders)).public.some(map => map.name === 'QA Branch'));
  const saved = (await library(headers)).mine.find(map => map.name === 'QA Branch');

  await name.fill('Still editing');
  await button(page, 'Open map').click();
  await page.getByLabel('Open saved map').selectOption(saved.id);
  await button(page, 'Apply').click();
  await button(page, 'Keep editing').click();
  assert.equal(await name.inputValue(), 'Still editing');
  await page.getByRole('dialog').getByRole('button', fullName('Apply')).click();
  await button(page, 'Discard changes').click();
  await page.getByText('Opened QA Branch.').waitFor();
  assert.equal(await name.inputValue(), 'QA Branch');

  const downloadStarted = page.waitForEvent('download');
  await button(page, 'Download JSON').click();
  const download = await downloadStarted;
  assert.equal(download.suggestedFilename(), 'qa-branch.json');
  const exported = await fs.readFile(await download.path(), 'utf8');
  assert.equal(JSON.parse(exported).paths.length, 2);
  await button(page, 'Import JSON').click();
  await page.getByLabel('Map JSON', { exact: true }).fill('{broken');
  await button(page, 'Apply').click();
  await page.getByRole('alert').filter({ hasText: 'not valid JSON' }).waitFor();
  await page.getByLabel('Map JSON file').setInputFiles({ name: 'qa-branch.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
  await page.waitForFunction(text => document.querySelector('dialog textarea')?.value === text, exported);
  await button(page, 'Apply').click();
  await page.getByText('Imported map.').waitFor();
  assert(await create.isEnabled());
  console.log('Map Maker: template, keyboard/mouse branch, locate and undo, pan, save retry, Test play draft, share, reopen and downloaded JSON import');
}

async function desktopZoom(server, auth) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'gg-workspace-zoom-'));
  const extension = path.join(temp, 'extension');
  await fs.mkdir(extension);
  await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Desktop zoom test', version: '1.0', permissions: ['tabs'],
    background: { service_worker: 'background.js' }
  }));
  await fs.writeFile(path.join(extension, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      ...browserOptions, viewport: { width: 1280, height: 720 },
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 8000 });
    await login(context, auth);
    const page = context.pages()[0];
    await page.goto(server.url);
    assert.equal(await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.setZoom(tab.id, 2);
      return chrome.tabs.getZoom(tab.id);
    }), 2);
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [640, 360]);
    async function noPageOverflow() {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await button(page, 'How to play').focus();
    await page.keyboard.press('Enter');
    await heading(page, 'How to Play').waitFor();
    const body = page.getByRole('region', fullName('How to Play'));
    assert(await body.evaluate(el => el.clientHeight < el.scrollHeight));
    await noPageOverflow();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'How to play');
    await page.getByRole('button', { name: /Account/ }).focus();
    await page.keyboard.press('Enter');
    await heading(page, 'Recent games').waitFor();
    await button(page, 'Go to recent games').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.id === 'recent-games');
    await noPageOverflow();
    await button(page, 'Home').click();
    await page.getByRole('button', { name: /Local hotseat/ }).focus();
    await page.keyboard.press('Enter');
    await button(page, 'Start game').waitFor();
    await noPageOverflow();
    await button(page, 'Home').click();
    await page.getByRole('button', { name: /^Campaign/ }).focus();
    await page.keyboard.press('Enter');
    await button(page, 'Play solo').waitFor();
    await noPageOverflow();
    await button(page, 'Home').click();
    await button(page, 'Map Maker').click();
    await button(page, 'Go to cell').focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('X', { exact: true }).fill('0');
    await page.getByLabel('Y', { exact: true }).fill('0');
    await button(page, 'Move view').press('Enter');
    await page.waitForFunction(() => document.activeElement.dataset.cell === '0,0');
    for (let step = 0; step < 9; step++) await page.keyboard.press('ArrowDown');
    assert(await page.locator('.mm-grid-wrap').evaluate(el => el.scrollTop > 0));
    await button(page, 'Import JSON').focus();
    await page.keyboard.press('Enter');
    const apply = button(page, 'Apply');
    await page.getByLabel('Map JSON', { exact: true }).fill('{bad');
    await apply.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'not valid JSON' }).waitFor();
    await noPageOverflow();
    const box = await apply.boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= 360);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.textContent.trim() === 'Import JSON');
    console.log('Desktop Chromium at 200% browser zoom (1280×720, CSS 640×360): keyboard, scroll region, visible Apply/error, Escape and focus restoration');
  } finally {
    await context?.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function main() {
  const server = await launch();
  let browser;
  try {
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({ viewport: size, reducedMotion: 'reduce' });
    const auth = await register(context, server, 'Workspace');
    await login(context, auth);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await accountAndGuide(page, server, auth);
    await workspace(page, context, server, auth);
    assert.deepEqual(errors, []);
    await desktopZoom(server, auth);
  } finally {
    await browser?.close();
    await server.stop();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
