// Check that the first action in each default setup is available without scrolling.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');

async function main() {
  const server = await launch();
  const browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
  const report = [];
  try {
    for (const viewport of [{ width: 1366, height: 768 }, { width: 1280, height: 720 }, { width: 1280, height: 650 }]) {
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      async function firstAction(screen, locator) {
        await locator.waitFor({ state: 'visible' });
        const geometry = await locator.evaluate(button => {
          const rect = button.getBoundingClientRect();
          return { top: Math.round(rect.top + window.scrollY), bottom: Math.round(rect.bottom + window.scrollY),
            wide: document.documentElement.scrollWidth > window.innerWidth };
        });
        assert(!geometry.wide && geometry.top >= 0 && geometry.bottom <= viewport.height,
          screen + ' ' + JSON.stringify(geometry) + ' at ' + viewport.width);
        report.push({ screen, viewport, ...geometry });
      }
      await page.goto(server.url);
      await page.getByRole('button',{name:'Sign in',exact:true}).click();
      await firstAction('Login', page.locator('.authgate button[type=submit]'));
      const response = await context.request.post(server.url + '/auth/register', {
        data: { email: 'viewport' + viewport.width + '-' + viewport.height + '@example.test', password: 'Layout-check-2026', displayName: 'QA Fern' }
      });
      assert.equal(response.status(), 201);
      await context.addInitScript(auth => {
        localStorage.setItem('gg_auth', JSON.stringify(auth));
        localStorage.setItem('gg_seen_guide', '1');
      }, await response.json());
      await page.getByRole('button',{name:'Home',exact:true}).click();
      await page.reload();
      const click = name => page.getByRole('button', { name, exact: typeof name === 'string' }).click();
      const button = name => page.getByRole('button', { name, exact: true });
      await firstAction('Home', page.getByRole('button', { name: /^Campaign/ }));
      await click(/Local hotseat/);
      await firstAction('Local', button('Start game'));
      await click('Home');
      await click(/Online multiplayer/);
      await page.getByText('Connected', { exact: true }).waitFor();
      await firstAction('Online create', button('Create room'));
      await click('Join a room');
      await firstAction('Online join', button('Join room'));
      await click('Create a room');
      await click('Create room');
      await firstAction('Online lobby', button('Ready up'));
      await firstAction('Online lobby host', button('Start game'));
      await click('Leave');
      await click('Use a room code');
      await firstAction('Watch', button('Watch a game'));
      await click('Home');
      await click(/Account/);
      await firstAction('Account', button('Save changes'));
      await click('Home');
      await click('Map Maker');
      await firstAction('Map Maker entry', button('Draw road'));
      await click('Home');
      await click(/^Campaign/);
      await firstAction('Campaign solo', button('Play solo'));
      await firstAction('Campaign co-op', button('Invite friends'));
      await firstAction('Campaign join', button('Join group'));
      await click('Invite friends');
      await firstAction('Campaign lobby', button('Ready'));
      await firstAction('Campaign lobby host', button('Start stage'));
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log(JSON.stringify({ passed: true, report }, null, 2));
  } finally {
    await browser.close();
    await server.stop();
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
