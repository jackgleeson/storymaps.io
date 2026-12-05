import { test, expect, openMap } from './fixtures.js';

// Phase 1 has one card done, one in progress and one blocked; Phase 2 is open after it
const MAP = `name: Coffee app
steps:
  - Browse
  - Order
slices:
  - name: Phase 1
    cards:
      Browse:
        - name: Drink list with prices
          status: done
        - name: Search by name
          status: in-progress
      Order:
        - name: Pick size
          status: blocked
  - name: Phase 2
    cards:
      Browse:
        - name: Favourites
`;

const slice = (page, i) => page.locator('.slice-container').nth(i);
const markComplete = async (page, i = 0) => {
  await slice(page, i).locator('.btn-slice-menu').click();
  await page.getByRole('button', { name: 'Mark Complete' }).click();
};
// A slice marked complete is drawn below the open ones, so it is the last on the page
const complete = (page) => page.locator('.slice-container.slice-collapsed').last();
const cardNames = (page, i) => slice(page, i).locator('.story-card textarea').evaluateAll(els => els.map(e => e.value));

test('marking a slice complete offers to move the cards that are not done to the next slice', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await openMap(page, id, 2);
  await markComplete(page);
  await expect(page.locator('.dialog-message')).toHaveText(
    '2 cards in "Phase 1" aren\'t done. Move them to the top of "Phase 2", then mark "Phase 1" complete?');
  await page.getByRole('button', { name: 'Move and complete' }).click();

  await expect(complete(page).locator('.slice-completed-name')).toHaveText('Phase 1');
  await expect(complete(page).locator('.slice-card-count')).toHaveText('1 card');
  // The moved cards go to the top of the same steps, in order. Phase 2 is now drawn first.
  await expect.poll(() => cardNames(page, 0)).toEqual(['Search by name', 'Favourites', 'Pick size']);
  await expect.poll(async () => {
    const map = await pullMap(id);
    return [map.slices[0].cards[0].length, map.slices[1].cards[0][0]?.name];
  }).toEqual([1, 'Search by name']);

  // One undo puts everything back
  await page.locator('#undoBtn').click();
  await expect(slice(page, 0)).not.toHaveClass(/slice-collapsed/);
  await expect.poll(() => cardNames(page, 0)).toEqual(['Drink list with prices', 'Search by name', 'Pick size']);
});

test('completing anyway notes the cards that are not done on the banner, and the Overview stops listing the slice', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP), 2);
  await markComplete(page);
  await page.getByRole('button', { name: 'Complete anyway' }).click();
  await expect(complete(page).locator('.slice-card-count')).toHaveText('3 cards');
  await expect(complete(page).locator('.slice-not-done')).toHaveText('2 not done');

  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await expect(panel.locator('.map-stats-slice .map-stats-slice-name')).toHaveText(['Phase 2']);
  await expect(panel.locator('.map-stats-note')).toHaveText('Includes 1 complete slice');
});

test('cancelling leaves the slice open', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP), 2);
  await markComplete(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(slice(page, 0)).not.toHaveClass(/slice-collapsed/);
  await expect(slice(page, 0).locator('.story-card')).toHaveCount(3);
});

test('with no open slice after it, the cards move to a new slice', async ({ page, createMap, pullMap }) => {
  // Phase 2 is already complete, so it can't take the cards
  const id = await createMap(MAP.replace('  - name: Phase 2\n', '  - name: Phase 2\n    collapsed: true\n    closedReason: complete\n'));
  await openMap(page, id, 2);
  await markComplete(page);
  await expect(page.locator('.dialog-message')).toContainText('Move them to a new slice after it');
  await page.getByRole('button', { name: 'Move and complete' }).click();
  await expect(page.locator('.slice-container')).toHaveCount(3);
  // The new slice is the only open one, so it is drawn first, above the two complete ones
  await expect(slice(page, 0).locator('.slice-label')).toHaveText('Carried over from Phase 1');
  await expect.poll(() => cardNames(page, 0)).toEqual(['Search by name', 'Pick size']);
  await expect.poll(async () => (await pullMap(id)).slices.map(s => s.name)).toEqual(['Phase 1', 'Carried over from Phase 1', 'Phase 2']);
});

test('a slice with no statuses is marked complete without asking', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP.replace(/\n {10}status: [a-z-]+/g, '')), 2);
  await markComplete(page);
  await expect(complete(page).locator('.slice-completed-name')).toHaveText('Phase 1');
  await expect(page.locator('.dialog-overlay.visible')).toHaveCount(0);
  await expect(complete(page).locator('.slice-card-count')).toHaveText('3 cards');
});

test('Close folds a slice with a Closed banner', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP), 2);
  await slice(page, 0).locator('.btn-slice-menu').click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(slice(page, 0).locator('.slice-closed-banner')).toContainText('Closed');
  await expect(slice(page, 0).locator('.slice-card-count')).toHaveText('3 cards');
});
