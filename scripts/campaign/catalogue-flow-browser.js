// UX01 integration against the real WS runtime. Only failure responses, artwork
// timing and the final square of one win are controlled by the test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');
const catalogSource = require('../../shared/campaign.json');

const sizes = [{ width: 1366, height: 768 }, { width: 1280, height: 720 }];
const expectedBaby = catalogSource.stages[0].challenges.map(challenge => challenge.id);
const screens = process.env.GG_UX01_SCREENSHOTS;
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const selected = page => page.locator('.campaign-stage[aria-pressed=true]');
const detail = page => page.locator('.campaign-stage-details');
const play = page => button(page, 'Play solo');
const invite = page => button(page, 'Invite friends');
const show = async (page, id) => {
  await page.locator('.campaign-stage[data-stage="' + id + '"]').click();
  assert.equal(await detail(page).getAttribute('data-stage'), id);
};
const savedSession = page => page.evaluate(() => JSON.parse(localStorage.gg_session));
const openCatalogue = async page => {
  await button(page, /^Campaign/).click();
  await detail(page).waitFor();
};
const renderReady = page => page.waitForFunction(() => !document.querySelector('.campaign-load-status:not(.campaign-receipt-status)'));
const selectionCount = page => detail(page).locator('input:checked').count();
const overallScroll = async locator => {
  assert(await locator.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth
      && document.documentElement.scrollWidth <= innerWidth;
  }), await locator.innerText() + ' outside viewport');
};
const screenshot = async (page, name) => {
  if (screens) await page.screenshot({ path: path.join(screens, name + '.png') });
};
function monitorScroll() {
  window.ux01Scroll = 0;
  window.addEventListener('scroll', () => {
    if (!document.querySelector('.game')) window.ux01Scroll++;
  });
}
async function noScroll(page) {
  // Wait for the browser to dispatch scroll events from focus/scrollIntoView.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => [scrollY, window.ux01Scroll]), [0, 0]);
}

