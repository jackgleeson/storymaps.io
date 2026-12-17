import { readFileSync } from 'node:fs';
import { test, expect, openMap, stepNames, cardNames, acceptDialog } from './fixtures.js';

const openSubmenu = async (page, triggerId, itemId) => {
  await page.locator('#menuBtn').click();
  await page.locator(`#${triggerId}`).click();
  await page.locator(`#${itemId}`).click();
};

test('Export as YAML shows the map', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await openSubmenu(page, 'exportSubmenuTrigger', 'exportYamlBtn');
  const yaml = page.locator('#exportYamlText');
  await expect(yaml).toBeVisible();
  await expect(yaml).toHaveValue(/^name: Coffee app$/m);
  await expect(yaml).toHaveValue(/- Browse\n\s+- Order\n\s+- Pay/);
  await expect(yaml).toHaveValue(/name: Card payment/);
});

test('Export inside a project says which project, straight after the map ID', async ({ page, createMap, request }) => {
  const id = await createMap();
  const project = (await (await request.post('/api/projects', { data: { mapIds: [id], name: 'Cafe' }, headers: { origin: 'http://localhost' } })).json()).project.id;
  await page.goto(`/p/${project}/${id}`);
  await expect(page.locator('.story-card').first()).toBeVisible();
  await openSubmenu(page, 'exportSubmenuTrigger', 'exportYamlBtn');
  await expect(page.locator('#exportYamlText')).toHaveValue(new RegExp(`^name: Coffee app\nid: ${id}\nproject: ${project}\n`));
  // Opened by itself, the same map doesn't know about the project
  await openMap(page, id);
  await openSubmenu(page, 'exportSubmenuTrigger', 'exportYamlBtn');
  await expect(page.locator('#exportYamlText')).toHaveValue(new RegExp(`^name: Coffee app\nid: ${id}\nsite: `));
});

test('Import from YAML replaces the map and saves it', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openSubmenu(page, 'importSubmenuTrigger', 'importYamlMenuItem');
  await page.locator('#importYamlText').fill('name: Imported\nsteps:\n  - Plan\n  - Build\nslices:\n  - name: MVP\n    cards:\n      Plan:\n        - name: Sketch\n');
  await page.locator('#importYamlBtn').click();
  await acceptDialog(page);

  await expect.poll(() => stepNames(page)).toEqual(['Plan', 'Build']);
  expect(await cardNames(page)).toEqual(['Sketch']);
  await expect.poll(async () => (await pullMap(id)).name).toBe('Imported');
});

test('Import from YAML lists validation errors without changing the map', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await openSubmenu(page, 'importSubmenuTrigger', 'importYamlMenuItem');
  await page.locator('#importYamlText').fill('name: Broken\nsteps: []\n');
  await page.locator('#importYamlBtn').click();
  await expect(page.locator('#importYamlValidationError')).toHaveText('Missing or empty "steps" list');
  expect(await stepNames(page)).toEqual(['Browse', 'Order', 'Pay']);
});

// A server with IMPORT_EXPORT_ENABLED=false marks the page (checked in the integration tests).
// Mark it here the same way.
const serveWithIntegrationsOff = (page) => page.addInitScript(() => {
  document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.integrations = 'off'; });
});

test('with tracker APIs turned off, the menus offer only the CSV options', async ({ page, createMap }) => {
  await serveWithIntegrationsOff(page);
  await openMap(page, await createMap());
  await page.locator('#menuBtn').click();

  await page.locator('#importSubmenuTrigger').click();
  await page.locator('#importSubmenu [data-integration="jira"]').click();
  await expect(page.locator('#importJiraCsvBtn')).toBeVisible();
  await expect(page.locator('#importJiraBtn')).toBeHidden();

  await page.locator('#exportSubmenuTrigger').click();
  await page.locator('#exportSubmenu [data-integration="asana"]').click();
  await expect(page.locator('#exportAsanaCsvBtn')).toBeVisible();
  await expect(page.locator('#exportAsanaProxyBtn')).toBeHidden();
  // Linear exports only through its API
  await expect(page.locator('#exportSubmenu [data-integration="linear"]')).toBeHidden();
  await expect(page.locator('#exportSubmenu [data-integration="jira"]')).toBeVisible();
  await page.locator('#exportSubmenu [data-integration="azure-devops"]').click();
  await expect(page.locator('#exportAzureCsvBtn')).toBeVisible();
  await expect(page.locator('#exportAzureProxyBtn')).toBeHidden();
  await page.locator('#importSubmenuTrigger').click();
  await page.locator('#importSubmenu [data-integration="azure-devops"]').click();
  await expect(page.locator('#importAzureCsvBtn')).toBeVisible();
  await expect(page.locator('#importAzureBtn')).toBeHidden();
});

