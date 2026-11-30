const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const out = process.argv[2];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('http://localhost:4100/', { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${out}/fresh-dashboard.png`, fullPage: true });
  await page.goto('http://localhost:4100/new', { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${out}/fresh-new-eval.png`, fullPage: true });
  await page.click('button:has-text("Red team")');
  await page.screenshot({ path: `${out}/fresh-new-redteam.png`, fullPage: true });
  await browser.close();
})();
