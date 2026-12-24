import { test, expect } from './fixtures.js';

const SHOTS = process.env.SHOT_DIR;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const after = (page, selector, pseudo, prop) => page.locator(selector).first().evaluate((el, [ps, p]) => getComputedStyle(el, ps)[p], [pseudo, prop]);

test('the home page dresses up for Christmas in December', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 24, 10));
  await page.addInitScript(() => localStorage.setItem('darkMode', 'false'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(/christmas/);

  // Lights under the header, a hat on the logo, a greeting over the heading, snow on the picture and button
  expect(await after(page, '.header', '::after', 'backgroundImage')).toContain('svg');
  expect(await after(page, '.logo', '::before', 'backgroundImage')).toContain('svg');
  expect(await after(page, '.welcome-content', '::before', 'content')).toBe('"Merry Christmas"');
  expect(await after(page, '.welcome-visual picture', '::after', 'backgroundImage')).toContain('svg');
  expect(await after(page, '#welcomeTourBtn', '::before', 'backgroundImage')).toContain('svg');
  await expect(page.locator('.welcome-content h1')).toHaveText('Welcome to Storymaps.io');

  // Snow falls over the page and never takes a click
  const snow = page.locator('.snowfall');
  await expect(snow).toBeVisible();
  expect(await snow.locator('i').count()).toBeGreaterThan(40);
  expect(await snow.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'christmas-light');

  // On a story map none of it shows
  await page.locator('#welcomeNewBtn').click();
  await expect(page.locator('.story-map-wrapper')).toBeVisible();
  await expect(snow).toBeHidden();
  expect(await after(page, '.header', '::after', 'content')).toBe('none');
  expect(await after(page, '.logo', '::before', 'content')).toBe('none');
  await shot(page, 'christmas-map');
});

test('in dark mode the snow is white and the lights glow', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 24, 10));
  await page.addInitScript(() => localStorage.setItem('darkMode', 'true'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(/dark-mode/);
  await expect(page.locator('.snowfall')).toBeVisible();
  expect(await page.locator('.snowfall i').first().evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
  const lights = (dark) => page.evaluate((on) => {
    document.documentElement.classList.toggle('dark-mode', on);
    return getComputedStyle(document.querySelector('.header'), '::after').backgroundImage;
  }, dark);
  expect(await lights(true)).not.toBe(await lights(false));
  await lights(true);
  await page.locator('.welcome-content').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await shot(page, 'christmas-dark');
});

test('the snow stays still for people who ask for less motion', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 1, 10));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('.snowfall')).toBeVisible();
  expect(await page.locator('.snowfall-layer').first().evaluate(el => getComputedStyle(el).animationName)).toBe('none');
});

for (const [label, date] of [['27 December', new Date(2026, 11, 27, 10)], ['30 November', new Date(2026, 10, 30, 10)]]) {
  test(`the home page is its usual self on ${label}`, async ({ page }) => {
    await page.clock.setFixedTime(date);
    await page.goto('/');
    await expect(page.locator('.welcome-content h1')).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/christmas/);
    await expect(page.locator('.snowfall')).toHaveCount(0);
    expect(await after(page, '.header', '::after', 'content')).toBe('none');
    expect(await after(page, '.welcome-content', '::before', 'content')).toBe('none');
  });
}
