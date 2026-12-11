import { test, expect, openMap } from './fixtures.js';

// Two complete slices come first in the story map, then two open ones and a closed one
const MAP = `name: Coffee app
steps:
  - Browse
  - Order
  - Pay
slices:
  - name: Pilot
    collapsed: true
    cards:
      Browse:
        - name: Drink list with prices
          status: done
  - name: Menu
    collapsed: true
    cards:
      Order:
        - name: Pick size
          status: done
  - name: Gift cards
    cards:
      Browse:
        - name: Show gift card balance
          status: done
      Pay:
        - name: Pay with a gift card
          status: in-progress
  - name: Delivery
    cards:
      Order:
        - name: Add an address
  - name: Later
    collapsed: true
    closedReason: closed
    cards:
      Pay:
        - name: Split the bill
`;

const drawn = (page) => page.locator('#storyMap .slice-container, #storyMap .complete-slices-separator').evaluateAll(els =>
  els.map(el => el.classList.contains('complete-slices-separator') ? '--- ' + el.textContent : el.querySelector('.slice-label, .slice-completed-name')?.textContent.trim()));

test('complete slices are drawn below the others, under a separator, and keep their place in the story map', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await openMap(page, id);
  await expect.poll(() => drawn(page)).toEqual(['Gift cards', 'Delivery', 'Later', '--- Complete', 'Pilot', 'Menu']);

  // Opening a complete slice again draws it back in its own place, and the order in the map never changed
  await page.locator('.slice-container', { hasText: 'Pilot' }).locator('.btn-slice-menu').click();
  await page.getByRole('button', { name: 'Reopen' }).click();
  await expect.poll(() => drawn(page)).toEqual(['Pilot', 'Gift cards', 'Delivery', 'Later', '--- Complete', 'Menu']);
  const map = await pullMap(id);
  expect(map.slices.map(s => s.name)).toEqual(['Pilot', 'Menu', 'Gift cards', 'Delivery', 'Later']);
});

test('a story map with no complete slice has no separator', async ({ page, createMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await expect(page.locator('.complete-slices-separator')).toHaveCount(0);
});

// Pick a slice up by its handle and carry it to the bottom edge of each slice named, in turn.
// With "until", the pointer keeps moving a little at the last stop until the slices are drawn in
// that order. On a busy machine the pointer can pass over a slice before the page acts on it,
// and the story map can scroll under the pointer, so each move aims at where the slice is now.
const dragSlice = async (page, name, ...onto) => {
  const until = Array.isArray(onto.at(-1)) ? onto.pop() : null;
  const container = (n) => page.locator('.slice-container', { has: page.locator('.slice-completed-name, .slice-label', { hasText: n }) });
  await container(name).locator('.slice-label-container').hover();
  const from = await container(name).locator('.slice-drag-handle').boundingBox();
  const x = from.x + from.width / 2;
  // The drag has started once the slice is marked as picked up. On a busy machine the first try
  // can come to nothing, so it is tried again.
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, from.y + from.height / 2 + 15, { steps: 5 });
    const started = await page.locator('.slice-container.sortable-ghost').waitFor({ state: 'attached', timeout: 1500 }).then(() => true, () => false);
    if (started) break;
    await page.mouse.up();
  }
  for (const stop of onto) {
    const to = await container(stop).boundingBox();
    await page.mouse.move(x, to.y + to.height - 4, { steps: 60 });
    await page.waitForTimeout(400);
    if (until && stop === onto.at(-1)) {
      for (let i = 0; i < 40 && JSON.stringify(await drawn(page)) !== JSON.stringify(until); i++) {
        // The handle sits in the label, which is not as tall as the slice, so aim at the label
        const now = await container(stop).locator('.slice-label-container').boundingBox();
        await page.mouse.move(x, now.y + now.height / 2 + (i % 2 ? 4 : -4), { steps: 3 });
        await page.waitForTimeout(150);
      }
    }
  }
  await page.mouse.up();
};

