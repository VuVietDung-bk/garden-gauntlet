// UX02 runs against actual local sockets. The browser can delay individual
// operations to exercise ordering without changing the server implementation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');

const screens = process.env.GG_UX02_SCREENSHOTS;
const viewport = { width: 1280, height: 650 };
const password = 'UX02-campaign-room-123';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const click = (page, name) => button(page, name).click();
const lobby = page => page.locator('.campaign-lobby');
const ready = page => button(page, 'Ready');
const session = page => page.evaluate(() => JSON.parse(localStorage.gg_session));
const status = (page, text) => lobby(page).getByRole('status').filter({ hasText: text }).waitFor();
const alert = (page, text) => page.getByRole('alert').filter({ hasText: text }).waitFor();
const seat = (page, name) => lobby(page).locator('.campaign-member').filter({ has: page.getByText(name, { exact: true }) });
const visible = locator => locator.evaluate(el => {
  const r = el.getBoundingClientRect();
  return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
});

function installControls() {
  const Native = window.WebSocket;
  window.ux02 = { held: null, queue: [], sent: [], events: [], copy: '', failCopy: false, scroll: 0 };
  const state = window.ux02;
  window.addEventListener('scroll', () => { if (!document.querySelector('.game')) state.scroll++; });
  window.WebSocket = class extends Native {
    constructor(url) {
      super(url);
      state.socket = this;
      this.addEventListener('message', event => {
        const frame = JSON.parse(event.data);
        // Record correlation fields only. Never record invite codes, tokens or snapshots.
        if (frame.t === 'campaign_lobby_ack') state.events.push({
          operation: frame.operation, requestId: frame.requestId, revision: frame.revision, seq: frame.seq, code: frame.code
        });
      });
    }
    send(data) {
      const frame = JSON.parse(data);
      if (frame.t.startsWith('campaign_')) state.sent.push({ type: frame.t, requestId: frame.requestId, revision: frame.revision });
      if (state.held === frame.t) state.queue.push(() => super.send(data));
      else super.send(data);
    }
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText(text) {
      if (state.failCopy) return Promise.reject(new Error('test clipboard denied'));
      state.copy = text;
      return Promise.resolve();
    }
  } });
}

async function authForm(page, email) {
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form button[type=submit]').click();
}

async function openCampaign(page) {
  await click(page, /^Campaign/);
  await page.locator('.campaign-stage-details').waitFor();
}

async function codeJoin(page, code) {
  const field = page.getByRole('textbox', { name: 'Campaign room code' });
  await field.fill(code);
  await field.press('Enter');
}
async function hold(page, kind) {
  await page.evaluate(kind => { window.ux02.held = kind; }, kind);
}
async function release(page) {
  await page.evaluate(() => {
    window.ux02.held = null;
    const queue = window.ux02.queue.splice(0);
    queue.forEach(send => send());
  });
}

