// UX03–04: real browser controls and HTTP/WS with a disposable local store.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');
const sourceMap = require('../../public/maps/tiny.json');

const viewport = { width: 1280, height: 720 };
const screens = process.env.GG_UX34_SCREENSHOTS;
const password = 'UX34-browser-123';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const click = (page, name) => button(page, name).click();
const dialog = (page, name) => page.getByRole('dialog', { name });
const room = page => page.locator('.lobby');
const mapSummary = page => room(page).locator('.setup-map-picker');
const codeField = page => page.getByRole('textbox', { name: 'Room code' });
const alert = (page, text) => page.getByRole('alert').filter({ hasText: text }).waitFor();
const status = (page, text) => page.getByRole('status').filter({ hasText: text }).waitFor();
const controller = (page, index) => page.getByRole('combobox', { name: 'Seat ' + index + ' controller' });

async function selectMap(page, name, tab) {
  await click(page, 'Change map');
  const library = dialog(page, 'Map library');
  if (tab) await click(library, tab);
  await library.getByRole('radio', { name, exact: true }).check();
  return library;
}
async function paste(field, value) {
  await field.selectText();
  await field.evaluate((el, value) => {
    const clipboard = new DataTransfer();
    clipboard.setData('text/plain', value);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, value);
}
async function watch(page, code) {
  await click(page, 'Use a room code');
  await paste(codeField(page), ' ' + code.toLowerCase() + ' ');
  await click(page, 'Watch a game');
}

async function main() {
  const server = await launch();
  let browser;
  const errors = [], checks = [];
  let serial = 0;
  try {
    if (screens) fs.mkdirSync(screens, { recursive: true });
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    async function user(name, signed = true, registered = true) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const email = 'ux34-' + (++serial) + '@example.test';
      let auth = null;
      if (registered) {
        const response = await context.request.post(server.url + '/auth/register', { data: { email, password, displayName: name } });
        assert.equal(response.status(), 201);
        auth = await response.json();
      }
      if (signed) await context.addInitScript(data => {
        if (!localStorage.gg_auth) localStorage.gg_auth = JSON.stringify(data);
      }, auth);
      await context.addInitScript(() => {
        const Socket = window.WebSocket;
        window.WebSocket = class extends Socket {
          constructor(url) { super(url); window.qaSocket = this; }
        };
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      return { context, page, email, auth, name };
    }
    async function shot(page, name) {
      if (screens) await page.screenshot({ path: path.join(screens, name + '.png') });
    }

    const guestLocal = await user('Guest Local', false, false), local = guestLocal.page;
    const fetched = [];
    local.on('request', request => fetched.push(new URL(request.url()).pathname));
    await local.route('**/game/htm.js', route => route.fulfill({ status: 503, body: 'fixture outage' }));
    await local.goto(server.url);
    await status(local, 'Garden Gauntlet could not open.');
    await local.unroute('**/game/htm.js');
    await click(local, 'Try again');
    await local.locator('.home').waitFor();
    assert(!fetched.some(item => /engine\.js|map-index\.json|^\/maps\//.test(item)));
    assert.equal(await local.getByRole('dialog').count(), 0);
    await shot(local, 'home');
    await click(local, 'How to play');
    await dialog(local, 'How to Play').waitFor();
    await local.keyboard.press('Escape');
    assert(await button(local, 'How to play').evaluate(el => el === document.activeElement));
    await click(local, /Local hotseat/);
    await local.locator('.match-setup').waitFor();
    assert(!fetched.includes('/game/engine.js'));
    await click(local, '4 players');
    await controller(local, 4).selectOption('hard');
    await local.getByRole('textbox', { name: 'Seat 4 name' }).fill('North Seat');
    const library = await selectMap(local, 'Acorn Patch');
    await click(library, 'Apply');
    await local.locator('.setup-map-picker').getByText('Acorn Patch', { exact: true }).waitFor();
    await click(local, 'Advanced settings');
    const advanced = dialog(local, 'Advanced settings');
    await advanced.getByRole('spinbutton', { name: 'Starting sun', exact: true }).fill('90');
    await click(advanced, 'Apply');
    await local.getByText(/90 starting sun.*1 changed/).waitFor();
    await local.addStyleTag({ content: '.match-setup { min-height: 1600px; }' });
    await local.evaluate(() => scrollTo(0, 100));
    await local.waitForFunction(() => history.state.gg.scroll === 100);
    await local.goBack();
    await local.locator('.home').waitFor();
    await local.goForward();
    await local.locator('.match-setup').waitFor();
    assert.equal(await controller(local, 4).inputValue(), 'hard');
    assert.equal(await local.getByRole('textbox', { name: 'Seat 4 name' }).inputValue(), 'North Seat');
    await local.waitForFunction(() => scrollY === 100 && document.activeElement === document.querySelector('main .title'));
    await local.evaluate(() => scrollTo(0, 0));
    await click(local, 'Advanced settings');
    await click(advanced, /Reset to defaults/);
    await click(advanced, 'Apply');
    await local.getByText(/50 starting sun.*Defaults/).waitFor();
    await local.route('**/game/engine.js', route => route.fulfill({ status: 503, body: 'fixture outage' }));
    await click(local, 'Start game');
    await alert(local, /Could not open the match/);
    await local.unroute('**/game/engine.js');
    await click(local, 'Start game');
    await local.locator('.game').waitFor();
    assert.equal(await local.evaluate(() => localStorage.getItem('gg_auth')), null);
    checks.push('Home retries a missing vendor and loads no map or engine; Guide returns focus; guest Local preserves four-seat draft, scroll and advanced defaults across history');

    const host = await user('Host Fern'), a = host.page;
    await a.goto(server.url);
    await click(a, /Online multiplayer/);
    await a.getByRole('heading', { name: 'Default match' }).waitFor();
    assert.equal(await button(a, 'Advanced settings').count(), 0);
    await click(a, 'Create room');
    await room(a).waitFor();
    const code = await a.locator('.cc-code').innerText();
    await click(a, 'Show link');
    const share = dialog(a, 'Invite link');
    const url = await share.getByLabel('Invite address').inputValue();
    assert.equal(url, server.url + '/?room=' + code);
    await a.keyboard.press('Escape');

    const viewer = await user('Viewer Ivy', false, false), v = viewer.page;
    await v.goto(server.url);
    await click(v, 'Use a room code');
    await codeField(v).fill('ZX29B');
    await v.goBack();
    await v.locator('.home').waitFor();
    await v.goForward();
    assert.equal(await codeField(v).inputValue(), 'ZX29B');
    await click(v, 'Home');
    await watch(v, code);
    await alert(v, /still in its lobby/);
    assert.equal(await codeField(v).inputValue(), code);

    const joining = await user('Guest Moss', false);
    let b = joining.page;
    await b.goto(url);
    await b.getByRole('heading', { name: 'Join an Online room', exact: true }).waitFor();
    await b.getByText(code, { exact: true }).waitFor();
    const authForm = b.locator('form.auth-card');
    await click(authForm, 'Create account');
    await b.getByLabel('Email', { exact: true }).fill(joining.email);
    await b.getByLabel('Password', { exact: true }).fill('123');
    await authForm.locator('button[type=submit]').click();
    await alert(b, 'Use at least 6 characters.');
    assert.equal(await b.getByLabel('Email', { exact: true }).inputValue(), joining.email);
    await click(authForm, 'Log in');
    await b.getByLabel('Password', { exact: true }).fill('wrong-password');
    await authForm.locator('button[type=submit]').click();
    await alert(b, 'Wrong email or password.');
    assert.equal(await b.getByLabel('Password', { exact: true }).getAttribute('aria-invalid'), 'true');
    await b.route('**/auth/login', route => route.abort());
    await b.getByLabel('Password', { exact: true }).fill(password);
    await authForm.locator('button[type=submit]').click();
    await alert(b, 'Could not reach the server.');
    await b.unroute('**/auth/login');
    await authForm.locator('button[type=submit]').click();
    await room(b).waitFor();
    assert.equal(await b.locator('.cc-code').innerText(), code);
    checks.push('Create uses defaults; share link preserves its destination through login and field/network errors; watcher sees lobby reason with code kept');

    // A preview can succeed while the authoritative apply fails. Keep the old map in that case.
    const headers = { Authorization: 'Bearer ' + host.auth.accessToken };
    async function savedMap(name, isPublic) {
      const response = await host.context.request.post(server.url + '/maps', {
        headers, data: { name, isPublic, json: { ...sourceMap, id: 'ux34', name } }
      });
      assert.equal(response.status(), 201);
      return (await response.json()).map;
    }
    const deleted = await savedMap('Delete after preview', false);
    const community = await savedMap('Community Circuit', true);
    const doomed = await selectMap(a, deleted.name, 'My maps');
    await doomed.getByRole('heading', { name: deleted.name, exact: true }).waitFor();
    const currentName = await mapSummary(a).locator('.setup-map-controls > strong').innerText();
    assert.equal((await host.context.request.delete(server.url + '/maps/' + deleted.id, { headers })).status(), 200);
    await click(doomed, 'Apply');
    await alert(a, /Could not change the map/);
    assert.equal(await mapSummary(a).locator('.setup-map-controls > strong').innerText(), currentName);
    const fromCommunity = await selectMap(a, community.name, 'Community');
    await click(fromCommunity, 'Apply');
    await mapSummary(b).getByText(community.name, { exact: true }).waitFor();

    await click(a, 'Change map');
    const upload = dialog(a, 'Map library');
    await click(upload, 'Upload JSON');
    const file = upload.getByLabel('Map JSON file');
    await file.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{bad') });
    await alert(upload, /valid map JSON/);
    assert(await button(upload, 'Apply').isDisabled());
    await file.setInputFiles({ name: 'good.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...sourceMap, name: 'Uploaded Circuit' })) });
    await click(upload, 'Apply');
    await mapSummary(b).getByText('Uploaded Circuit', { exact: true }).waitFor();

    await a.getByRole('combobox', { name: 'Game mode' }).selectOption('2v2');
    await status(a, /2v2 needs four occupied seats/);
    await controller(a, 3).selectOption('medium');
    await controller(a, 4).selectOption('hard');
    const bot = room(a).locator('.lobby-seat').nth(3);
    await click(bot, 'Move seat 4 up');
    await a.waitForFunction(() => document.querySelector('select[aria-label="Seat 3 controller"]')?.value === 'hard' ||
      [...document.querySelectorAll('.seat-level select')].some(el => el.value === 'hard' && el.closest('.lobby-seat')?.textContent.includes('Seat 3')));
    assert(await room(a).getByText(/Seat 1.*Team A/).isVisible());
    assert(await room(a).getByText(/Seat 4.*Team A/).isVisible());

    await a.route('**/presets', route => route.fulfill({ status: 503, body: 'test' }));
    await click(a, 'Presets');
    const presets = dialog(a, 'Settings presets');
    await alert(presets, /Could not load/);
    await a.unroute('**/presets');
    await click(presets, 'Retry presets');
    await presets.getByText('No saved presets yet.').waitFor();
    await presets.getByLabel('New preset name').fill('Four seats');
    await click(presets, 'Save current settings');
    await status(presets, 'Preset saved.');
    await click(presets, 'Close');
    await a.getByRole('combobox', { name: 'Game mode' }).selectOption('survival');
    await mapSummary(a).getByText('Uploaded Circuit', { exact: true }).waitFor();
    await click(a, 'Presets');
    await presets.getByRole('combobox', { name: 'Settings preset', exact: true }).selectOption({ label: 'Four seats' });
    await click(presets, 'Apply');
    await a.getByRole('combobox', { name: 'Laps to win' }).waitFor();
    assert.equal(await a.getByRole('combobox', { name: 'Game mode' }).inputValue(), '2v2');
    await click(a, 'Ready up');
    await click(b, 'Ready up');
    await button(a, '✅ Ready').waitFor();
    await a.getByRole('combobox', { name: 'Laps to win' }).selectOption('3');
    await status(a, /updated match settings.*Ready was cleared/);
    await button(b, 'Ready up').waitFor();

    await joining.context.setOffline(true);
    await b.evaluate(() => window.qaSocket.close());
    await room(a).getByText(/Disconnected/).waitFor();
    await joining.context.setOffline(false);
    await b.getByRole('button', { name: 'Ready up', exact: true }).waitFor();
    await room(a).getByText(/Seat 2.*Connected/).waitFor();
    assert.equal(await b.locator('.cc-code').innerText(), code);
    const standby = await joining.context.newPage();
    standby.on('pageerror', error => errors.push(error.message));
    await standby.goto(server.url + '/?screen=home');
    await standby.getByRole('heading', { name: 'Continue your Online room' }).waitFor();
    await b.close();
    b = standby;
    await click(b, 'Resume');
    await room(b).waitFor();
    assert.equal(await b.locator('.cc-code').innerText(), code);

    await click(a, 'Ready up');
    await click(b, 'Ready up');
    await shot(a, 'online-2v2-lobby');
    await click(a, 'Start game');
    await a.locator('.game').waitFor();
    await click(v, 'Watch');
    await v.locator('.game').waitFor();
    await v.getByText('Spectating', { exact: true }).waitFor();
    assert.equal(await v.evaluate(() => localStorage.getItem('gg_session')), null);
    await v.locator('.match-info').getByRole('button', { name: 'Stop watching', exact: true }).click();
    await click(v.getByRole('dialog'), 'Stop watching');
    await v.locator('.home').waitFor();
    await a.locator('.game-brand').click();
    await click(a.getByRole('dialog'), 'Leave');
    await a.locator('.home').waitFor();
    checks.push('Map groups, rejected preview Apply, JSON upload, adjacent AI/reorder controls, named preset and 2v2 Ready reset work; lobby reconnect preserves the guest seat and Watch never takes one');

    // Disallow spectators in a separate match, then exercise the closure of an active watch.
    const locked = await user('Private Host'), l = locked.page;
    await l.goto(server.url);
    await click(l, /Online multiplayer/);
    await click(l, 'Create room');
    await room(l).waitFor();
    const lockedCode = await l.locator('.cc-code').innerText();
    await controller(l, 2).selectOption('easy');
    await click(l, 'Advanced settings');
    const rules = dialog(l, 'Advanced settings');
    await rules.getByRole('checkbox', { name: 'Let people with the room code watch' }).uncheck();
    await click(rules, 'Apply');
    await click(l, 'Ready up');
    await click(l, 'Start game');
    await l.locator('.game').waitFor();
    await watch(v, lockedCode);
    await alert(v, /host has turned off watching/);
    assert.equal(await codeField(v).inputValue(), lockedCode);
    await click(v, 'Home');

    await watch(v, code);
    await v.locator('.game').waitFor();
    await server.call('close-room', { code });
    await alert(v, /This room has closed/);
    assert.equal(await codeField(v).inputValue(), code);
    assert.deepEqual(errors, []);

    checks.push('Watch shows denied and closed reasons, preserves the code, and returns to the same entry form');
    console.log(JSON.stringify({ passed: true, browser: browser.version(), viewport, checks }, null, 2));
  } finally { await browser?.close(); await server.stop(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
