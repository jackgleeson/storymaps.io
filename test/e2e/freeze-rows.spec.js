import { test, expect, openMap, stepNames } from './fixtures.js';

// A map tall enough to scroll well past the top rows
const LONG_MAP = `name: Long map
users:
  - name: Customer
activities:
  - name: Order coffee
steps:
  - Browse
  - Order
  - Pay
slices:
  - name: MVP
    cards:
      Browse:
${Array.from({ length: 24 }, (_, i) => `        - name: Card ${i + 1}`).join('\n')}
`;

// How far each top row sits below the top of the map area, in screen pixels
const rowTops = (page) => page.evaluate(() => {
  const top = document.getElementById('storyMapWrapper').getBoundingClientRect().top;
  const at = (cls) => document.querySelector(`#storyMap .${cls}`).getBoundingClientRect().top - top;
  return { users: at('users-row'), activities: at('activities-row'), steps: at('steps-row') };
});

const scrollDown = (page, px) => page.locator('#storyMapWrapper').evaluate((el, px) => { el.scrollTop += px; }, px);

const choose = async (page, value) => {
  await page.locator('#toggleFreezeBtn').click();
  await page.locator(`#freezeMenu input[value="${value}"]`).check();
  await page.keyboard.press('Escape');
  await expect(page.locator('#freezeMenu')).toBeHidden();
};

test('rows chosen in the menu stay at the top while scrolling, at any zoom', async ({ page, createMap }) => {
  const id = await createMap(LONG_MAP);
  await openMap(page, id);
  // Activities and steps are frozen until someone picks otherwise
  await expect(page.locator('#freezeMenu input[value="activities"]')).toBeChecked();
  await expect(page.locator('#toggleFreezeBtn')).toHaveClass(/active/);

  await choose(page, 'steps');
  await expect(page.locator('#toggleFreezeBtn')).toHaveClass(/active/);
  await scrollDown(page, 900);
  await expect.poll(async () => Math.abs((await rowTops(page)).steps)).toBeLessThan(1.5);
  expect((await rowTops(page)).users).toBeLessThan(-20);

  // Zooming while scrolled keeps the steps at the top
  await page.locator('#zoomOut').click();
  await scrollDown(page, 200);
  await expect.poll(async () => Math.abs((await rowTops(page)).steps)).toBeLessThan(1.5);

  // All three rows stack at the top, in order
  await choose(page, 'all');
  await expect.poll(async () => Math.abs((await rowTops(page)).users)).toBeLessThan(1.5);
  const all = await rowTops(page);
  expect(all.activities).toBeGreaterThan(all.users);
  expect(all.steps).toBeGreaterThan(all.activities);

  // Nothing lets them scroll away again
  await choose(page, 'off');
  await expect(page.locator('.frozen-row')).toHaveCount(0);
  expect((await rowTops(page)).steps).toBeLessThan(-20);
});

test('the choice is kept for this browser, and frozen steps can still be edited', async ({ page, createMap, pullMap, openSecondTab }) => {
  const id = await createMap(LONG_MAP);
  await openMap(page, id);
  await choose(page, 'activities');

  await page.reload();
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(page.locator('#freezeMenu input[value="activities"]')).toBeChecked();
  await scrollDown(page, 900);
  await expect.poll(async () => Math.abs((await rowTops(page)).activities)).toBeLessThan(1.5);

  // Rename a step while it is frozen at the top
  const pay = page.locator('.step .step-text').nth(2);
  await pay.click();
  await pay.fill('Checkout');
  await pay.blur();
  await expect.poll(async () => (await pullMap(id)).steps.map(s => s.name ?? s)).toContain('Checkout');

  // A change from someone else redraws the map; the rows stay frozen
  const other = await openSecondTab();
  await openMap(other, id);
  const otherFirst = other.locator('.step .step-text').first();
  await otherFirst.click();
  await otherFirst.fill('Menu');
  await otherFirst.blur();
  await expect.poll(() => stepNames(page)).toContain('Menu');
  await expect.poll(async () => Math.abs((await rowTops(page)).activities)).toBeLessThan(1.5);
  expect(await stepNames(page)).toContain('Checkout');
});

test('zooming in at the top keeps the rows in place, not stuck over the cards below', async ({ page, createMap }) => {
  const id = await createMap(LONG_MAP);
  await page.addInitScript(() => localStorage.setItem('freezeRows', 'all'));
  await openMap(page, id);

  for (let i = 0; i < 4; i++) await page.locator('#zoomIn').click();
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/rows-stuck/);
  const gap = await page.evaluate(() => {
    const steps = document.querySelector('#storyMap .steps-row').getBoundingClientRect();
    const card = document.querySelector('#storyMap .slice-container .story-card').getBoundingClientRect();
    return card.top - steps.bottom;
  });
  expect(gap).toBeGreaterThan(0);
});