test('dragging a complete slice reorders the complete slices only', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openMap(page, id);
  const swapped = ['Gift cards', 'Delivery', 'Later', '--- Complete', 'Menu', 'Pilot'];
  await dragSlice(page, 'Pilot', 'Menu', swapped);
  await expect.poll(() => drawn(page)).toEqual(swapped);
  // The two complete slices swap the places they held in the story map, and the others stay put
  await expect.poll(async () => (await pullMap(id)).slices.map(s => s.name)).toEqual(['Menu', 'Pilot', 'Gift cards', 'Delivery', 'Later']);
});

test('a slice dragged past the separator stays on its own side', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openMap(page, id);
  // Carried down over the complete slices, an open slice lands among the open ones. Where among
  // them depends on the path of the pointer, so only the two sides are checked.
  await dragSlice(page, 'Gift cards', 'Menu');
  await expect(page.locator('.sortable-drag, .sortable-ghost, .sortable-chosen')).toHaveCount(0);
  const order = await drawn(page);
  expect(order.slice(3)).toEqual(['--- Complete', 'Pilot', 'Menu']);
  expect([...order.slice(0, 3)].sort()).toEqual(['Delivery', 'Gift cards', 'Later']);
  // The complete slices keep their places in the story map, and the dragged slice is still open
  expect((await pullMap(id)).slices.slice(0, 2).map(s => s.name)).toEqual(['Pilot', 'Menu']);
  await expect(page.locator('.slice-container', { has: page.locator('.slice-label', { hasText: 'Gift cards' }) })).not.toHaveClass(/slice-collapsed/);
});

test('the Overview counts every slice in its tiles, and only the open and closed ones under Progress', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP));
  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await expect(panel.locator('.map-stats-tile').nth(0)).toHaveText('6cards');
  // The note sits straight under the tiles
  await expect(panel.locator('.map-stats-tiles + .map-stats-note')).toHaveText('Includes 2 complete slices');
  await expect(panel.locator('.map-stats-slice .map-stats-slice-name')).toHaveText(['Gift cards', 'Delivery', 'Later']);
  // The two done cards in the complete slices are not in the status counts
  await expect(panel.locator('.map-stats-key span')).toHaveText(['1 done', '1 in progress', '2 no status']);
});

test('with every slice complete, the Overview shows the tiles and the note with no Progress', async ({ page, createMap }) => {
  const id = await createMap(MAP.replace('  - name: Gift cards\n', '  - name: Gift cards\n    collapsed: true\n').replace('  - name: Delivery\n', '  - name: Delivery\n    collapsed: true\n').replace('    closedReason: closed\n', ''));
  await openMap(page, id);
  await expect.poll(() => drawn(page)).toEqual(['--- Complete', 'Pilot', 'Menu', 'Gift cards', 'Delivery', 'Later']);
  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await expect(panel.locator('.map-stats-note')).toHaveText('Includes 5 complete slices');
  await expect(panel.locator('.map-stats-slices, .map-stats-key, .map-stats-empty')).toHaveCount(0);
  await expect(panel.locator('.map-stats-tile').nth(0)).toHaveText('6cards');
});

test('holding a slice by its handle does not scroll the story map sideways', async ({ page, createMap }) => {
  const id = await createMap(MAP);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openMap(page, id);
  const slice = page.locator('.slice-container').first();
  await slice.locator('.slice-label-container').hover();
  const handle = await slice.locator('.slice-drag-handle').boundingBox();
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
  const scrollLeft = () => page.evaluate(() => document.getElementById('storyMapWrapper').scrollLeft);
  const before = await scrollLeft();
  expect(before).toBeGreaterThan(0);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 15, { steps: 5 });
  // The handle is by the left edge. Held there, the story map used to slide all the way across.
  for (let i = 0; i < 15; i++) {
    await page.mouse.move(x, y + 15 + (i % 2) * 3);
    await page.waitForTimeout(100);
  }
  expect(await scrollLeft()).toBe(before);
  await page.mouse.up();
});