async function main() {
  const server = await launch();
  let browser;
  let serial = 0;
  const errors = [];
  const report = { launches: [], checks: [] };
  try {
    if (screens) fs.mkdirSync(screens, { recursive: true });
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    async function user(viewport) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const response = await context.request.post(server.url + '/auth/register', {
        data: { email: 'ux01-' + (++serial) + '@example.test', password: 'Campaign-ux01-123', displayName: 'Campaign QA' }
      });
      assert.equal(response.status(), 201);
      const auth = await response.json();
      await context.addInitScript(data => {
        localStorage.setItem('gg_auth', JSON.stringify(data));
        localStorage.setItem('gg_seen_guide', '1');
      }, auth);
      await context.addInitScript(monitorScroll);
      context.on('page', page => {
        page.setDefaultTimeout(12000);
        page.on('pageerror', error => errors.push(error.message));
      });
      const page = await context.newPage();
      await page.goto(server.url);
      return { context, page, auth };
    }

    for (const viewport of sizes) {
      const { context, page } = await user(viewport);
      try {
        await openCatalogue(page);
        await renderReady(page);
        assert(await page.getByText('0/25 stars', { exact: true }).isVisible());
        assert.equal(await selected(page).getAttribute('data-stage'), 'campaign-baby');
        assert.equal(await page.locator('.campaign-stages button').first().getAttribute('data-stage'), 'campaign-baby');
        const easy = page.locator('.campaign-stage[data-stage="campaign-easy"]');
        await easy.getByText('Locked', { exact: false }).waitFor();
        await easy.getByText('Win each: Baby', { exact: true }).waitFor();
        assert(await easy.isDisabled());
        const eris = page.locator('.campaign-stage[data-stage="campaign-eris"]');
        assert(await eris.isDisabled());
        await eris.getByText('Win each: Baby, Easy, Medium, Hard', { exact: true }).waitFor();
        const erisBox = await eris.boundingBox();
        await page.mouse.click(erisBox.x + erisBox.width / 2, erisBox.y + erisBox.height / 2);
        assert.equal(await detail(page).getAttribute('data-stage'), 'campaign-baby');
        assert.equal(await button(page, /^Go to /).count(), 0);
        await overallScroll(eris);
        await screenshot(page, 'locked-' + viewport.height);

        for (const runType of ['solo', 'coop']) {
          for (let count = 0; count <= 4; count++) {
            const boxes = detail(page).getByRole('checkbox');
            for (let i = 0; i < expectedBaby.length; i++) await boxes.nth(i).setChecked(i < count);
            assert.equal(await selectionCount(page), count);
            await page.getByRole('status').filter({ hasText: new RegExp(count + '/4 challenges selected · ' + (count + 1) + ' star') }).waitFor();
            const launchButton = runType === 'solo' ? play(page) : invite(page);
            await overallScroll(launchButton);
            if (runType === 'solo' && count === 4) await screenshot(page, 'solo-' + viewport.height);
            await noScroll(page);
            await launchButton.click();
            const target = page.locator(runType === 'solo' ? '.game' : '.campaign-lobby');
            await target.waitFor();
            const session = await savedSession(page);
            const state = await server.call('state', { code: session.code });
            const stage = runType === 'solo' ? state.campaign.plan.stageId : state.campaign.lobby.stageId;
            const ids = runType === 'solo' ? state.campaign.plan.selectedChallengeIds : state.campaign.lobby.challengeIds;
            assert.equal(stage, 'campaign-baby');
            assert.deepEqual(ids, expectedBaby.slice(0, count));
            await noScroll(page);
            if (runType === 'solo') {
              await page.locator('.game-brand').click();
              await button(page.getByRole('dialog'), 'Leave').click();
            } else {
              await button(page, 'Back to stages').click();
            }
            await detail(page).waitFor();
            await renderReady(page);
            assert.equal(await selectionCount(page), count);
            await noScroll(page);
            report.launches.push({ viewport, runType, challenges: count, scrollEvents: 0 });
          }
        }
      } finally { await context.close(); }
    }

    {
      const { page, context } = await user(sizes[1]);
      let release, intercepted;
      const gate = new Promise(resolve => { release = resolve; });
      const entered = new Promise(resolve => { intercepted = resolve; });
      let failCatalogue = true, failProgress = true;
      const catalogValidators = [];
      await page.route('**/campaign/catalog', async route => {
        catalogValidators.push(route.request().headers()['if-none-match']);
        intercepted();
        await gate;
        if (failCatalogue) await route.fulfill({ status: 503, body: 'test outage' });
        else await route.continue();
      });
      await page.route('**/campaign/progress', route => failProgress ? route.fulfill({ status: 503, body: 'test outage' }) : route.continue());
      try {
        await button(page, /^Campaign/).click();
        await entered;
        await page.getByText('Loading Campaign stages…', { exact: true }).waitFor();
        const skeleton = page.locator('.campaign-placeholder .campaign-boss-portrait').first();
        const loadingPortrait = await skeleton.boundingBox();
        assert.equal(loadingPortrait.width, 34);
        assert(await page.getByRole('textbox', { name: 'Campaign room code' }).isVisible());
        release();
        await page.getByRole('alert').filter({ hasText: 'Could not load campaign stages.' }).waitFor();
        assert.equal(await detail(page).count(), 0);
        failCatalogue = false;
        await button(page, 'Try again').click();
        await detail(page).waitFor();
        await page.getByRole('alert').filter({ hasText: 'Could not load your Campaign progress.' }).waitFor();
        const portrait = await page.locator('.campaign-stage .campaign-boss-portrait').first().boundingBox();
        assert.equal(portrait.width, loadingPortrait.width);
        assert.equal(portrait.height, loadingPortrait.height);
        assert(await play(page).isDisabled());
        assert(await invite(page).isDisabled());
        const medium = page.locator('.campaign-stage[data-stage="campaign-medium"]');
        assert(await medium.isDisabled());
        await medium.getByText('Progress unverified', { exact: true }).waitFor();
        await detail(page).getByRole('checkbox', { name: /Triple starting sun/ }).check();
        failProgress = false;
        await button(page, 'Try again').click();
        await renderReady(page);
        assert(catalogValidators.some(Boolean), 'retries send the catalogue ETag');
        assert.equal(await detail(page).getAttribute('data-stage'), 'campaign-baby');
        assert.equal(await selectionCount(page), 1);
        assert(await play(page).isEnabled());
        await button(page, 'Stage rules').click();
        await page.getByRole('dialog').getByText('Triple starting sun', { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await noScroll(page);
        report.checks.push('Locked stages have readable prerequisites, ignore clicks, and add no Go to buttons');
        report.checks.push('Cold preview reserves portrait space; separate catalogue/progress failures retry using ETag and keep stage/challenge');
      } finally { release(); await context.close(); }
    }

    {
      const { page, context } = await user(sizes[1]);
      try {
        const standby = await context.newPage();
        await standby.goto(server.url);
        await openCatalogue(page);
        await renderReady(page);
        await detail(page).getByRole('checkbox', { name: /Triple starting sun/ }).check();
        await play(page).click();
        await page.locator('.game').waitFor();
        const session = await savedSession(page);
        const before = await server.call('state', { code: session.code });
        await page.close();
        await openCatalogue(standby);
        const resume = button(standby, /^Resume stage · Baby/);
        await overallScroll(resume);
        await resume.click();
        await standby.locator('.game').waitFor();
        assert.equal((await savedSession(standby)).attemptId, session.attemptId);
        assert.deepEqual((await server.call('state', { code: session.code })).game, before.game);
        await server.call('fail-result', { fail: true });
        await server.call('near-win', { code: session.code });
        await button(standby, 'Move 1').click();
        await button(standby, 'Retry save').waitFor();
        await button(standby, 'Change challenges').click();
        await detail(standby).waitFor();
        await renderReady(standby);
        assert.equal(await selected(standby).getAttribute('data-stage'), 'campaign-baby');
        assert.equal(await selectionCount(standby), 1);
        await standby.getByText('Checking for saved Campaign stars…', { exact: true }).waitFor();
        await server.call('fail-result', { fail: false });
        await selected(standby).getByRole('img', { name: '2 Solo blue stars, 0 Co-op gold stars, 3 Not earned' }).waitFor();
        assert.equal(await standby.locator('.campaign-stage').first().getAttribute('data-stage'), 'campaign-easy');
        assert(await standby.locator('.campaign-stage').first().isEnabled());
        await standby.waitForFunction(() => document.activeElement?.matches('.campaign-challenge input:checked'));
        await noScroll(standby);
        await screenshot(standby, 'record-and-next');
        report.checks.push('Resume at top rejoins the same attempt; returning before a two-star win saves keeps the challenge and promotes Easy after the receipt commits');
      } finally { await context.close(); }
    }

    {
      const host = await user(sizes[1]);
      const guest = await user(sizes[1]);
      let release, intercepted;
      const gate = new Promise(resolve => { release = resolve; });
      const entered = new Promise(resolve => { intercepted = resolve; });
      await host.page.route('**/art/eris.webp', async route => {
        intercepted();
        await gate;
        await route.continue();
      });
      try {
        await server.call('grant-prerequisites', { userId: host.auth.user.id });
        await openCatalogue(host.page);
        await renderReady(host.page);
        await entered;
        await show(host.page, 'campaign-eris');
        const portrait = detail(host.page).locator('.campaign-boss-portrait');
        const before = await portrait.boundingBox();
        release();
        await host.page.waitForFunction(() => document.querySelector('.campaign-stage-details img[src="/art/eris.webp"]')?.naturalWidth > 0);
        assert.deepEqual(await portrait.boundingBox(), before);
        await host.page.getByText('Earn five Solo stars here to unlock Eris for Race / 2v2.', { exact: true }).waitFor();
        const chomp = detail(host.page).getByRole('checkbox', { name: /Chomper specialist/ });
        await chomp.check();
        await detail(host.page).getByText('Chomper recharges in 3 turns · Chomper costs 300 sun', { exact: true }).waitFor();
        await screenshot(host.page, 'eris');
        await invite(host.page).click();
        await host.page.locator('.campaign-lobby').waitFor();
        const code = (await savedSession(host.page)).code;

        // Simulate a server with a disabled profile via the advertised runtime
        // flags. Real room admission still uses the unchanged tested server.
        await guest.page.route('**/campaign/catalog', async route => {
          const response = await route.fetch();
          const envelope = await response.json();
          envelope.runtime.profiles = envelope.runtime.profiles.filter(profile => profile !== 'eris');
          await route.fulfill({ response, headers: { ...response.headers(), etag: '"test-ux01-eris-disabled"' }, json: envelope });
        });
        await openCatalogue(guest.page);
        await renderReady(guest.page);
        const eris = guest.page.locator('.campaign-stage[data-stage="campaign-eris"]');
        await eris.getByText('Unavailable', { exact: true }).waitFor();
        assert(await eris.isDisabled());
        assert.equal(await detail(guest.page).getAttribute('data-stage'), 'campaign-baby');
        await guest.page.unroute('**/campaign/catalog');
        await button(guest.page, 'Home').click();
        await openCatalogue(guest.page);
        await renderReady(guest.page);
        await eris.getByText('Win each: Baby, Easy, Medium, Hard', { exact: true }).waitFor();
        assert(await eris.isDisabled());
        assert(await guest.page.getByText('An invite lets you play the host’s stage at any progress.').isVisible());
        const field = guest.page.getByRole('textbox', { name: 'Campaign room code' });
        await overallScroll(field);
        await field.fill(code);
        await field.press('Enter');
        await guest.page.locator('.campaign-lobby').getByRole('heading', { name: 'Eris', exact: true }).waitFor();
        await noScroll(guest.page);
        report.checks.push('Eris portrait keeps dimensions while loading; unavailable profile shows a reason; guest with zero stars can join the host’s locked stage by code');
      } finally { release(); await host.context.close(); await guest.context.close(); }
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, browser: browser.version(), ...report }, null, 2));
  } finally {
    await browser?.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
