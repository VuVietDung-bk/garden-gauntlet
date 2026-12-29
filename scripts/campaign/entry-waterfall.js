// Cold access to the first usable screen. An optional pre-UX03 public directory
// supplies the old entry documents while the local server and test stay fixed.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.GG_PLAYWRIGHT || 'playwright');
const { launch } = require('./test-harness');

async function main() {
  const baseline = process.env.GG_ENTRY_BASELINE;
  const server = await launch();
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.GG_CHROMIUM });
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
      if (baseline) {
        await context.route(server.url + '/', route => route.fulfill({ path: path.join(baseline, 'index.html') }));
        for (const file of ['app.js', 'net.js', 'styles.css']) {
          const asset = path.join(baseline, file);
          if (fs.existsSync(asset)) await context.route(server.url + '/' + file, route => route.fulfill({ path: asset }));
        }
      }
      const page = await context.newPage();
      const requests = [];
      const start = Date.now();
      page.on('requestfinished', request => {
        const url = new URL(request.url());
        if (!/\.js$|\/maps\/|map-index\.json/.test(url.pathname)) return;
        const timing = request.timing();
        const name = url.origin === server.url ? url.pathname : url.host + url.pathname;
        requests.push({ name, startMs: Math.round(timing.startTime - start), durationMs: Math.round(timing.responseEnd) });
      });
      await page.goto(server.url, { waitUntil: 'domcontentloaded' });
      const first = page.locator(baseline ? '.authgate' : '.home');
      await first.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const firstScreenMs = Date.now() - start;
      const beforeAction = requests.slice();
      if (!baseline) {
        await page.getByRole('button', { name: /Local hotseat/ }).click();
        await page.locator('.setup-map-picker .map-thumb').waitFor();
      }
      samples.push({ firstScreenMs, beforeAction, afterAction: requests.slice(beforeAction.length) });
      await context.close();
    }
    console.log(JSON.stringify({ browser: browser.version(), baseline: !!baseline, samples }, null, 2));
  } finally {
    await browser?.close();
    await server.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
