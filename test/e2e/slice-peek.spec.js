import { createHash } from 'node:crypto';
import { test, expect, openMap } from './fixtures.js';

const MAP = `name: Coffee app
steps:
  - Browse
  - Order
  - Pay
slices:
  - name: Phase 1
    collapsed: true
    closedReason: complete
    cards:
      Browse:
        - name: Drink list with prices
        - name: Search by name
      Pay:
        - name: Card payment
  - name: Phase 2
    cards:
      Order:
        - name: Pick size
`;

const banner = (page) => firstSlice(page).locator('.slice-completed-banner');
const peekToggle = (page) => banner(page).getByRole('button', { name: /Phase 1/ });
// The first slice in the story map, Phase 1. It is complete, so it is drawn below the open slices.
const firstSlice = (page) => page.locator('.slice-container', { has: page.locator('.slice-completed-name, .slice-label', { hasText: 'Phase 1' }) });
const firstSliceCards = (page) => firstSlice(page).locator('.story-card');

test('a closed slice shows its card count, and its banner shows the cards to this browser only', async ({ page, createMap, pullMap, openSecondTab }) => {
  const id = await createMap(MAP);
  await openMap(page, id);
  await expect(banner(page)).toContainText('3 cards');
  await expect(peekToggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(peekToggle(page)).toContainText('Show cards');
  await expect(firstSliceCards(page)).toHaveCount(0);

  await peekToggle(page).click();
  await expect(firstSlice(page)).toHaveClass(/slice-peeking/);
  await expect(peekToggle(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(peekToggle(page)).toContainText('Hide cards');
  await expect(firstSliceCards(page)).toHaveCount(3);
  await expect(banner(page)).toContainText('Read-only');

  // The cards can't be edited, added to or dragged until the slice is reopened
  await expect(firstSlice(page).locator('textarea, .btn-add-story, .btn-options')).toHaveCount(0);
  await expect(firstSliceCards(page).first()).toHaveText('Drink list with prices');

  // The slice stays closed on the server and for everyone else
  expect((await pullMap(id)).slices[0].collapsed).toBe(true);
  const other = await openSecondTab();
  await openMap(other, id);
  await expect(firstSlice(other)).toHaveClass(/slice-collapsed/);

  await peekToggle(page).click();
  await expect(firstSliceCards(page)).toHaveCount(0);
  await expect(firstSlice(page)).toHaveClass(/slice-collapsed/);
});

test('a peek ends on reload', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP));
  await peekToggle(page).click();
  await expect(firstSliceCards(page)).toHaveCount(3);
  await page.reload();
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(firstSliceCards(page)).toHaveCount(0);
});

test('a locked map can still peek into a closed slice', async ({ page, createMap, request }) => {
  const id = await createMap(MAP);
  await request.post(`/api/lock/${id}`, { data: { passwordHash: createHash('sha256').update('elsewhere').digest('hex') } });
  await openMap(page, id);
  await expect(page.getByText('This map is read-only')).toBeVisible();
  await peekToggle(page).click();
  await expect(firstSliceCards(page)).toHaveCount(3);
});

test('the Overview leaves a complete slice out of its list, and says the figures include it', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP));
  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await expect(panel.locator('.map-stats-slice .map-stats-slice-name')).toHaveText(['Phase 2']);
  await expect(panel.locator('.map-stats-note')).toHaveText('Includes 1 complete slice');
  // The cards of the complete slice still count
  await expect(panel.locator('.map-stats-tile').nth(0)).toHaveText('4cards');
});

test('reopening a peeked slice makes its cards editable', async ({ page, createMap }) => {
  await openMap(page, await createMap(MAP));
  await peekToggle(page).click();
  await expect(firstSlice(page).locator('textarea')).toHaveCount(0);
  await firstSlice(page).locator('.btn-slice-menu').click();
  await page.getByRole('button', { name: /Reopen/ }).click();
  await expect(firstSlice(page)).not.toHaveClass(/slice-peeking|slice-collapsed/);
  await expect(firstSlice(page).locator('.story-card textarea')).toHaveCount(3);
});

