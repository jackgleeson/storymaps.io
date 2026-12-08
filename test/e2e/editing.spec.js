import { test, expect, openMap, stepNames, cardNames, acceptDialog, undo, openMenu } from './fixtures.js';

const openOptions = async (page, card) => {
  await card.hover();
  await card.locator('.btn-options').click();
  const menu = page.locator('.options-menu.visible');
  await expect(menu).toBeVisible();
  return menu;
};

test('a step menu offers Delete Column, not Delete; a card menu offers Delete', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  const stepMenu = await openOptions(page, page.locator('.step').first());
  await expect(stepMenu.locator('.options-delete-column')).toHaveText('Delete Column');
  await expect(stepMenu.locator('.options-delete')).toHaveCount(0);
  await page.mouse.click(5, 790);

  const cardMenu = await openOptions(page, page.locator('.slice-container .story-card').first());
  await expect(cardMenu.locator('.options-delete')).toHaveText('Delete');
});

test('Delete Column asks first, removes the step and its cards, and undo brings them back', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  const menu = await openOptions(page, page.locator('.step').first());
  await menu.locator('.options-delete-column').click();
  expect(await acceptDialog(page)).toBe('Delete this column and all its cards?');
  await expect.poll(() => stepNames(page)).toEqual(['Order', 'Pay']);
  expect(await cardNames(page)).toEqual(['Pick size']);

  await undo(page);
  await expect.poll(() => stepNames(page)).toEqual(['Browse', 'Order', 'Pay']);
  expect(await cardNames(page)).toEqual(['One', 'Two', 'Three']);
});

test('Delete Card with a story and a step selected deletes only the story', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  const card = page.locator('.slice-container .story-card').first();
  const box = await card.boundingBox();
  await card.click({ position: { x: box.width / 2, y: box.height - 4 } });
  await page.locator('.step').nth(2).click({ position: { x: 6, y: 6 }, modifiers: ['Shift'] });
  await page.locator('.selection-toolbar-delete').click();
  expect(await acceptDialog(page)).toBe('Delete 1 card?');
  await expect.poll(() => cardNames(page)).toEqual(['Two', 'Three']);
  expect(await stepNames(page)).toEqual(['Browse', 'Order', 'Pay']);
  await expect(page.locator('.step-placeholder:not(.phantom-step)')).toHaveCount(0);
});

test('colour swatches show the first letter of the legend name for their colour', async ({ page }) => {
  await page.goto('/new');
  const card = page.locator('.slice-container .story-card').first();
  let menu = await openOptions(page, card);
  await expect(menu.locator('.color-swatch[title="Questions (lime)"]')).toHaveText('Q');
  await expect(menu.locator('.color-swatch[title="Tasks (yellow)"]')).toHaveText('T');
  await expect(menu.locator('.color-swatch[title="Edge cases (rose)"]')).toHaveText('E');
  // A colour with no legend entry stays plain
  await expect(menu.locator('.color-swatch[title="red"]')).toHaveText('');
  await page.mouse.click(5, 790);

  // Renaming the legend entry changes the letter
  if (!(await page.locator('#legendPanel').isVisible())) await page.locator('#legendToggle').click();
  const label = page.locator('.legend-label').nth(2);
  await label.fill('Risks');
  await label.press('Enter');
  menu = await openOptions(page, card);
  await expect(menu.locator('.color-swatch[title="Risks (lime)"]')).toHaveText('R');
  await page.mouse.click(5, 790);

  // The bulk colour panel shows the letters too
  const box = await card.boundingBox();
  await card.click({ position: { x: box.width / 2, y: box.height - 4 } });
  await page.locator('.selection-toolbar-color').click();
  await expect(page.locator('.selection-toolbar-color-swatch[title="Risks (lime)"]')).toHaveText('R');
  await page.keyboard.press('Escape');

  // So do the expanded card and the legend's own colour picker
  await card.hover();
  await card.locator('.btn-expand').click();
  const expanded = page.locator('.card-expand-swatch[title="Risks (lime)"]');
  if (!(await expanded.isVisible())) await page.locator('.card-expand-summary').click();
  await expect(expanded).toHaveText('R');
  await expect(expanded).toHaveAttribute('aria-label', 'Risks (lime)');
  await page.keyboard.press('Escape');
  await page.locator('.legend-swatch').first().click();
  await expect(page.locator('.legend-color-picker .color-swatch[title="Risks (lime)"]')).toHaveText('R');
});

test('0 story points are saved', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  const menu = await openOptions(page, page.locator('.slice-container .story-card').first());
  await menu.locator('.points-input').fill('0');
  await page.mouse.click(5, 790);
  await expect.poll(async () => (await pullMap(id)).slices[0].cards[0][0].points).toBe(0);
});

test('pressing Enter in the points box saves the points', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  const menu = await openOptions(page, page.locator('.slice-container .story-card').first());
  await menu.locator('.points-input').fill('5');
  await menu.locator('.points-input').press('Enter');
  await expect.poll(async () => (await pullMap(id)).slices[0].cards[0][0].points).toBe(5);
});

test('undo does nothing on a new map, even after editing another one', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  const menu = await openOptions(page, page.locator('.step').first());
  await menu.locator('.color-swatch').nth(2).click();

  await openMenu(page, 'newMapBtn');
  await acceptDialog(page);
  await expect(page).not.toHaveURL(/Coffee/);
  await expect.poll(() => stepNames(page)).toEqual(['New Step']);

  await undo(page);
  await page.waitForTimeout(300);
  expect(await stepNames(page)).toEqual(['New Step']);
  await expect(page.locator('#boardName')).toHaveValue('');
});