test('with tracker APIs turned off, the welcome page imports from CSV', async ({ page }) => {
  await serveWithIntegrationsOff(page);
  await page.goto('/');
  await page.locator('.welcome-integration[data-import="jira"]').click();
  await expect(page.locator('#jiraImportTitle')).toHaveText('Import from Jira CSV');
});

test('with tracker APIs on, the welcome page imports through the API', async ({ page }) => {
  await page.goto('/');
  await page.locator('.welcome-integration[data-import="jira"]').click();
  await expect(page.locator('#jiraImportTitle')).toHaveText('Import from Jira');
});

const trackerMap = `name: Tracker export
steps:
  - Browse Menu
  - Pay
slices:
  - name: MVP
    cards:
      Browse Menu:
        - name: Drink list
          status: done
          tags: [frontend]
      Pay:
        - name: Card payment
          status: planned
        - name: Waiting on the bank
          status: blocked
`;

const openExport = async (page, integration, itemId) => {
  await page.locator('#menuBtn').click();
  await page.locator('#exportSubmenuTrigger').click();
  await page.locator(`#exportSubmenu [data-integration="${integration}"]`).click();
  await page.locator(`#${itemId}`).click();
};

test('Jira CSV export shows what a card becomes and downloads one Story per card with labels', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  await openExport(page, 'jira', 'exportJiraBtn');
  const modal = page.locator('#jiraExportModal');

  // One example: the first card, and the issue it becomes
  const issue = modal.locator('.export-example-issue');
  await expect(modal.locator('.export-example-card')).toContainText('Drink list');
  await expect(issue.locator('.export-example-type')).toHaveText('Story, status Done');
  await expect(issue.locator('.export-label')).toHaveText(['mvp', 'browse-menu', 'frontend']);
  await expect(issue.locator('.export-example-description')).toContainText('Slice: MVP');
  await expect(issue.locator('.export-example-description')).toContainText('Step: Browse Menu');
  await expect(issue.locator('.export-example-description a')).toHaveAttribute('href', /#card-/);
  await expect(modal.locator('[data-export="count"]')).toHaveText('3 stories');

  // Unticking a label takes it off the example
  await modal.locator('input[data-label="step"]').uncheck();
  await expect(issue.locator('.export-label')).toHaveText(['mvp', 'frontend']);
  await modal.locator('input[data-label="step"]').check();

  // The card list stays closed until it's opened
  const row = (name) => modal.locator('.export-card-row', { hasText: name });
  await expect(row('Card payment')).toBeHidden();
  await modal.locator('.export-disclosure-summary', { hasText: 'Choose cards' }).click();
  await expect(modal.locator('.export-disclosure-summary', { hasText: 'Choose cards' })).toContainText('(all 3 included)');
  await expect(row('Waiting on the bank').locator('.export-card-status')).toHaveText('To Do');
  await expect(row('Waiting on the bank').locator('.export-label')).toHaveText(['mvp', 'pay']);

  // The Jira status names can be changed
  await modal.locator('.export-disclosure-summary', { hasText: 'Jira status names' }).click();
  await page.locator('#jiraStatusBlocked').fill('On Hold');
  await expect(row('Waiting on the bank').locator('.export-card-status')).toHaveText('On Hold');

  // Unticking a card leaves it out
  await row('Card payment').locator('input').uncheck();
  await expect(modal.locator('[data-export="count"]')).toHaveText('2 stories');
  await expect(modal.locator('.export-disclosure-summary', { hasText: 'Choose cards' })).toContainText('(2 of 3 included)');

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#jiraExportDownload').click()]);
  expect(download.suggestedFilename()).toBe('tracker-export-jira.csv');
  const csv = readFileSync(await download.path(), 'utf-8');
  const lines = csv.split('\n');
  expect(lines[0]).toBe('Work type,Summary,Description,Status,Project type,Labels,Labels,Labels');
  expect(csv).toContain('Story,Drink list,');
  expect(csv).toContain(',Done,software,mvp,browse-menu,frontend');
  expect(csv).toContain(',On Hold,software,mvp,pay,');
  expect(csv).not.toContain('Card payment');
  expect(csv).not.toContain('Epic');
  await expect(modal).toBeHidden();
});