// Where another person's cursor tip is drawn, and whether it lies inside an element on this screen
const cursorInside = (page, selector) => page.evaluate((selector) => {
  const cursor = document.querySelector('.remote-cursor');
  if (!cursor) return false;
  const tip = cursor.getBoundingClientRect();
  const box = document.querySelector(selector).getBoundingClientRect();
  return tip.left >= box.left && tip.left <= box.right && tip.top >= box.top && tip.top <= box.bottom;
}, selector);

const pointAt = async (page, selector) => {
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width / 2 - 5, box.y + box.height / 2 - 5);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
};

test('a cursor over the frozen rows shows over the same rows on the other screen', async ({ page, createMap, openSecondTab }) => {
  const id = await createMap(LONG_MAP);
  const other = await openSecondTab();
  await openMap(page, id);
  await openMap(other, id);

  // One screen scrolled with its rows frozen at the top, the other at the top of the map
  await scrollDown(page, 900);
  await expect(page.locator('#storyMapWrapper')).toHaveClass(/rows-stuck/);
  await expect(other.locator('#storyMapWrapper')).not.toHaveClass(/rows-stuck/);

  await pointAt(page, '.step:nth-child(4)');
  await expect.poll(() => cursorInside(other, '.step:nth-child(4)')).toBe(true);

  await pointAt(other, '.step:nth-child(2)');
  await expect.poll(() => cursorInside(page, '.step:nth-child(2)')).toBe(true);

  // Still over the step after this screen scrolls further, as the frozen rows don't move
  await scrollDown(page, 200);
  await expect.poll(() => cursorInside(page, '.step:nth-child(2)')).toBe(true);
});