test('clicking into a card that still has its starter text selects it, so typing replaces it', async ({ page }) => {
  await page.goto('/new');
  const activity = page.locator('.activities-row .story-card textarea').first();
  await expect(activity).toHaveValue('New Activity');
  // Click by position, partway into the text, as a person would
  const box = await activity.boundingBox();
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
  await page.keyboard.type('Order Coffee');
  await expect(activity).toHaveValue('Order Coffee');
  // Once renamed, a click places the cursor as usual
  await page.keyboard.press('Tab');
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await page.keyboard.type('!');
  await expect(activity).not.toHaveValue('!');
});

test('dragging a selection box selects the cards under it, and no add slot appears under the pointer', async ({ page, createMap }) => {
  const id = await createMap(`name: Box
steps:
  - A
  - B
slices:
  - name: MVP
    cards:
      A:
        - name: first
      B:
        - name: second
`);
  await openMap(page, id, 2);
  const first = await page.locator('.slice-container .story-card').first().boundingBox();
  const second = await page.locator('.slice-container .story-card').nth(1).boundingBox();
  // The empty slot in the users row above the second column shows "+ user" when the pointer is on it
  const slot = page.locator('.users-row .empty-backbone-column').nth(1);
  const slotBox = await slot.boundingBox();
  // Start in the empty space under the cards and drag up to the slot in the users row
  await page.mouse.move(second.x + second.width + 30, second.y + second.height + 120);
  await page.mouse.down();
  await page.mouse.move(first.x + 10, first.y + 10, { steps: 10 });
  await page.mouse.move(slotBox.x + slotBox.width / 2, slotBox.y + slotBox.height / 2, { steps: 10 });
  await expect(page.locator('.marquee-rect')).toBeVisible();
  expect(await slot.evaluate(el => el.matches(':hover'))).toBe(false);
  await page.mouse.move(first.x + 10, first.y + 10, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.slice-container .story-card.card-selected')).toHaveCount(2);
  // Once the box is gone, the slot answers the pointer again
  await page.mouse.move(slotBox.x + slotBox.width / 2, slotBox.y + slotBox.height / 2, { steps: 5 });
  expect(await slot.evaluate(el => el.matches(':hover'))).toBe(true);
});

test('a selection range scrolls the story map at its edge and keeps where it started', async ({ page, createMap }) => {
  const id = await createMap(`name: Tall
steps:
  - A
slices:
  - name: MVP
    cards:
      A:
        - name: card 1
        - name: card 2
        - name: card 3
        - name: card 4
        - name: card 5
        - name: card 6
        - name: card 7
        - name: card 8
        - name: card 9
        - name: card 10
        - name: card 11
        - name: card 12
        - name: card 13
        - name: card 14
        - name: card 15
        - name: card 16
`);
  await openMap(page, id, 1);
  const wrapper = page.locator('#storyMapWrapper');
  const first = await page.locator('.slice-container .story-card').first().boundingBox();
  const area = await wrapper.boundingBox();
  // The last card is below the screen to begin with
  expect(await page.locator('.slice-container .story-card').last().evaluate(el => el.getBoundingClientRect().top > window.innerHeight)).toBe(true);
  // Start in the empty space right of the first card, above its top, and drag to the bottom edge
  await page.mouse.move(first.x + first.width + 60, first.y - 10);
  await page.mouse.down();
  await page.mouse.move(first.x + 10, area.y + area.height - 10, { steps: 10 });
  // Holding still at the edge goes on scrolling, down to the end
  await expect.poll(() => wrapper.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
  // The range still starts where it was drawn from, now above the screen
  expect(await page.locator('.marquee-rect').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(first.y - 10);
  await page.mouse.up();
  await expect(page.locator('.slice-container .story-card.card-selected')).toHaveCount(16);
});

test('dragging a card selects no text in the cards it passes over', async ({ page, createMap }) => {
  const id = await createMap(`name: Drag
steps:
  - A
  - B
slices:
  - name: MVP
    cards:
      A:
        - name: first card with some words
        - name: second card with some words
        - name: third card with some words
      B:
        - name: fourth card with some words
`);
  await openMap(page, id, 2);
  const box = await page.locator('.slice-container .story-card').first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  // Grab the card by its text, as people do, and carry it down and across
  // A busy machine can miss the start of a drag, so let go and try again until the card is in the air
  await expect(async () => {
    await page.mouse.up();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 120, { steps: 15 });
    await page.mouse.move(x + 200, y + 150, { steps: 15 });
    await expect(page.locator('.sortable-drag')).toBeVisible({ timeout: 1000 });
  }).toPass();
  const selected = () => page.evaluate(() => String(window.getSelection()) +
    [...document.querySelectorAll('#storyMap textarea')].map(t => t.value.slice(t.selectionStart, t.selectionEnd)).join(''));
  expect(await selected()).toBe('');
  await page.mouse.up();
  // Text can be selected again once the card is dropped
  await expect(page.locator('body')).not.toHaveClass(/dragging-cards/);
});

test('the log says which card and which step were renamed', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  const newest = page.locator('#logList .log-text').first();

  await page.locator('.slice-container .story-card textarea').first().fill('Starten');
  await expect(newest).toHaveText('You: Edited card name "Starten"', { timeout: 5000 });

  await page.locator('.step .step-text').first().fill('Look around');
  await expect(newest).toHaveText('You: Edited step name "Look around"', { timeout: 5000 });
});