test('the link on a card goes across with it, with a tick box that shows only when a card has a link', async ({ page, createMap }) => {
  const linked = trackerMap.replace('        - name: Card payment\n          status: planned', '        - name: Card payment\n          status: planned\n          url: https://phabricator.example.org/T123');
  await openMap(page, await createMap(linked), 2);
  await openExport(page, 'asana', 'exportAsanaCsvBtn');
  const modal = page.locator('#asanaCsvExportModal');
  const content = modal.locator('[data-export="content"]');
  const tick = (part) => content.locator(`input[data-content="${part}"]`);
  await expect(content.locator('h3')).toHaveText('Content');
  await expect(content.locator('label:visible')).toHaveText(['Details', 'Slice', 'Step', 'Link', 'Story map']);
  await expect(tick('link')).toBeChecked();
  await expect(tick('link').locator('xpath=..')).toHaveAttribute('title', /^The link on the card/);
  // It sits beside the column tick boxes, on the same line
  const [columns, details] = [await modal.locator('input[data-label="slice"]').boundingBox(), await tick('details').boundingBox()];
  expect(Math.abs(columns.y - details.y)).toBeLessThan(4);
  expect(details.x).toBeGreaterThan(columns.x + 200);

  // The example is the first card, which has no link. Leaving that card out makes the linked one the example.
  const description = modal.locator('.export-example-description');
  await expect(description).not.toContainText('Link:');
  await modal.locator('.export-disclosure-summary', { hasText: 'Choose cards' }).click();
  const row = (name) => modal.locator('.export-card-row', { hasText: name });
  await row('Drink list').locator('input').uncheck();
  await expect(description.locator('a').first()).toHaveAttribute('href', 'https://phabricator.example.org/T123');
  await expect(description).toContainText('Link: phabricator.example.org/T123');
  await tick('link').uncheck();
  await expect(description).not.toContainText('Link:');
  await tick('link').check();

  // With no linked card among the ones being exported, the Link tick box is not shown
  await row('Card payment').locator('input').uncheck();
  await expect(tick('link')).toBeHidden();
  await expect(content.locator('label:visible')).toHaveText(['Details', 'Slice', 'Step', 'Story map']);
  await row('Card payment').locator('input').check();
  await expect(tick('link')).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#asanaCsvExportDownload').click()]);
  const csv = readFileSync(await download.path(), 'utf-8');
  expect(csv.split('\n')[0]).toBe('Name,Description,Slice,Step,Tags,Link');
  expect(csv).toContain('Link: https://phabricator.example.org/T123');
  expect(csv).toContain(',https://phabricator.example.org/T123');
});

