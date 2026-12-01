import { test, expect, openMap } from './fixtures.js';

test('the formatting bar fits the open card on a phone and formats when tapped', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await page.locator('.slice-container .story-card').first().locator('.btn-expand').tap();
  const bar = page.locator('#cardExpandBar');
  await expect(bar.getByRole('button')).toHaveCount(10);

  const modal = await page.locator('.card-expand-modal').boundingBox();
  for (const box of await bar.getByRole('button').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()))) {
    expect(box.x).toBeGreaterThanOrEqual(modal.x);
    expect(box.x + box.width).toBeLessThanOrEqual(modal.x + modal.width);
    expect(box.height).toBeGreaterThanOrEqual(40);
  }

  await page.locator('.card-expand-md .cm-content').tap();
  await page.keyboard.type('Oat milk');
  await bar.getByRole('button', { name: 'Tick box' }).tap();
  await expect(page.locator('#cardExpandBody')).toHaveValue('- [ ] Oat milk');
  await expect(bar.getByRole('button', { name: 'Tick box' })).toHaveAttribute('aria-pressed', 'true');
});

test('the formatting bar fits the notepad on a phone', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await page.goto(page.url().split('#')[0] + '#notes');
  await page.reload();
  const bar = page.locator('#notesBar');
  await expect(bar.getByRole('button')).toHaveCount(10);
  const panel = await page.locator('#notesBody').boundingBox();
  for (const box of await bar.getByRole('button').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()))) {
    expect(box.x).toBeGreaterThanOrEqual(panel.x);
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
  }
  await page.locator('#notesEditor .cm-content').tap();
  await page.keyboard.type('Ask the baristas');
  await bar.getByRole('button', { name: 'Bullet list' }).tap();
  await expect(page.locator('#notesEditor .cm-md-bullet')).toHaveCount(1);
});