// Cards above and below a closed slice, so the map scrolls both ways
const openLongMap = async (page, createMap) => {
  const cards = (label) => Array.from({ length: 10 }, (_, i) => `        - name: ${label} ${i + 1}`).join('\n');
  const id = await createMap(`name: Long map
users:
  - name: Customer
activities:
  - name: Order coffee
steps:
  - Browse
  - Order
slices:
  - name: Phase 0
    cards:
      Browse:
${cards('Early')}
  - name: Phase 1
    collapsed: true
    closedReason: complete
    cards:
      Browse:
${cards('Done')}
  - name: Phase 2
    cards:
      Order:
${cards('Later')}
`);
  await openMap(page, id, 2);
  // Scroll until the banner sits right under the frozen rows
  await page.locator('#storyMapWrapper').evaluate((w) => {
    w.scrollTop += document.querySelector('.slice-completed-banner').getBoundingClientRect().top
      - document.querySelector('.map-top').getBoundingClientRect().bottom - 5;
  });
  // The browser only picks what to keep in place on scroll at its next frames
  await page.waitForTimeout(300);
};
const sliceTop = (page, i) => page.locator('.slice-container').nth(i).evaluate(el => el.getBoundingClientRect().top);

test('the banner stays in place under the frozen rows when the cards show', async ({ page, createMap }) => {
  await openLongMap(page, createMap);
  const before = await sliceTop(page, 2);
  await page.locator('.slice-peek-toggle').click();
  await expect(page.locator('.slice-peeking .story-card')).toHaveCount(10);
  expect(Math.abs((await sliceTop(page, 2)) - before)).toBeLessThan(2);
});

test('reopening a slice under the frozen rows keeps it in place', async ({ page, createMap }) => {
  await openLongMap(page, createMap);
  // The complete slice is drawn third, below the open ones, and second once it is open again
  const before = await sliceTop(page, 2);
  await page.locator('.slice-collapsed .btn-slice-menu').click();
  await page.getByRole('button', { name: 'Reopen' }).click();
  await expect(page.locator('.slice-container').nth(1).locator('.story-card textarea')).toHaveCount(10);
  expect(Math.abs((await sliceTop(page, 1)) - before)).toBeLessThan(2);
});