test('each part of the description can be left out of an export', async ({ page, createMap }) => {
  const detailed = trackerMap.replace('        - name: Drink list\n', '        - name: Drink list\n          details: Every drink with its price.\n');
  await openMap(page, await createMap(detailed), 2);
  await openExport(page, 'asana', 'exportAsanaCsvBtn');
  const modal = page.locator('#asanaCsvExportModal');
  const tick = (part) => modal.locator(`input[data-content="${part}"]`);
  const description = modal.locator('.export-example-description');
  // No card has a link, so there is no Link tick box
  await expect(modal.locator('[data-export="content"] label:visible')).toHaveText(['Details', 'Slice', 'Step', 'Story map']);
  await expect(description).toContainText('Every drink with its price.');
  await expect(description).toContainText('Slice: MVP');
  await expect(description).toContainText('Step: Browse Menu');
  await expect(description).toContainText('Story map:');

  await tick('details').uncheck();
  await expect(description).not.toContainText('Every drink with its price.');
  await tick('slice').uncheck();
  await expect(description).not.toContainText('Slice: MVP');
  await expect(description).toContainText('Step: Browse Menu');
  await tick('storyMap').uncheck();
  await expect(description).not.toContainText('Story map:');
  await expect(description).toHaveText('Step: Browse Menu');
  // The column tick boxes are separate: the Slice column is still in the file
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#asanaCsvExportDownload').click()]);
  const csv = readFileSync(await download.path(), 'utf-8');
  expect(csv.split('\n')[0]).toBe('Name,Description,Slice,Step,Tags');
  expect(csv).toContain('Drink list,Step: Browse Menu,MVP,Browse Menu,frontend');
  expect(csv).not.toContain('Every drink with its price.');
  expect(csv).not.toContain('Story map:');
});

test('Azure DevOps CSV export makes the work item type of the chosen process, with tags and no state', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  await openExport(page, 'azure-devops', 'exportAzureCsvBtn');
  const modal = page.locator('#azureExportModal');
  const issue = modal.locator('.export-example-issue');
  await expect(modal.locator('.export-example-heading').last()).toHaveText('In Azure DevOps');
  await expect(issue.locator('.export-example-type')).toHaveText('User Story, status New');
  await expect(issue.locator('.export-label')).toHaveText(['mvp', 'browse-menu', 'frontend']);
  await expect(modal.locator('[data-export="count"]')).toHaveText('3 work items');

  // The process decides the type, and the state new work starts in
  await page.locator('#azureExportProcess').selectOption('scrum');
  await expect(issue.locator('.export-example-type')).toHaveText('Product Backlog Item, status New');
  await page.locator('#azureExportProcess').selectOption('basic');
  await expect(issue.locator('.export-example-type')).toHaveText('Issue, status To Do');

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#azureExportDownload').click()]);
  expect(download.suggestedFilename()).toBe('tracker-export-azure-devops.csv');
  const csv = readFileSync(await download.path(), 'utf-8');
  expect(csv.split('\n')[0]).toBe('Work Item Type,Title,Description,Tags');
  expect(csv).toContain('Issue,Drink list,');
  expect(csv).toContain('<p>Slice: MVP<br>Step: Browse Menu<br>Story map: <a href=');
  expect(csv).toContain(',mvp; browse-menu; frontend');
  expect(csv).not.toContain('Done');
  await expect(modal).toBeHidden();
});

test('the Azure DevOps API export sends the organization, the project and one work item per card', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  let sent;
  await page.route('**/api/export/azure-devops', async (route) => {
    sent = route.request().postDataJSON();
    const events = [
      ...sent.issues.flatMap((item, i) => [
        ['progress', { type: 'issue', title: item.title, status: 'creating' }],
        ['progress', { type: 'issue', title: item.title, status: 'created', key: String(40 + i), url: `https://dev.azure.com/acme/Shop/_workitems/edit/${40 + i}`, ...(i === 2 && { note: 'status not set' }) }],
      ]),
      ['done', { created: 3, failed: 0 }],
    ];
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('') });
  });
  await openExport(page, 'azure-devops', 'exportAzureProxyBtn');
  const modal = page.locator('#azureProxyExportModal');
  await expect(modal.locator('.export-example-type')).toHaveText('Work item, status Done');
  await modal.locator('[data-export="next"]').click();
  await expect(modal.locator('[data-export="summary"]')).toHaveText('Exporting 3 work items');

  // Nothing is sent until every field is filled in
  await modal.locator('[data-export="verify"]').click();
  await expect(modal.locator('[data-export="verify-status"]')).toHaveText('Please fill in all fields first');
  await page.locator('#azureProxyOrganization').fill('https://dev.azure.com/acme/Shop');
  await page.locator('#azureProxyProject').fill('Shop');
  await page.locator('#azureProxyToken').fill('pat-secret');
  await page.locator('#azureProxyExportRun').click();

  await expect(modal.locator('.export-done-summary')).toContainText('3 work items created');
  await expect(modal.locator('.export-progress-item.done a').first()).toHaveAttribute('href', 'https://dev.azure.com/acme/Shop/_workitems/edit/40');
  await expect(modal.locator('.export-progress-item.done').last()).toContainText('status not set');
  expect(sent.organization).toBe('acme');
  expect(sent.project).toBe('Shop');
  expect(sent.issues.map(i => [i.title, i.status, i.labels])).toEqual([
    ['Drink list', 'done', ['mvp', 'browse-menu', 'frontend']],
    ['Card payment', 'planned', ['mvp', 'pay']],
    ['Waiting on the bank', 'blocked', ['mvp', 'pay']],
  ]);
  expect(await page.evaluate(() => localStorage.getItem('trackerDetails'))).not.toContain('pat-secret');
});

