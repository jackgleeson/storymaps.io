import { test, expect, openMap } from './fixtures.js';

// A map wide enough to scroll well past the labels at the left
const STEPS = Array.from({ length: 16 }, (_, i) => `Step ${i + 1}`);
const WIDE_MAP = `name: Wide map
users:
  - name: Customer
activities:
  - name: Order coffee
steps:
${STEPS.map(s => `  - ${s}`).join('\n')}
slices:
  - name: MVP
    cards:
${STEPS.map(s => `      ${s}:\n        - name: Card in ${s}`).join('\n')}
  - name: Later
    cards:
      Step 1:
        - name: Another card
`;

// How far each label sits from the left of the map area, in screen pixels
const labelLefts = (page) => page.evaluate(() => {
  const left = document.getElementById('storyMapWrapper').getBoundingClientRect().left;
  const at = (sel) => document.querySelector(`#storyMap ${sel}`).getBoundingClientRect().left - left;
  return { slice: at('.slice-label-container'), users: at('.users-row .row-label-container'), steps: at('.steps-row-spacer') };
});

const scrollRight = (page, px) => page.locator('#storyMapWrapper').evaluate((el, px) => { el.scrollLeft += px; }, px);

const setLabels = async (page, on) => {
  await page.locator('#toggleFreezeBtn').click();
  await page.locator('#freezeMenu input[name="freezeLabels"]').setChecked(on);
  await page.keyboard.press('Escape');
  await expect(page.locator('#freezeMenu')).toBeHidden();
};

const stuck = async (page) => {
  await expect.poll(async () => Math.abs((await labelLefts(page)).slice)).toBeLessThan(1.5);
  const lefts = await labelLefts(page);
  expect(Math.abs(lefts.users)).toBeLessThan(1.5);
  expect(Math.abs(lefts.steps)).toBeLessThan(1.5);
};

test('the labels at the left stay in view while scrolling sideways, at any zoom', async ({ page, createMap }) => {
  const id = await createMap(WIDE_MAP);
  await openMap(page, id, 16);
  // On until someone turns it off
  await page.locator('#toggleFreezeBtn').click();
  await expect(page.locator('#freezeMenu input[name="freezeLabels"]')).toBeChecked();
  await page.keyboard.press('Escape');

  // At the start the labels sit where they always did, with the first card beside them
  const before = await labelLefts(page);
  expect(before.slice).toBeGreaterThanOrEqual(0);
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/labels-stuck/);

  await scrollRight(page, 700);
  await stuck(page);
  await expect(page.locator('#storyMapWrapper')).toHaveClass(/labels-stuck/);

  // Zooming while scrolled keeps them at the left, with no further scrolling
  await page.locator('#zoomOut').click();
  await stuck(page);
  await scrollRight(page, 150);
  await stuck(page);
  await page.locator('#zoomIn').click();
  await page.locator('#zoomIn').click();
  await scrollRight(page, 300);
  await stuck(page);

  // The slice name can still be opened while frozen
  await page.locator('.slice-label').first().click();
  await expect(page.locator('.slice-details, .slice-floating').first()).toBeVisible();
  await page.keyboard.press('Escape');

  // Scrolling back puts them where they started
  await page.locator('#storyMapWrapper').evaluate(el => { el.scrollLeft -= 5000; });
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/labels-stuck/);
});

test('turning it off lets the labels scroll away, and the choice is kept for this browser', async ({ page, createMap }) => {
  const id = await createMap(WIDE_MAP);
  await openMap(page, id, 16);
  await page.addInitScript(() => localStorage.setItem('freezeRows', 'off'));
  await page.reload();
  await expect(page.locator('.step')).toHaveCount(16);
  // Still lit: the labels are frozen
  await expect(page.locator('#toggleFreezeBtn')).toHaveClass(/active/);

  await setLabels(page, false);
  await expect(page.locator('#toggleFreezeBtn')).not.toHaveClass(/active/);
  await scrollRight(page, 700);
  expect((await labelLefts(page)).slice).toBeLessThan(-20);
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/freeze-labels/);

  await page.reload();
  await expect(page.locator('.step')).toHaveCount(16);
  await page.locator('#toggleFreezeBtn').click();
  await expect(page.locator('#freezeMenu input[name="freezeLabels"]')).not.toBeChecked();
  await page.locator('#freezeMenu input[name="freezeLabels"]').check();
  await page.keyboard.press('Escape');
  await scrollRight(page, 700);
  await stuck(page);
});

test('a change from someone else redraws the map and the labels stay frozen', async ({ page, createMap, openSecondTab }) => {
  const id = await createMap(WIDE_MAP);
  await openMap(page, id, 16);
  await scrollRight(page, 700);
  await stuck(page);

  const other = await openSecondTab();
  await openMap(other, id, 16);
  const first = other.locator('.step .step-text').first();
  await first.click();
  await first.fill('Menu');
  await first.blur();
  await expect(page.locator('.step .step-text').first()).toHaveValue('Menu');
  await stuck(page);
});

test('where the browser cannot run an animation from the scroll position, the labels still stay in view', async ({ page, createMap }) => {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => (String(args[0]).includes('animation-timeline') ? false : supports(...args));
  });
  const id = await createMap(WIDE_MAP);
  await openMap(page, id, 16);
  await scrollRight(page, 700);
  await stuck(page);
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/freeze-labels-scroll/);
  await page.locator('#zoomOut').click();
  await scrollRight(page, 200);
  await stuck(page);
});

// A complete slice shows its name in a banner in the row, not in the label at the left
const COMPLETE_MAP = WIDE_MAP + `  - name: Pilot
    collapsed: true
    cards:
      Step 1:
        - name: Shipped card
          status: done
`;

test('the banner of a complete slice stays beside the labels while scrolling sideways', async ({ page, createMap }) => {
  const id = await createMap(COMPLETE_MAP);
  await openMap(page, id, 16);
  const banner = page.locator('#storyMap .slice-completed-banner');
  await expect(banner).toContainText('Pilot');
  const gap = () => page.evaluate(() => {
    const label = [...document.querySelectorAll('#storyMap .slice-label-container')].pop().getBoundingClientRect();
    return document.querySelector('#storyMap .slice-completed-banner').getBoundingClientRect().left - label.right;
  });
  const before = await gap();
  await scrollRight(page, 900);
  await stuck(page);
  await expect(banner).toBeInViewport();
  expect(Math.abs(await gap() - before)).toBeLessThan(1.5);
  await expect(page.locator('#storyMap .complete-slices-separator > span')).toBeInViewport();

  // Scrolled until the slices end at the right of the map area, the banner is still inside it
  await page.locator('#storyMapWrapper').evaluate(el => {
    const slice = document.querySelector('#storyMap .slice-container').getBoundingClientRect();
    el.scrollLeft += slice.right - el.getBoundingClientRect().right;
  });
  await stuck(page);
  await expect(banner).toBeInViewport({ ratio: 1 });
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/fl-complete.png` });
});
