// Real browser flows. Optional baseline assets let the same script compare two UI revisions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');

const baseline = process.env.GG_UXL_BASELINE;
const artifactDir = process.env.GG_UXL_SCREENSHOTS;
const sizes = [{ width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1280, height: 650 }];
const longName = 'LongDisplayNameWithoutX';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const combo = (page, name) => page.getByRole('combobox', { name, exact: true });
const click = (page, name) => button(page, name).click();
const chooseAll = async locator => {
  for (const checkbox of await locator.all()) await checkbox.check();
};

function installRecorder() {
  window.resetUXFlow = function () {
    window.uxFlow = { scroll: [], opened: 0, lastY: window.scrollY };
  };
  window.resetUXFlow();
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    const old = window.uxFlow.lastY;
    window.uxFlow.lastY = y;
    if (y !== old && !document.querySelector('.game')) window.uxFlow.scroll.push(Math.sign(y - old));
  });
  new MutationObserver(records => {
    for (const record of records) {
      const node = record.target;
      if ((node.matches('dialog[open]') && record.attributeName === 'open') ||
          (node.matches('details[open]') && record.attributeName === 'open')) window.uxFlow.opened++;
    }
  }).observe(document, { attributes: true, attributeFilter: ['open'], subtree: true });
}

async function verifyGeometry(locator) {
  assert(await locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  }), 'Control outside viewport: ' + await locator.textContent());
}

async function capture(page, size, name) {
  if (!artifactDir) return;
  await page.screenshot({ path: path.join(artifactDir, [baseline ? 'before' : 'after', size.width, size.height, name].join('-') + '.png') });
}