test('an export starts with only the task cards, and one tick brings the rest in', async ({ page }) => {
  // The coffee shop as it works today: 10 yellow cards, and 17 problems, opportunities and questions
  await page.goto('/sample/type-now');
  await expect(page.locator('#boardName')).toHaveValue('Coffee Shop Today');
  await page.evaluate(() => document.getElementById('exportJiraProxyBtn').click());
  const modal = page.locator('.modal-overlay.visible');
  const tasksOnly = modal.locator('[data-export="tasks-only"]');
  await expect(tasksOnly).toBeChecked();
  await expect(modal.locator('.export-tasks-only')).toContainText('Leaves out 17 cards');
  await expect(modal.locator('[data-export="count"]')).toHaveText('10 stories');

  await tasksOnly.uncheck();
  await expect(modal.locator('[data-export="count"]')).toHaveText('27 stories');
});

const taggedMap = `name: Tagged export
steps:
  - Browse Menu
  - Pay
slices:
  - name: MVP
    cards:
      Browse Menu:
        - name: Drink list
          tags: [frontend, chrome]
        - name: Search drinks
          tags: [frontend]
      Pay:
        - name: Card payment
          tags: [backend]
        - name: Receipt
        - name: Which cards do we take?
          color: '#bef264'
`;

test('an export can be narrowed to the cards with chosen tags', async ({ page, createMap }) => {
  await openMap(page, await createMap(taggedMap), 2);
  await openExport(page, 'jira', 'exportJiraBtn');
  const modal = page.locator('#jiraExportModal');
  const toggle = modal.locator('.export-tags-toggle');
  const count = modal.locator('[data-export="count"]');
  const tag = (name) => modal.locator(`.export-tags input[data-tag="${name}"]`);

  // Every tag starts ticked, so every card goes across
  await expect(toggle).toHaveText('All 3 tags');
  await expect(count).toHaveText('4 stories');

  // The list: the tags with how many cards carry each, the most used first, then the cards with none
  await toggle.click();
  await expect(modal.locator('.export-tags .import-labels-option')).toHaveText(['frontend2', 'backend1', 'chrome1', 'cards with no tags1']);

  // Only chrome: a card goes across when it has any ticked tag
  await modal.getByRole('button', { name: 'Untick all', exact: true }).click();
  await expect(count).toHaveText('No cards to export');
  await expect(toggle).toHaveText('0 of 3 tags, untagged left out');
  // With nothing to export the window has less to show, but the open list is not cut off
  const fits = () => modal.evaluate(m => {
    const panel = m.querySelector('.export-tags .import-labels-panel').getBoundingClientRect();
    const body = m.querySelector('.export-tags').closest('.modal-body').getBoundingClientRect();
    return panel.bottom <= body.bottom + 1;
  });
  expect(await fits()).toBe(true);
  await tag('chrome').check();
  await expect(toggle).toHaveText('1 of 3 tags, untagged left out');
  await expect(count).toHaveText('1 story');
  await expect(modal.locator('.export-example-card')).toContainText('Drink list');

  // The cards with no tags have a tick box of their own
  await tag('').check();
  await expect(toggle).toHaveText('1 of 3 tags + untagged');
  await expect(count).toHaveText('2 stories');

  // A click anywhere else in the window closes the list
  await modal.locator('.export-section-title', { hasText: 'Status' }).click();
  await expect(modal.locator('.export-tags .import-labels-panel')).toBeHidden();
  await toggle.click();
  await expect(modal.locator('.export-tags .import-labels-panel')).toBeVisible();

  // So does a click on the empty part of the row, beside the button
  const rowBox = await modal.locator('.export-tags').boundingBox();
  await page.mouse.click(rowBox.x + rowBox.width - 20, rowBox.y + 10);
  await expect(modal.locator('.export-tags .import-labels-panel')).toBeHidden();
  await toggle.click();
  await expect(modal.locator('.export-tags .import-labels-panel')).toBeVisible();

  // Escape closes the list and leaves the export open
  await page.keyboard.press('Escape');
  await expect(modal.locator('.export-tags .import-labels-panel')).toBeHidden();
  await expect(modal).toBeVisible();

  await toggle.click();
  await modal.getByRole('button', { name: 'Tick all', exact: true }).click();
  await expect(toggle).toHaveText('All 3 tags');
  await expect(count).toHaveText('4 stories');

  // The numbers follow the other filters: the question card has no tags, and counts once the
  // cards of every colour go across
  await expect(modal.locator('.export-tags .import-labels-none')).toHaveText('cards with no tags1');
  await page.keyboard.press('Escape');
  await modal.locator('[data-export="tasks-only"]').uncheck();
  await toggle.click();
  await expect(modal.locator('.export-tags .import-labels-none')).toHaveText('cards with no tags2');
  await expect(count).toHaveText('5 stories');
  if (process.env.SHOT_DIR) await modal.locator('.modal').screenshot({ path: `${process.env.SHOT_DIR}/export-tags.png` });
});

