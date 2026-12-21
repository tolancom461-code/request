import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function printPlan(html) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const chrome = process.env.CHROME_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(chrome ? { executablePath: chrome } : existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
    args: ['--disable-background-networking', '--disable-sync', '--disable-extensions'],
  });
  const dir = mkdtempSync(join(tmpdir(), 'rom-docs-'));
  const file = join(dir, 'plan.html');
  try {
    writeFileSync(file, html);
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1360, 768, 390]) {
      await page.setViewportSize({ width, height: 860 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'Horizontal overflow');
      assert.equal(await page.locator('article').count(), 24);
      assert(await page.evaluate(() => [...document.links].every(a => !!document.getElementById(a.hash.slice(1)))),
        'Unresolved HTML link');
      await page.fill('#lookup', 'كلمةغيرمتاحة');
      assert(await page.locator('#none').isVisible());
      await page.fill('#lookup', 'مدخل البيانات');
      assert(await page.locator('#s02').isVisible());
      await page.fill('#lookup', '');
      assert.equal(await page.locator('article:not([hidden])').count(), 24);
      if (await page.locator('#toggle').isVisible()) await page.click('#toggle');
      await page.locator('nav [href="#s05"]').click();
      await page.waitForURL(url => url.hash === '#s05');
      await page.locator('#s05 footer a').click();
      await page.locator('#index .ig [href="#s22"]').click();
      await page.waitForURL(url => url.hash === '#s22');
      console.log('Search, navigation and width OK at', width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.fonts.ready);
    const overflow = await page.evaluate(() => [...document.querySelectorAll('.page')].filter(p =>
      p.querySelector('.body').getBoundingClientRect().bottom > p.querySelector('footer').getBoundingClientRect().top ||
      [...p.querySelectorAll('td,th,h1,h2,h3,p,aside')].some(e => e.scrollWidth > e.clientWidth + 2)
    ).map(p => p.id));
    assert.deepEqual(overflow, [], 'Check print layout in ' + overflow.join(', '));
    assert.deepEqual(errors, []);
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
    assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, 26, 'Unexpected page count');
    console.log('PDF: 26 pages, no detected overflow');
    return pdf;
  } finally {
    await browser.close();
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(dir);
  }
}