test('showing and hiding the cards keeps the story map where it was', async ({ page, createMap }) => {
  // Wider than the window, so the browser could scroll it sideways
  const steps = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`);
  await openMap(page, await createMap(`name: Wide map
steps:
${steps.map(s => `  - ${s}`).join('\n')}
slices:
  - name: Phase 1
    collapsed: true
    closedReason: complete
    cards:
      Step 1:
        - name: Drink list with prices
        - name: Search by name
      Step 12:
        - name: Card payment
  - name: Phase 2
    cards:
      Step 2:
        - name: Pick size
`), 12);
  const position = () => page.locator('#storyMapWrapper').evaluate(w => [w.scrollLeft, w.scrollTop]);
  const before = await position();
  await peekToggle(page).click();
  await expect(firstSliceCards(page)).toHaveCount(3);
  await peekToggle(page).click();
  await expect(firstSliceCards(page)).toHaveCount(0);
  expect(await position()).toEqual(before);
});

test('links on cards open from a peeked slice and from a locked map', async ({ page, createMap, request }) => {
  const id = await createMap(MAP.replace('        - name: Card payment', '        - name: Card payment\n          url: https://example.com/ticket'));
  await request.post(`/api/lock/${id}`, { data: { passwordHash: createHash('sha256').update('elsewhere').digest('hex') } });
  await openMap(page, id);
  await peekToggle(page).click();
  const link = firstSlice(page).locator('.url-indicator');
  await expect(link).toHaveAttribute('href', 'https://example.com/ticket');
  // A click reaches the link rather than the column under it. Polled, as the map can still be
  // settling into its locked state on a busy machine.
  // The Overview panel sits over this corner of the story map when it's open, and on a busy machine
  // it sometimes opens after the map has loaded, so it's closed before each look.
  await expect.poll(() => link.evaluate(a => {
    document.querySelector('#legendToggle.active')?.click();
    const r = a.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top === a ? 'the link' : `${top?.tagName}.${top?.className}`;
  })).toBe('the link');
});

// Phase 1 is closed, and three of its five cards sit in the Checkout partial
const PARTIAL_MAP = {
  name: 'Partial map',
  steps: [{ name: 'Browse' }, { partialMapId: 'pm000001', partialMapOrigin: true }, { name: 'Pay' }],
  slices: [
    { name: 'Phase 1', collapsed: true, closedReason: 'complete', cards: [[{ name: 'Menu' }], [], [{ name: 'Card' }]] },
    { name: 'Phase 2', cards: [[], [], []] },
  ],
  partialMaps: [{
    id: 'pm000001', name: 'Checkout', users: [[], []], activities: [[], []],
    steps: [{ name: 'Basket' }, { name: 'Address' }],
    cards: [[[{ name: 'Edit basket' }, { name: 'Promo code' }], [{ name: 'Postcode lookup' }]], [[], []]],
  }],
};
const createPartialMap = async (request) => (await (await request.post('/api/maps', { data: PARTIAL_MAP })).json()).id;

test('showing the cards of a closed slice brings back the steps of a partial holding some of them', async ({ page, request }) => {
  await openMap(page, await createPartialMap(request), 3);
  await peekToggle(page).click();
  await expect(page.locator('.step')).toHaveCount(4);
  await expect(firstSliceCards(page)).toHaveText(['Menu', 'Edit basket', 'Promo code', 'Postcode lookup', 'Card']);
  await peekToggle(page).click();
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(firstSliceCards(page)).toHaveCount(0);
});

test('a slice with cards in a collapsed partial says how many, and showing them brings back its steps', async ({ page, request }) => {
  const map = structuredClone(PARTIAL_MAP);
  map.slices[0] = { name: 'Phase 1', cards: [[{ name: 'Menu' }], [], [{ name: 'Card' }]] };
  map.partialMaps[0].cards[1] = [[{ name: 'Gift wrap' }], []];
  const id = (await (await request.post('/api/maps', { data: map })).json()).id;
  await openMap(page, id, 3);

  const toggle = (i) => page.locator('.slice-container').nth(i).locator('.partial-cards-toggle');
  await expect(toggle(0)).toHaveText('Show 3 cards');
  await expect(toggle(1)).toHaveText('Show 1 card');
  await toggle(0).click();
  await expect(page.locator('.step')).toHaveCount(4);
  await expect(page.locator('.partial-cards-toggle')).toHaveCount(0);
  await expect(page.locator('.slice-container').nth(1).locator('.story-card')).toHaveText(['Gift wrap']);

  // The strip across the partial's steps names it and folds it away again
  await expect(page.locator('.partial-expanded-bar')).toContainText('Checkout');
  await page.locator('.partial-expanded-bar').getByRole('button', { name: 'Hide cards' }).click();
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(toggle(0)).toHaveText('Show 3 cards');
});

test('the Overview counts the cards and steps inside partials', async ({ page, request }) => {
  const map = structuredClone(PARTIAL_MAP);
  map.slices[0] = { name: 'Phase 1', cards: [[{ name: 'Menu', status: 'done' }], [], [{ name: 'Card' }]] };
  map.partialMaps[0].cards[0][0][0].status = 'done';
  const id = (await (await request.post('/api/maps', { data: map })).json()).id;
  await openMap(page, id, 3);
  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await expect(panel.locator('.map-stats-tile').nth(0)).toHaveText('5cards');
  await expect(panel.locator('.map-stats-tile').nth(1)).toHaveText('4steps');
  await expect(panel.locator('.map-stats-slice').first().locator('.map-stats-slice-count')).toHaveText('2/5');
});

test('the card count of a closed slice counts partial cards once, even while the partial is edited', async ({ page, request }) => {
  await openMap(page, await createPartialMap(request), 3);
  await expect(banner(page)).toContainText('5 cards');

  const panel = page.locator('#legendPanel');
  if (!(await panel.isVisible())) await page.locator('#legendToggle').click();
  await page.getByRole('button', { name: 'Partials' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('.step')).toHaveCount(4);
  await expect(banner(page)).toContainText('5 cards');
});

test('resting the pointer on a slice name dims the rest of the story map until the pointer leaves', async ({ page, createMap }) => {
  const id = await createMap(`name: Dim
steps:
  - Browse
  - Order
slices:
  - name: First
    cards:
      Browse:
        - name: Drink list
  - name: Second
    cards:
      Order:
        - name: Pick size
`);
  await openMap(page, id, 2);
  const opacity = (locator) => locator.evaluate(el => getComputedStyle(el).opacity);
  const first = page.locator('.slice-container').first();
  const second = page.locator('.slice-container').nth(1);
  // The rows of the top part dim one by one, so the page colour behind frozen rows stays solid
  const top = page.locator('.map-top-inner > *').first();
  await second.locator('.slice-label').hover();
  await expect.poll(() => opacity(first)).toBe('0.25');
  await expect.poll(() => opacity(top)).toBe('0.25');
  expect(await opacity(second)).toBe('1');
  expect(await opacity(page.locator('.map-top'))).toBe('1');
  expect(await opacity(page.locator('.map-top-inner'))).toBe('1');
  // Moving to the other name swaps which slice stands out
  await first.locator('.slice-label').hover();
  await expect.poll(() => opacity(second)).toBe('0.25');
  await expect.poll(() => opacity(first)).toBe('1');
  // Off the names, the whole story map comes back
  await page.mouse.move(600, 500);
  await expect.poll(() => opacity(second)).toBe('1');
  await expect.poll(() => opacity(top)).toBe('1');
  // With the details box open the slice stays clear, even with the pointer on the box or another name
  await second.locator('.slice-label').click();
  await expect(page.locator('.slice-details')).toBeVisible();
  await page.locator('.slice-details-name').hover();
  await page.waitForTimeout(700);
  expect(await opacity(first)).toBe('0.25');
  expect(await opacity(top)).toBe('0.25');
  expect(await opacity(second)).toBe('1');
  await first.locator('.slice-label').hover();
  await page.waitForTimeout(700);
  expect(await opacity(second)).toBe('1');
  expect(await opacity(first)).toBe('0.25');
  // Closing the box with the pointer off the names brings everything back
  await page.locator('.slice-details-name').hover();
  await page.keyboard.press('Escape');
  await expect(page.locator('.slice-details')).toHaveCount(0);
  await expect.poll(() => opacity(first)).toBe('1');
  await expect.poll(() => opacity(top)).toBe('1');
});

test('a slice name that goes away under the pointer does not leave the story map dimmed', async ({ page, createMap }) => {
  const id = await createMap(`name: Dim
steps:
  - Browse
slices:
  - name: First
    cards:
      Browse:
        - name: Drink list
  - name: Second
    cards:
      Browse:
        - name: Pick size
`);
  await openMap(page, id, 1);
  const dimmed = page.locator('.slice-name-dimmed');
  const first = page.locator('.slice-container').first();
  await page.locator('.slice-container').nth(1).locator('.slice-label').hover();
  await expect.poll(() => first.evaluate(el => getComputedStyle(el).opacity)).toBe('0.25');

  // The slice under the pointer is deleted by someone else, so the name is gone with no move of the pointer
  await page.evaluate(async () => {
    const [{ state }, render] = await Promise.all([import('/src/core/state.js'), import('/src/ui/render.js')]);
    state.slices.pop();
    render.render();
  });
  // The next move of the pointer, to anywhere that is not a name, leaves nothing dimmed
  await first.locator('.story-card').hover();
  await expect(dimmed).toHaveCount(0);
  await expect.poll(() => first.evaluate(el => getComputedStyle(el).opacity)).toBe('1');

  // Leaving the story map from a name clears it too
  await page.evaluate(async () => {
    const [{ state }, render] = await Promise.all([import('/src/core/state.js'), import('/src/ui/render.js')]);
    state.slices.push({ id: 'second', name: 'Second', collapsed: false, cards: {} });
    render.render();
  });
  await first.locator('.slice-label').hover();
  await expect(dimmed).not.toHaveCount(0);
  await page.mouse.move(600, 5);
  await expect(dimmed).toHaveCount(0);
});

test('resting on the Users, Activities or Steps label dims every slice and leaves the top rows clear', async ({ page, createMap }) => {
  const id = await createMap(`name: Dim
users:
  - name: Customer
    step: Browse
activities:
  - name: Order
    step: Browse
steps:
  - Browse
slices:
  - name: First
    cards:
      Browse:
        - name: Drink list
  - name: Second
    cards:
      Browse:
        - name: Pick size
`);
  await openMap(page, id, 1);
  const opacity = (loc) => loc.evaluate(el => getComputedStyle(el).opacity);
  const slices = page.locator('.slice-container');
  for (const name of ['Users', 'Activities', 'Steps']) {
    await page.locator('.row-type-label', { hasText: name }).hover();
    await expect.poll(() => opacity(slices.first())).toBe('0.25');
    await expect.poll(() => opacity(slices.nth(1))).toBe('0.25');
    await expect(page.locator('.map-top-inner .slice-name-dimmed')).toHaveCount(0);
    await slices.first().locator('.story-card').hover();
    await expect(page.locator('.slice-name-dimmed')).toHaveCount(0);
  }
});

test('resting on a slice name dims the rest of a locked story map, and a click opens nothing', async ({ page, createMap, request }) => {
  const id = await createMap(`name: Dim
steps:
  - Browse
slices:
  - name: First
    cards:
      Browse:
        - name: Drink list
  - name: Second
    cards:
      Browse:
        - name: Pick size
`);
  const passwordHash = createHash('sha256').update('secret').digest('hex');
  expect((await request.post(`/api/lock/${id}`, { data: { passwordHash } })).status()).toBe(200);
  await openMap(page, id, 1);
  await expect(page.locator('body')).toHaveClass(/read-only-mode/);
  const first = page.locator('.slice-container').first();
  const name = page.locator('.slice-container').nth(1).locator('.slice-label');
  await name.hover();
  await expect.poll(() => first.evaluate(el => getComputedStyle(el).opacity)).toBe('0.25');
  await name.click();
  await expect(page.locator('.slice-details')).toHaveCount(0);
  await first.locator('.story-card').hover();
  await expect.poll(() => first.evaluate(el => getComputedStyle(el).opacity)).toBe('1');
});

test('a right-click on a card in a peeked slice offers its link and nothing that changes the story map', async ({ page, createMap, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = await createMap(MAP);
  await openMap(page, id);
  await peekToggle(page).click();
  const card = firstSliceCards(page).first();
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  const items = page.locator('.canvas-context-menu > button');
  await expect(items.first()).toContainText('Copy link to card');
  await expect(page.locator('.canvas-context-menu')).not.toContainText('Add step');
  await page.getByRole('button', { name: 'Copy link to card' }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain(`/${id}#card-`);

  // The link opens that card
  await page.goto(link);
  await expect(page.locator('#cardExpandModal')).toBeVisible();
  await expect.poll(() => page.locator('#cardExpandModal').evaluate(el => [el.innerText, ...[...el.querySelectorAll('textarea, input')].map(f => f.value)].join(' '))).toContain('Drink list with prices');
});