test('an export of a story map with no tags has no Tags row', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap.replace('          tags: [frontend]\n', '')), 2);
  await openExport(page, 'jira', 'exportJiraBtn');
  const modal = page.locator('#jiraExportModal');
  await expect(modal.locator('.export-filter-rows .export-section-title')).toHaveText(['Slices', 'Status']);
  await expect(modal.locator('.export-tags')).toHaveCount(0);
});

test('every tracker export lists blocked cards, and the Status and Tags filters can leave cards out', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  const kinds = [
    ['jira', 'exportJiraProxyBtn', 'jiraProxyExportModal', 'To Do', '3 stories'],
    ['asana', 'exportAsanaCsvBtn', 'asanaCsvExportModal', 'Not completed', '3 tasks'],
    ['asana', 'exportAsanaProxyBtn', 'asanaProxyExportModal', 'Not completed', '3 tasks'],
    ['phabricator', 'exportPhabProxyBtn', 'phabProxyExportModal', 'Stalled', '3 tasks'],
    ['linear', 'exportLinearProxyBtn', 'linearProxyExportModal', 'Backlog', '3 issues'],
    ['azure-devops', 'exportAzureCsvBtn', 'azureExportModal', 'New', '3 work items'],
    ['azure-devops', 'exportAzureProxyBtn', 'azureProxyExportModal', 'New', '3 work items'],
  ];
  for (const [integration, itemId, modalId, status, total] of kinds) {
    await openExport(page, integration, itemId);
    const modal = page.locator(`#${modalId}`);
    await expect(modal.locator('[data-export="count"]'), itemId).toHaveText(total);
    // Every export can be narrowed by tag: without the cards that have no tags, one is left
    await modal.locator('.export-tags-toggle').click();
    await modal.locator('.export-tags input[data-tag=""]').uncheck();
    await expect(modal.locator('[data-export="count"]'), itemId).toContainText(/^1 /);
    await modal.locator('.export-tags input[data-tag=""]').check();
    await page.keyboard.press('Escape');
    await expect(modal.locator('[data-export="count"]'), itemId).toHaveText(total);
    await modal.locator('.export-disclosure-summary', { hasText: 'Choose cards' }).click();
    const row = modal.locator('.export-card-row', { hasText: 'Waiting on the bank' });
    await expect(row.locator('.export-card-status'), itemId).toHaveText(status);
    await modal.locator('input[data-status="blocked"]').uncheck();
    await expect(row, itemId).toHaveCount(0);
    await expect(modal.locator('.export-card-row', { hasText: 'Card payment' })).toBeVisible();
    // Closing an export asks first, so start each one from a fresh page
    await page.reload();
    await page.locator('.slice-container').first().waitFor();
  }
});