// Click by position: a locator click scrolls its target into view first, which hides the bug
const clickAt = async (page, locator) => {
  const box = await locator.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

for (const stuck of [false, true]) {
  test(`clicking, adding and typing in cards in the frozen rows leaves the map where it is${stuck ? ', with the rows stuck' : ''}`, async ({ page, createMap }) => {
    // All three rows frozen, so the users row is in reach after scrolling
    await page.addInitScript(() => localStorage.setItem('freezeRows', 'all'));
    await openMap(page, await createMap(LONG_MAP));
    const wrapper = page.locator('#storyMapWrapper');
    if (stuck) await scrollDown(page, 700);
    const scrollTop = () => wrapper.evaluate(w => w.scrollTop);
    const before = await scrollTop();

    await clickAt(page, page.locator('.users-row .story-card textarea').first());
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Regular customer', { delay: 20 });
    expect(await scrollTop()).toBe(before);

    // A new user card, made with the + button and typed in
    await page.locator('.users-row .story-card').first().hover();
    await clickAt(page, page.locator('.users-row .btn-add-story').first());
    await expect(page.locator('.users-row .story-card')).toHaveCount(2);
    // Two users are drawn as chips, so the rows get shorter as the name is typed. Scrolled down,
    // the browser moves the scroll position by the same amount, and the map stays put on screen.
    const cardTop = () => page.locator('.slice-container .story-card').nth(10).evaluate(c => Math.round(c.getBoundingClientRect().top));
    const onScreen = await cardTop();
    await page.keyboard.type('Barista', { delay: 20 });
    await expect(page.locator('.users-row .story-text').nth(1)).toHaveValue('Barista');
    // To the pixel or one off: the card sits at a fraction of a pixel, which rounds either way
    if (stuck) expect(Math.abs(await cardTop() - onScreen)).toBeLessThanOrEqual(1);
    else expect(await scrollTop()).toBe(before);
    const afterTyping = await scrollTop();

    // Tab from card to card along the rows, as far as the last step, the end of the frozen rows
    await clickAt(page, page.locator('.activities-row .story-card textarea').first());
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await expect(page.locator('.step .step-text').last()).toBeFocused();
    expect(await scrollTop()).toBe(afterTyping);
  });
}

test('a card that gets focus under the stuck rows comes down below them', async ({ page, createMap }) => {
  await openMap(page, await createMap(LONG_MAP));
  await scrollDown(page, 900);
  const card = page.locator('.slice-container .story-card').nth(2);
  const rowsBottom = () => page.locator('#storyMap .steps-row').evaluate(r => r.getBoundingClientRect().bottom);
  expect((await card.boundingBox()).y).toBeLessThan(await rowsBottom());
  await card.locator('textarea').focus();
  expect((await card.boundingBox()).y).toBeGreaterThanOrEqual(await rowsBottom());
});

const TAGS_MAP = `name: Tags map
users:
  - name: Customer
activities:
  - name: Order coffee
steps:
  - Browse
  - Order
  - Pay
slices:
  - name: MVP
    cards:
      Browse:
        - name: Tagged card
          tags: [frontend, backend, payments, mobile]
${Array.from({ length: 24 }, (_, i) => `        - name: Card ${i + 1}`).join('\n')}
`;

// Where the tags popover of the first card sits against its +N button and the bottom of the top rows
const popoverPlace = (page) => page.evaluate(() => {
  const more = document.querySelector('.slice-container .story-card .card-tag-overflow');
  const popover = more.querySelector('.card-tags-popover').getBoundingClientRect();
  const button = more.getBoundingClientRect();
  const rows = document.querySelector('#storyMap .map-top').getBoundingClientRect().bottom;
  return { shown: popover.height > 0, clearOfRows: popover.top >= rows, below: popover.top >= button.bottom, above: popover.bottom <= button.top };
});

test('the tags popover opens below a card when the frozen rows would cover it', async ({ page, createMap }) => {
  await openMap(page, await createMap(TAGS_MAP));
  await choose(page, 'all');
  const more = page.locator('.slice-container .story-card').first().locator('.card-tag-overflow');

  await more.hover();
  expect(await popoverPlace(page)).toEqual({ shown: true, clearOfRows: true, below: true, above: false });
  await expect(page.locator('.card-tags-popover.below')).toHaveCount(1);
});

test('the tags popover opens above a card when there is room', async ({ page, createMap }) => {
  await openMap(page, await createMap(TAGS_MAP));
  // With nothing frozen, the rows above don't cover the popover
  await choose(page, 'off');
  const more = page.locator('.slice-container .story-card').first().locator('.card-tag-overflow');

  await more.hover();
  const place = await popoverPlace(page);
  expect(place).toMatchObject({ shown: true, above: true, below: false });
  await expect(page.locator('.card-tags-popover.below')).toHaveCount(0);
});

test('the tags popover sits above other cards and the card buttons stay out of its way', async ({ page, createMap }) => {
  await openMap(page, await createMap(TAGS_MAP));
  await choose(page, 'off');
  const card = page.locator('.slice-container .story-card').first();
  const more = card.locator('.card-tag-overflow');
  const row = card.locator('.card-tags-row');
  const look = () => card.evaluate(el => ({
    buttons: getComputedStyle(el.querySelector('.btn-options')).opacity,
    row: getComputedStyle(el.querySelector('.card-tags-row')).zIndex,
  }));

  // On the card but off the tags, the buttons show and the tags sit at their usual level
  await card.locator('.story-text').hover();
  await expect.poll(look).toEqual({ buttons: '1', row: '5' });

  // On the tags, the popover opens, its row comes above the cards around it and the buttons hide
  await more.hover();
  await expect.poll(look).toEqual({ buttons: '0', row: '21' });

  // Back on the card, both return
  await card.locator('.story-text').hover();
  await expect.poll(look).toEqual({ buttons: '1', row: '5' });

  // A click keeps the popover open after the pointer leaves, and its row stays above
  await more.click();
  await page.mouse.move(900, 600);
  await expect(more.locator('.card-tags-popover')).toBeVisible();
  await expect(row).toHaveCSS('z-index', '21');
  await more.click();
  await page.mouse.move(900, 600);
  await expect(row).toHaveCSS('z-index', '5');
});

test('changing a card while the pointer is on its tags does not leave the card buttons hidden', async ({ page, createMap }) => {
  await openMap(page, await createMap(TAGS_MAP));
  await choose(page, 'off');
  const card = page.locator('.slice-container .story-card').first();
  await card.locator('.card-tag-overflow').hover();
  await expect(card).toHaveClass(/tags-hover/);

  // A change of colour draws the tags again under the pointer. The old tags can't say it left.
  await page.evaluate(async () => {
    const [{ state }, ui] = await Promise.all([import('/src/core/state.js'), import('/src/ui/ui.js')]);
    const item = Object.values(state.slices[0].cards).flat().find(c => c.name === 'Tagged card');
    item.color = '#bbf7d0';
    ui.patchCardForItem(item);
  });
  await card.locator('.story-text').hover();
  await expect(card).not.toHaveClass(/tags-hover/);
  await expect(card.locator('.btn-options')).toHaveCSS('opacity', '1');
});