async function runViewport(browser, server, viewport, report) {
  const contexts = [], errors = [];
  let serial = 0;
  async function user(displayName) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    contexts.push(context);
    const response = await context.request.post(server.url + '/auth/register', { data: {
      displayName, email: 'laptop-' + viewport.width + '-' + viewport.height + '-' + (++serial) + '@example.test',
      password: 'Laptop-flow-check-2026'
    } });
    assert.equal(response.status(), 201);
    await context.addInitScript(auth => {
      localStorage.setItem('gg_auth', JSON.stringify(auth));
      localStorage.setItem('gg_seen_guide', '1');
    }, await response.json());
    await context.addInitScript(installRecorder);
    if (baseline) {
      for (const file of ['app.js', 'styles.css', 'net.js']) {
        await context.route('**/' + file, route => route.fulfill({ path: path.join(baseline, file) }));
      }
      await context.route(server.url + '/', route => route.fulfill({ path: path.join(baseline, 'index.html') }));
    }
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(server.url);
    return page;
  }
  async function started(page) {
    await page.locator('.game').waitFor();
  }
  async function begin(page) {
    await page.evaluate(() => window.resetUXFlow());
  }
  async function end(page, flow, outcome) {
    const { scroll, opened } = await page.evaluate(() => window.uxFlow);
    const changes = scroll.slice(1).filter((direction, i) => direction !== scroll[i]).length;
    report.push({ viewport, flow, pageScrolls: scroll.length, directionChanges: changes, panelsOpened: opened, outcome });
    if (!baseline) {
      assert.equal(scroll.length, 0, flow + ' scrolled at ' + JSON.stringify(viewport));
      assert.equal(await page.evaluate(() => window.scrollY), 0, flow + ' ended scrolled');
    }
  }

  try {
    const solo = await user('Solo');
    await click(solo, /^Campaign/);
    await solo.locator('.campaign-stage-details').waitFor();
    if (!baseline) {
      const rules = button(solo, 'Stage rules');
      await rules.focus();
      await solo.keyboard.press('Enter');
      const dialog = solo.getByRole('dialog', { name: 'Stage rules' });
      const content = dialog.getByRole('region', { name: 'Stage rules' });
      assert(await content.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto'));
      await content.focus();
      await solo.keyboard.press('PageDown');
      await solo.waitForFunction(() => document.querySelector('.setup-sheet-content')?.scrollTop > 0);
      assert.equal(await solo.evaluate(() => window.scrollY), 0);
      await verifyGeometry(button(dialog, 'Close'));
      await solo.keyboard.press('Escape');
      assert(await rules.evaluate(el => el === document.activeElement));
    }
    await begin(solo);
    await solo.locator('.campaign-stage[data-stage="campaign-baby"]').click();
    await chooseAll(solo.locator('.campaign-challenge input'));
    await capture(solo, viewport, 'campaign-solo');
    await click(solo, baseline ? 'Play stage' : 'Play solo');
    await started(solo);
    await end(solo, 'Campaign solo: choose stage, four challenges, Play', 'Match started');

    const local = await user('Local');
    await click(local, /Local hotseat/);
    await begin(local);
    await click(local, '4 players');
    if (baseline) {
      await local.getByRole('radio', { name: 'Acorn Patch' }).check();
    } else {
      const browse = button(local, 'Change map');
      await browse.focus();
      await local.keyboard.press('Enter');
      const library = local.getByRole('dialog', { name: 'Map library' });
      await library.getByRole('radio', { name: 'Acorn Patch' }).check();
      await library.getByRole('button', { name: 'Apply' }).click();
      assert(await browse.evaluate(el => document.activeElement === el));
      await local.locator('.setup-map-picker').getByText('Acorn Patch', { exact: true }).waitFor();
      await verifyGeometry(button(local, 'Start game'));
    }
    await local.getByRole('textbox', { name: 'Seat 4 name' }).fill('LongLocalABC');
    await combo(local, 'Seat 4 controller').selectOption('hard');
    await capture(local, viewport, 'local');
    await click(local, 'Start game');
    await started(local);
    await end(local, 'Local: four seats, change map and fourth controller, Start', 'Match started');

    const host = await user(longName);
    await click(host, /Online multiplayer/);
    await host.getByText('Connected', { exact: true }).waitFor();
    await begin(host);
    if (baseline) {
      await host.getByText('Customize advanced settings', { exact: true }).click();
      await host.getByRole('spinbutton', { name: 'Starting sun', exact: true }).fill('87');
    }
    await capture(host, viewport, 'online-create');
    await click(host, 'Create room');
    await host.locator('.lobby').waitFor();
    if (!baseline) {
      await click(host, 'Advanced settings');
      const dialog = host.getByRole('dialog', { name: 'Advanced settings' });
      const content = dialog.getByRole('region', { name: 'Advanced settings' });
      assert(await content.evaluate(el => getComputedStyle(el).overflowY === 'auto'));
      const startingSun = dialog.getByRole('spinbutton', { name: 'Starting sun', exact: true });
      await startingSun.fill('87');
      await host.keyboard.press('Escape');
      assert(await host.getByText(/50 starting sun/).isVisible());
      await click(host, 'Advanced settings');
      await startingSun.fill('87');
      await verifyGeometry(dialog.getByRole('button', { name: 'Apply' }));
      await capture(host, viewport, 'advanced');
      await dialog.getByRole('button', { name: 'Apply' }).click();
      await host.getByText(/87 starting sun/).waitFor();
    }
    await end(host, 'Online create and apply advanced settings', 'Room created');

    const guest = await user('GuestNameWithoutSpacesXYZ');
    await click(guest, /Online multiplayer/);
    await guest.getByText('Connected', { exact: true }).waitFor();
    await begin(guest);
    await click(guest, 'Join a room');
    const codeField = guest.getByRole('textbox', { name: 'Room code' });
    await codeField.fill('00000');
    await codeField.press('Enter');
    const error = guest.getByRole('alert').filter({ hasText: /no (online )?room (with code|matches)/i });
    await error.waitFor();
    if (!baseline) {
      await verifyGeometry(error);
      await verifyGeometry(button(guest, 'Join room'));
    }
    const roomCode = await host.locator('.cc-code').innerText();
    await codeField.fill(roomCode);
    await codeField.press('Enter');
    await guest.locator('.lobby').waitFor();
    await end(guest, 'Online guest: enter room code', 'Joined ordinary lobby');

    await begin(host);
    await begin(guest);
    if (baseline) await host.locator('#room-map').selectOption({ label: 'Acorn Patch' });
    else {
      await click(host, 'Change map');
      const library = host.getByRole('dialog', { name: 'Map library' });
      await library.getByRole('radio', { name: 'Acorn Patch' }).check();
      await click(library, 'Apply');
    }
    await guest.getByText('Acorn Patch', { exact: true }).waitFor();
    for (const seat of [3, 4]) await combo(host, 'Seat ' + seat + ' controller').selectOption('medium');
    await click(host, 'Ready up');
    await click(guest, 'Ready up');
    if (!baseline) await verifyGeometry(button(host, 'Start game'));
    await capture(host, viewport, 'online-host');
    await click(host, 'Start game');
    await Promise.all([started(host), started(guest)]);
    await end(host, 'Online host: change map, add two AI, Ready and Start', 'Four-seat match started');
    await end(guest, 'Online guest: Ready', 'Four-seat match started');

    const teamHost = await user(longName);
    const friend = await user('VeryLongGuestName123456');
    const other = await user('AnotherLongGuestName123');
    await click(teamHost, /^Campaign/);
    await click(teamHost, 'Invite friends');
    await teamHost.locator('.campaign-lobby').waitFor();
    const campaignCode = await teamHost.locator('.cc-code').innerText();
    await click(friend, /^Campaign/);
    await begin(friend);
    await friend.getByRole('textbox', { name: 'Campaign room code' }).fill(campaignCode);
    await click(friend, 'Join group');
    await friend.locator('.campaign-lobby').waitFor();
    await end(friend, 'Campaign guest: enter room code', 'Joined Campaign group');
    await click(other, /^Campaign/);
    await other.getByRole('textbox', { name: 'Campaign room code' }).fill(campaignCode);
    await click(other, 'Join group');
    for (const page of [teamHost, friend, other]) {
      await page.locator('.campaign-member').nth(3).waitFor();
      await begin(page);
    }
    if (baseline) {
      await teamHost.getByText(/^Review.*selected$/).click();
      for (let i = 0; i < 4; i++) {
        const checkbox = teamHost.locator('.campaign-challenge input').nth(i);
        await checkbox.click();
        await teamHost.locator('summary').filter({ hasText: (i + 1) + ' selected' }).waitFor();
      }
    } else {
      await click(teamHost, 'Edit stage and challenges');
      const dialog = teamHost.getByRole('dialog', { name: 'Stage and challenges' });
      await chooseAll(dialog.getByRole('checkbox'));
      await click(dialog, 'Apply');
      await friend.getByRole('heading', { name: '4/4 challenges' }).waitFor();
      assert.equal(await friend.getByRole('button', { name: 'Edit stage and challenges' }).count(), 0);
      await verifyGeometry(button(teamHost, 'Start stage'));
      await verifyGeometry(button(friend, 'Ready'));
    }
    if (baseline) {
      await friend.getByText(/^Review.*4 selected$/).click();
      await friend.locator('.campaign-challenge input').last().scrollIntoViewIfNeeded();
    } else {
      await friend.getByText('No shop unlock', { exact: true }).waitFor();
      await verifyGeometry(friend.getByText('No shop unlock', { exact: true }));
    }
    await capture(teamHost, viewport, 'campaign-host');
    await capture(friend, viewport, 'campaign-guest');
    for (const page of [teamHost, friend, other]) await click(page, 'Ready');
    await click(teamHost, 'Start stage');
    await Promise.all([started(teamHost), started(friend), started(other)]);
    await end(teamHost, 'Campaign host: four challenges, full lobby, Ready and Start', 'Three players and boss started');
    await end(friend, 'Campaign guest: review selected challenges and Ready', 'Three players and boss started');
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}

async function main() {
  const server = await launch();
  let browser;
  const report = [];
  try {
    if (artifactDir) fs.mkdirSync(artifactDir, { recursive: true });
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    for (const viewport of sizes) await runViewport(browser, server, viewport, report);
    console.log(JSON.stringify({ browser: browser.version(), baseline: !!baseline, report }, null, 2));
  } finally {
    await browser?.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