test('a Phabricator export makes no labels, writes the slice, step and tags into the description, and sends the tags and the parent task', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  let sent;
  await page.route('**/api/export/phabricator', async (route) => {
    sent = route.request().postDataJSON();
    const events = [
      ...sent.issues.map((issue, i) => ['progress', { type: 'issue', title: issue.title, status: 'created', id: `T${i + 10}` }]),
      ['done', { created: sent.issues.length, failed: 0 }],
    ];
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('') });
  });
  await openExport(page, 'phabricator', 'exportPhabProxyBtn');
  const modal = page.locator('#phabProxyExportModal');
  await expect(modal.locator('input[data-label]')).toHaveCount(0);
  await expect(modal.locator('.export-example-description')).toContainText('Card tags: frontend');
  await modal.locator('[data-export="next"]').click();
  await page.locator('#phabProxyInstanceUrl').fill('phabricator.example.org');
  await page.locator('#phabProxyApiToken').fill('api-secret');
  await page.locator('#phabProxyTags').fill('Shop Team');

  // A parent that is not a task is caught before anything is sent
  await page.locator('#phabProxyParent').fill('checkout');
  await modal.locator('[data-export="run"]').click();
  await expect(page.locator('.dialog-message')).toContainText('parent task must be a task ID');
  expect(sent).toBeUndefined();
  await page.keyboard.press('Enter');
  await expect(page.locator('.dialog-message')).toBeHidden();

  await page.locator('#phabProxyParent').fill('https://phabricator.example.org/T123');
  await modal.locator('[data-export="run"]').click();
  await expect(modal.locator('[data-export="done"]')).toBeVisible();
  expect(sent.parent).toBe('T123');
  expect(sent.tags).toEqual(['shop-team']);
  expect(sent.issues[0].title).toBe('Drink list');
  expect(sent.issues[0].description).toContain('Slice: MVP\nStep: Browse Menu\nCard tags: frontend');
});

