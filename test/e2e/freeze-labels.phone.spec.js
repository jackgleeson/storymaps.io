import { test, expect, openMap } from './fixtures.js';

const STEPS = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`);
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
`;

// How far the slice label sits from where it should stick: the left of the map area, after the
// space the map area keeps there on a phone
const sliceLeft = (page) => page.evaluate(() => {
  const wrapper = document.getElementById('storyMapWrapper');
  return document.querySelector('#storyMap .slice-label-container').getBoundingClientRect().left -
    wrapper.getBoundingClientRect().left - parseFloat(getComputedStyle(wrapper).paddingLeft);
});

test('on a phone, the labels sit at the left after a single jump, a zoom and a redraw', async ({ page, createMap, openSecondTab }) => {
  const id = await createMap(WIDE_MAP);
  await page.addInitScript(() => localStorage.setItem('freezeLabels', 'on'));
  await openMap(page, id, 12);

  await page.locator('#storyMapWrapper').evaluate(el => { el.scrollLeft += 600; });
  await expect.poll(async () => Math.abs(await sliceLeft(page))).toBeLessThan(1.5);

  await page.locator('#zoomOut').tap();
  await expect.poll(async () => Math.abs(await sliceLeft(page))).toBeLessThan(1.5);

  const other = await openSecondTab();
  await openMap(other, id, 12);
  const first = other.locator('.step .step-text').first();
  await first.click();
  await first.fill('Menu');
  await first.blur();
  await expect(page.locator('.step .step-text').first()).toHaveValue('Menu');
  await expect.poll(async () => Math.abs(await sliceLeft(page))).toBeLessThan(1.5);
});

test('on a phone, the labels are not frozen until the choice is turned on', async ({ page, createMap }) => {
  const id = await createMap(WIDE_MAP);
  await openMap(page, id, 12);
  await expect(page.locator('#storyMapWrapper')).not.toHaveClass(/freeze-labels/);

  await page.locator('#storyMapWrapper').evaluate(el => { el.scrollLeft += 600; });
  expect(await page.evaluate(() => document.querySelector('#storyMap .slice-label-container').getBoundingClientRect().right)).toBeLessThan(0);

  await page.locator('#toggleFreezeBtn').tap();
  const choice = page.locator('#freezeMenu input[name="freezeLabels"]');
  await expect(choice).not.toBeChecked();
  await choice.check();
  await expect(page.locator('#storyMapWrapper')).toHaveClass(/freeze-labels/);
  await expect.poll(async () => Math.abs(await sliceLeft(page))).toBeLessThan(1.5);
});