async function main() {
  const server = await launch({ GG_CAMPAIGN_TIMING: 'true' });
  let browser;
  const checks = [], errors = [];
  const makeShot = async (page, name) => {
    if (screens) await page.screenshot({ path: path.join(screens, name + '.png') });
  };
  try {
    if (screens) fs.mkdirSync(screens, { recursive: true });
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    async function user(name, signedIn = true, registered = true) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce', acceptDownloads: true });
      const email = name.toLowerCase().replace(/ /g, '-') + '@example.test';
      let auth = null;
      if (registered) {
        const response = await context.request.post(server.url + '/auth/register', { data: { email, password, displayName: name } });
        assert.equal(response.status(), 201);
        auth = await response.json();
      }
      await context.addInitScript(() => localStorage.setItem('gg_seen_guide', '1'));
      await context.addInitScript(installControls);
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(15000);
      if (signedIn) {
        await page.goto(server.url);
        await page.evaluate(value => localStorage.setItem('gg_auth', JSON.stringify(value)), auth);
        await page.reload();
      }
      return { context, page, auth, email, name };
    }

    const host = await user('Host Fern');
    const first = await user('Guest Moss', false);
    const second = await user('Guest Willow', false, false);
    const outsider = await user('Outsider Elm');
    const a = host.page, b = first.page, c = second.page, d = outsider.page;
    await server.call('grant-prerequisites', { userId: host.auth.user.id });
    await openCampaign(a);
    await a.locator('.campaign-stage[data-stage="campaign-baby"]').click();
    await click(a, 'Invite friends');
    await lobby(a).waitFor();
    const code = (await session(a)).code;

    await click(a, 'Copy invite link');
    await status(a, 'Invite link copied.');
    const link = await a.evaluate(() => window.ux02.copy);
    assert.equal(link, server.url + '/?campaign=' + code);
    assert.equal(await a.getByRole('textbox', { name: 'Invite link' }).count(), 0);
    await a.evaluate(() => { window.ux02.failCopy = true; });
    await click(a, 'Copy invite link');
    const fallback = a.getByRole('dialog', { name: 'Invite address' }).getByRole('textbox', { name: 'Invite link' });
    await fallback.waitFor();
    assert.equal(await fallback.inputValue(), link);
    assert(await fallback.evaluate(input => input === document.activeElement && input.selectionStart === 0 && input.selectionEnd === input.value.length));
    await a.keyboard.press('Escape');
    assert(await button(a, 'Copy invite link').evaluate(el => el === document.activeElement));

    await b.goto(link);
    await b.getByRole('heading', { name: 'Join a Campaign group' }).waitFor();
    await b.getByText(/so Campaign can identify your seat and save your stars/).waitFor();
    await authForm(b, first.email);
    await lobby(b).waitFor();
    assert.equal((await session(b)).code, code);
    await c.goto(link);
    await click(c, 'Create account');
    await c.getByLabel('Display name').fill(second.name);
    await authForm(c, second.email);
    await lobby(c).waitFor();
    assert.equal((await session(c)).code, code);
    await a.locator('.campaign-member').nth(3).waitFor();
    assert(await visible(ready(b)));
    assert(await visible(button(a, 'Start stage')));
    assert(await visible(seat(b, host.name)));
    checks.push('Clipboard success and denied fallback, link preserved through login and registration, full three-human lobby fits 1280×650');

    await openCampaign(d);
    await hold(d, 'join_room');
    await codeJoin(d, '00000');
    await d.getByRole('status').filter({ hasText: 'Joining group…' }).waitFor();
    await release(d);
    await alert(d, /No Campaign group matches 00000/);
    await click(d, 'Edit room code');
    const field = d.getByRole('textbox', { name: 'Campaign room code' });
    await field.waitFor();
    assert.equal(await field.inputValue(), '00000');
    await field.selectText();
    await field.evaluate((input, value) => {
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', ' ' + value.toLowerCase() + ' ');
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
    }, code);
    assert.equal(await field.inputValue(), code);
    await field.press('Enter');
    await alert(d, /Campaign group is full/);
    assert(await visible(button(d, 'Try again')));

    // A late acknowledgement must not confirm a Ready request from older rules.
    await hold(b, 'campaign_ready');
    await ready(b).click();
    await status(b, 'Updating Ready…');
    assert.equal(await ready(b).getAttribute('aria-pressed'), 'false');
    await click(a, 'Edit stage and challenges');
    const editor = a.getByRole('dialog', { name: 'Stage and challenges' });
    await editor.getByRole('combobox', { name: 'Stage' }).selectOption('campaign-easy');
    await editor.getByRole('checkbox', { name: /Lucky start/ }).check();
    await hold(a, 'campaign_config');
    await click(editor, 'Apply');
    await status(a, 'Updating rules…');
    await click(c, 'Ready');
    await button(c, 'Not ready').waitFor();
    assert(await button(a, 'Start stage').isDisabled());
    await status(a, 'Updating rules…');
    await release(a);
    await lobby(a).getByRole('heading', { name: 'Easy', exact: true }).waitFor();
    await lobby(b).getByText('Lucky start', { exact: true }).waitFor();
    await status(b, /host changed the stage.*Ready was cleared/);
    await release(b);
    await alert(b, /The group changed.*Review/);
    assert.equal(await ready(b).getAttribute('aria-pressed'), 'false');
    const stale = await b.evaluate(() => window.ux02.events.find(event => event.operation === 'campaign_ready' && event.code === 'stale_ready'));
    assert(stale.requestId > 0 && Number.isInteger(stale.revision) && stale.seq === 0);
    await status(a, /Waiting for .*Guest Moss.*Guest Willow.* to Ready/);
    await makeShot(a, 'stage-and-ready');
    assert(await visible(button(a, 'Start stage')));
    checks.push('One Apply changes stage and challenges, unrelated frames leave pending intact, stale Ready never commits');

    async function disconnect(user) {
      await user.context.setOffline(true);
      await user.page.evaluate(() => window.ux02.socket.close());
      await status(user.page, 'Reconnecting…');
      await status(a, new RegExp('Waiting for ' + user.name + ' to reconnect'));
    }
    await disconnect(first);
    await first.context.setOffline(false);
    await ready(b).waitFor();
    await b.waitForFunction(() => document.querySelector('.setup-ready button:not(:disabled)')?.textContent === 'Ready');
    await status(a, /Waiting for .*Guest Moss.* to Ready/);

    await click(b, 'Ready');
    await button(b, 'Not ready').waitFor();
    const expired = await server.call('expired-auth', { userId: first.auth.user.id });
    await b.evaluate(accessToken => {
      const saved = JSON.parse(localStorage.gg_auth);
      localStorage.gg_auth = JSON.stringify({ ...saved, accessToken });
    }, expired.accessToken);
    let refreshed = 0;
    b.on('request', request => { if (request.url().endsWith('/auth/refresh')) refreshed++; });
    await disconnect(first);
    await first.context.setOffline(false);
    await b.waitForFunction(() => document.querySelector('.setup-ready button:not(:disabled)')?.textContent === 'Ready');
    assert(refreshed > 0);
    assert.equal((await session(b)).code, code);

    // Expiration of both credentials should ask for authentication and resume
    // this seat after sign-in, with no token or invite in the address bar.
    const secondAuth = await c.evaluate(() => JSON.parse(localStorage.gg_auth).user.id);
    const bothExpired = await server.call('expired-auth', { userId: secondAuth });
    await c.evaluate(tokens => { localStorage.gg_auth = JSON.stringify({ ...JSON.parse(localStorage.gg_auth), ...tokens }); window.ux02.socket.close(); }, bothExpired);
    await c.getByRole('heading', { name: 'Return to Campaign' }).waitFor();
    await authForm(c, second.email);
    await lobby(c).waitFor();
    assert.equal((await session(c)).code, code);
    await ready(c).waitFor();
    checks.push('Disconnects before and after Ready, transparent access-token refresh, re-login with same seat after refresh expiry');

    for (const p of [a, b, c]) {
      await click(p, 'Ready');
      await button(p, 'Not ready').waitFor();
    }
    await hold(a, 'campaign_start');
    await button(a, 'Start stage').evaluate(el => { el.click(); el.click(); el.click(); });
    await status(a, 'Starting stage…');
    assert(await button(a, 'Starting stage…').isDisabled());
    await a.waitForFunction(() => document.querySelector('.setup-action-status')?.textContent.includes('Still waiting for the server'));
    assert.equal(await a.evaluate(() => window.ux02.sent.filter(frame => frame.type === 'campaign_start').length), 1);
    await release(a);
    for (const p of [a, b, c]) await p.locator('.game').waitFor();
    for (const p of [a, b, c]) assert.equal(await p.evaluate(() => window.ux02.scroll), 0);
    const started = await session(a);
    const state = await server.call('state', { code });
    assert.equal(state.campaign.plan.stageId, 'campaign-easy');
    assert.equal(state.campaign.plan.selectedChallengeIds.length, 1);
    await click(d, 'Try again');
    await alert(d, /stage has already started/);
    await click(d, 'Edit room code');
    assert.equal(await d.getByRole('textbox', { name: 'Campaign room code' }).inputValue(), code);
    checks.push('Wrong code, full group and already started offer recovery; repeated Start sends exactly once under a four-second delay');

    // Review the actual saved result, preserve the existing download control,
    // and form the new lobby as host. A subsequent guest becomes host on leave.
    await server.call('fail-result', { fail: true });
    await server.call('near-win', { code });
    await click(a, 'Move 1');
    await button(a, 'Retry save').waitFor();
    assert(await button(a, 'Restart stage').isDisabled());
    await server.call('fail-result', { fail: false });
    await click(a, 'Retry save');
    for (const p of [a, b, c]) await p.getByText('Result saved.', { exact: true }).waitFor();
    const downloadWait = a.waitForEvent('download');
    await click(a, 'Download match JSON');
    const data = JSON.parse(fs.readFileSync(await (await downloadWait).path(), 'utf8'));
    assert.equal(data.metadata.campaign.attemptId, started.attemptId);
    assert(data.complete);
    await click(a, 'Restart stage');
    await lobby(b).waitFor();
    await click(a, 'Back to stages');
    await status(b, /Guest Moss is now the host.*A player left/);
    await status(b, /Guest Moss needs the prerequisite stars/);
    assert(await button(b, 'Start stage').isDisabled());
    await click(b, 'Edit stage and challenges');
    const promoted = b.getByRole('dialog', { name: 'Stage and challenges' });
    await promoted.getByRole('combobox', { name: 'Stage' }).selectOption('campaign-baby');
    await promoted.getByRole('checkbox', { name: /Triple starting sun/ }).check();
    await click(promoted, 'Apply');
    await lobby(b).getByRole('heading', { name: 'Baby' }).waitFor();
    await button(b, 'Ready').waitFor();
    await lobby(c).getByText('Triple starting sun', { exact: true }).waitFor();
    assert.equal(await lobby(b).locator('.campaign-member').count(), 3);
    assert(await visible(button(b, 'Start stage')) && await visible(ready(c)));
    for (const p of [b, c]) {
      await click(p, 'Ready');
      await button(p, 'Not ready').waitFor();
    }
    await click(b, 'Start stage');
    await Promise.all([b.locator('.game').waitFor(), c.locator('.game').waitFor()]);
    const twoPlayers = await server.call('state', { code: (await session(b)).code });
    assert.equal(twoPlayers.campaign.plan.roster.filter(s => s.kind === 'human').length, 2);
    checks.push('Saving error, persisted stars and same-attempt JSON; promoted guest changes to an unlocked stage and starts with exactly two humans');

    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, browser: browser.version(), viewport, checks }, null, 2));
  } finally {
    await browser?.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
