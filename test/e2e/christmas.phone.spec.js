import { test, expect } from './fixtures.js';

test('on a phone the Christmas home page fits the screen and its buttons still work', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 24, 10));
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(/christmas/);
  await expect(page.locator('.snowfall')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('.welcome-content h1')).toBeVisible();
  await page.locator('.welcome-content').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/christmas-phone.png` });

  await page.locator('#welcomeNewBtn').click();
  await expect(page.locator('.story-map-wrapper')).toBeVisible();
  await expect(page.locator('.snowfall')).toBeHidden();
});