test('an API export sends one issue per card and ticks each one off', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  let sent;
  await page.route('**/api/export/linear', async (route) => {
    sent = route.request().postDataJSON();
    const events = [
      ['progress', { type: 'labels', status: 'creating', count: 4 }],
      ...sent.issues.flatMap((issue, i) => [
        ['progress', { type: 'issue', title: issue.title, status: 'creating' }],
        i === 1
          ? ['progress', { type: 'issue', title: issue.title, status: 'error', error: 'Title too long' }]
          : ['progress', { type: 'issue', title: issue.title, status: 'created', key: `ENG-${i + 1}`, url: `https://linear.app/x/ENG-${i + 1}` }],
      ]),
      ['done', { created: 2, failed: 1 }],
    ];
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('') });
  });
  await openExport(page, 'linear', 'exportLinearProxyBtn');
  const modal = page.locator('#linearProxyExportModal');
  await modal.locator('[data-export="next"]').click();
  await expect(modal.locator('[data-export="summary"]')).toHaveText('Exporting 3 issues');
  await page.locator('#linearProxyApiKey').fill('lin_api_x');
  await page.locator('#linearProxyTeamKey').fill('ENG');
  await page.locator('#linearProxyExportRun').click();

  await expect(modal.locator('.export-done-summary')).toContainText('2 issues created');
  await expect(modal.locator('.export-done-summary')).toContainText('1 failed');
  await expect(modal.locator('.export-progress-item.done')).toHaveCount(2);
  await expect(modal.locator('.export-progress-item.failed')).toContainText('Title too long');
  await expect(modal.locator('.export-progress-item.done a').first()).toHaveAttribute('href', 'https://linear.app/x/ENG-1');
  // The cards are made, so the export button gives way to Done, which closes the window
  await expect(page.locator('#linearProxyExportRun')).toBeHidden();
  await expect(modal.getByRole('button', { name: 'Done' })).toBeFocused();

  expect(sent.teamKey).toBe('ENG');
  expect(sent.issues.map(i => [i.title, i.status, i.labels])).toEqual([
    ['Drink list', 'done', ['mvp', 'browse-menu', 'frontend']],
    ['Card payment', 'planned', ['mvp', 'pay']],
    ['Waiting on the bank', 'blocked', ['mvp', 'pay']],
  ]);
  expect(sent.issues[0].description).toMatch(/^Slice: MVP\nStep: Browse Menu\nStory map: http.*#card-/);

  // Going back to send more cards brings the export button back
  await modal.locator('[data-export="back"]').click();
  await modal.locator('[data-export="next"]').click();
  await expect(page.locator('#linearProxyExportRun')).toBeEnabled();
  await expect(modal.getByRole('button', { name: 'Done' })).toBeHidden();
});

// A file has no review step, so one with more than 1,000 cards is asked about first
const bigYaml = (cards) => `name: Big file\nsteps:\n  - Plan\nslices:\n  - name: MVP\n    cards:\n      Plan:\n${Array.from({ length: cards }, (_, i) => `        - name: Card ${i + 1}`).join('\n')}\n`;

test('a file of more than 1,000 cards is asked about before it is imported', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await openSubmenu(page, 'importSubmenuTrigger', 'importYamlMenuItem');
  await page.locator('#importYamlText').fill(bigYaml(1001));
  await page.locator('#importYamlBtn').click();

  const dialog = page.locator('.dialog-modal');
  await expect(dialog).toBeVisible();
  await expect(page.locator('.dialog-message')).toHaveText("This file has 1,001 cards. More than 1,000 cards on one story map could result in performance issues and make it hard to find your way around. You can import it as it is, or cancel and take out what you don't need first.");
  // Cancel leaves the story map as it was
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#boardName')).toHaveValue('Coffee app');

  // The main button says what it does
  await page.locator('#importYamlBtn').click();
  await dialog.getByRole('button', { name: 'Import 1,001 cards' }).click();
  await acceptDialog(page);
  await expect(page.locator('#boardName')).toHaveValue('Big file');
  await expect(page.locator('.slice-container .story-card')).toHaveCount(1001);
});

test('a file of 1,000 cards is imported without the question', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await openSubmenu(page, 'importSubmenuTrigger', 'importYamlMenuItem');
  await page.locator('#importYamlText').fill(bigYaml(1000));
  await page.locator('#importYamlBtn').click();
  // Only the usual question about replacing the story map
  await acceptDialog(page);
  await expect(page.locator('#boardName')).toHaveValue('Big file');
});

test('the Guide link of an export window opens the export section, then the API section on the connect screen', async ({ page, createMap }) => {
  await openMap(page, await createMap(trackerMap), 2);
  await openExport(page, 'jira', 'exportJiraProxyBtn');
  const modal = page.locator('#jiraProxyExportModal');
  const guide = modal.locator('.modal-guide');
  await expect(guide).toHaveAttribute('href', '/docs/user-story-mapping-for-jira#export-to-jira');
  await expect(guide).toHaveAttribute('target', '_blank');
  await modal.locator('[data-export="next"]').click();
  await expect(guide).toHaveAttribute('href', '/docs/user-story-mapping-for-jira#jira-api');
  await modal.locator('[data-export="back"]').click();
  await expect(guide).toHaveAttribute('href', '/docs/user-story-mapping-for-jira#export-to-jira');
});