test('in focus mode a card with a description keeps its expand button, in an open slice and a peeked one', async ({ page, createMap, request }) => {
  const id = await createMap(MAP.replace('- name: Search by name', '- name: Search by name\n          details: Search as you type').replace('- name: Pick size', '- name: Pick size\n          details: Small, medium or large'));
  const passwordHash = createHash('sha256').update('secret').digest('hex');
  expect((await request.post(`/api/lock/${id}`, { data: { passwordHash } })).status()).toBe(200);
  await openMap(page, id);
  await page.locator('#toggleFocusModeBtn').click();
  await expect(page.locator('body')).toHaveClass(/focus-mode/);
  // A card in an open slice, which is a text box and not plain text
  const open = page.locator('.slice-container').first().locator('.story-card .btn-expand').first();
  await page.mouse.move(5, 5);
  await expect.poll(() => open.evaluate(el => getComputedStyle(el).opacity)).toBe('0.5');
  await peekToggle(page).click();
  const expand = firstSliceCards(page).filter({ hasText: 'Search by name' }).locator('.btn-expand');
  await expect.poll(() => expand.evaluate(el => getComputedStyle(el).opacity)).toBe('0.5');
  await expand.click();
  await expect(page.locator('#cardExpandModal')).toBeVisible();
  await expect(page.locator('#cardExpandBar')).toBeHidden();
});

test('renaming a closed slice updates the name on its banner', async ({ page, createMap, pullMap }) => {
  const id = await createMap(MAP);
  await openMap(page, id);
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-name')).toHaveText('Phase 1');

  await page.locator('.slice-collapsed').locator('.btn-slice-menu').click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.locator('.slice-details-name').fill('Launch');
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-name')).toHaveText('Launch');
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-text')).toHaveText(' - Complete');

  // With no name the banner shows the status alone, and a new name comes back before it
  await page.locator('.slice-details-name').fill('');
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-name')).toHaveCount(0);
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-text')).toHaveText('Complete');
  await page.locator('.slice-details-name').fill('Pilot');
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-name')).toHaveText('Pilot');
  await expect(page.locator('.slice-collapsed .slice-completed-banner').locator('.slice-completed-text')).toHaveText(' - Complete');
  await expect.poll(async () => (await pullMap(id)).slices[0].name).toBe('Pilot');
});
