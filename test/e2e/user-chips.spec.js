import { test, expect, openMap } from './fixtures.js';

const MAP = `name: Roll out
users:
  - name: IBD Team
    step: Browse
  - name: FEU Team
    step: Browse
  - name: Change Team
    step: Browse
  - name: Customer
    step: Order
activities:
  - name: Infrastructure setup
    step: Browse
steps:
  - Browse
  - Order
  - Pay
slices:
  - name: MVP
    cards:
      Browse:
        - name: One
`;

const users = (page, column) => page.locator('.users-row .story-column').nth(column);

test('two or more users above a step are chips, one to a line, and one user keeps the full card', async ({ page, createMap }, testInfo) => {
  await openMap(page, await createMap(MAP));
  await expect(users(page, 0)).toHaveClass(/user-chips/);
  await expect(users(page, 1)).not.toHaveClass(/user-chips/);

  const boxes = await users(page, 0).locator('.story-card').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(b => ({ top: Math.round(b.top), left: Math.round(b.left), height: Math.round(b.height), right: Math.round(b.right) })));
  const single = await users(page, 1).locator('.story-card').boundingBox();
  const cell = await users(page, 0).boundingBox();
  // One chip to a line, each the width of the step, so the row is the same height in every browser
  expect(boxes[1].top, 'the second chip is under the first').toBeGreaterThanOrEqual(boxes[0].top + boxes[0].height);
  for (const box of boxes) {
    expect(box.height).toBeLessThan(single.height / 2);
    expect(Math.abs(box.left - Math.round(cell.x)), 'a chip starts at the left of its step').toBeLessThanOrEqual(1);
    expect(Math.abs(box.right - Math.round(cell.x + cell.width)), 'a chip is as wide as its step').toBeLessThanOrEqual(1);
  }
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/chips-${testInfo.project.name}.png`, clip: { x: 0, y: 60, width: 700, height: 420 } });
});

test('a chip can be renamed, and a second user turns a full card into chips', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await openMap(page, id);
  const name = users(page, 0).locator('.story-text').nth(1);
  await name.fill('Front end team');
  await name.blur();
  await expect.poll(async () => JSON.stringify((await pullMap(id)).users)).toContain('Front end team');

  await users(page, 1).locator('.btn-add-story').click();
  await expect(users(page, 1).locator('.story-card')).toHaveCount(2);
  await expect(users(page, 1)).toHaveClass(/user-chips/);
});

test('a chip can be dragged to another place above its step', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await openMap(page, id);
  const names = () => users(page, 0).locator('.story-text').evaluateAll(els => els.map(e => e.value));
  const second = await users(page, 0).locator('.story-card').nth(1).boundingBox();
  const first = await users(page, 0).locator('.story-card').first().boundingBox();
  const x = second.x + second.width / 2, y = second.y + second.height / 2;
  // A busy machine can miss the start of a drag, so let go and try again until the order changes
  await expect(async () => {
    await page.mouse.up();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(first.x + 6, first.y + first.height / 2, { steps: 15 });
    await page.mouse.up();
    expect(await names()).toEqual(['FEU Team', 'IBD Team', 'Change Team']);
  }).toPass({ timeout: 15000 });
  await expect.poll(async () => JSON.stringify((await pullMap(id)).users)).toMatch(/FEU Team.*IBD Team/);
});
