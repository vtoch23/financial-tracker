import puppeteer from 'puppeteer';
const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 1000 });
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
await page.goto('http://localhost:4200', { waitUntil: 'networkidle0' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const labels = () => page.$$eval('article input[type=number][aria-label$=" amount"]', (els) => els.map((e) => e.getAttribute('aria-label').replace(' amount', '')));
const removeButtons = () => page.$$eval('article button[aria-label^="Remove "]', (els) => els.map((e) => e.getAttribute('aria-label')));

console.log('rows before :', await labels());
console.log('× buttons   :', await removeButtons());
await page.screenshot({ path: '.e2e-tmp/x-before.png', fullPage: true });

for (const name of ['Remove Tax', 'Remove Rent']) {
  const b = await page.$(`button[aria-label="${name}"]`);
  if (!b) { console.log('MISSING', name); continue; }
  await b.click(); await sleep(150);
}
console.log('rows after  :', await labels());
console.log('Main income has ×:', !!(await page.$('button[aria-label="Remove Main income"]')));
await page.screenshot({ path: '.e2e-tmp/x-after.png', fullPage: true });
await browser.close();
