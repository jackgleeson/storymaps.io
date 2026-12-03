import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { arrivalHook, clickEvent, CLICKS, importStep, installsCli } from '../../src/features/analytics.js';
import { readFileSync } from 'node:fs';

test('the first hit uses the address the visitor arrived on, without a slice or card link', () => {
  const hook = arrivalHook('https://storymaps.io/abc12345#card-k3m9qz1a');
  assert.deepEqual(hook('event', { website: 'w', url: 'https://storymaps.io/other' }), { website: 'w', url: 'https://storymaps.io/abc12345' });
});

test('a named action leaves the arrival address for the page view', () => {
  const hook = arrivalHook('https://storymaps.io/tour');
  const action = { name: 'tour-started', url: 'https://storymaps.io/newmap12' };
  assert.equal(hook('event', action), action);
  assert.equal(hook('event', { url: 'https://storymaps.io/newmap12' }).url, 'https://storymaps.io/tour');
});

test('later hits are left as they are', () => {
  const hook = arrivalHook('https://storymaps.io/tour');
  hook('event', { url: 'https://storymaps.io/newmap12' });
  const later = { url: 'https://storymaps.io/another1', referrer: '/tour' };
  assert.equal(hook('event', later), later);
});

// An element that matches only the given selector, and is its own closest match
const button = (selector, { text = '', dataset = {} } = {}) => {
  const el = { textContent: text, dataset, closest: (s) => (s.split(', ').includes(selector) ? el : null) };
  return el;
};

test('a tracked button gives its event, and anything else gives nothing', () => {
  assert.equal(clickEvent(button('#importJiraBtn')), 'import-jira');
  assert.equal(clickEvent(button('#exportCsvDownloadBtn')), 'export-csv');
  assert.equal(clickEvent(button('#buildAiBtn')), 'build-with-ai');
  assert.equal(clickEvent(button('#recentMapsBtn')), 'recent-maps-homepage');
  assert.equal(clickEvent(button('a.recent-menu-item')), 'recent-map-opened-menu');
  assert.equal(clickEvent(button('#somethingElse')), null);
  assert.equal(clickEvent({}), null, 'a click on something with no closest');
});

test('copying the command that installs the CLI counts, and copying any other command does not', () => {
  // The Copy button sits in the same figure as the command it copies
  const copyButton = (command) => {
    const el = { closest: (s) => (s === '.code-copy' ? el : s === 'figure' ? { textContent: `Terminal Copy $ ${command}` } : null) };
    return el;
  };
  assert.equal(clickEvent(copyButton('npm install -g storymaps')), 'cli-install-copied');
  assert.equal(clickEvent(copyButton('storymaps pull abc12345')), null);
  // Selecting the command and copying it by hand is recognised by the same text
  assert.equal(installsCli('$ npm install -g storymaps'), true);
  assert.equal(installsCli('npm install'), false);
  assert.equal(installsCli(undefined), false);
});

test('the pages that tell people to install the CLI show the command with a Copy button', () => {
  for (const file of ['developers.html', 'docs/cli.html', 'docs/cli/install-the-storymaps-cli.html']) {
    const page = readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf-8');
    const figure = page.split('<figure class="term">').find(part => part.includes('npm install -g storymaps'));
    assert.ok(figure, `${file} shows the install command in a terminal`);
    assert.match(figure, /class="code-copy"/, `${file} has a Copy button on it`);
  }
});

test('home page imports and samples are named after the button', () => {
  assert.equal(clickEvent(button('[data-import]', { dataset: { import: 'linear' } })), 'import-linear-homepage');
  assert.equal(clickEvent(button('[data-import]', { dataset: { import: 'azure-devops' } })), 'import-azure-devops-homepage');
  assert.equal(clickEvent(button('[data-sample]', { dataset: { sample: 'recipe-app' } })), 'sample-recipe-app');
});

test('a button shared by several actions only counts for the one in the table', () => {
  assert.equal(clickEvent(button('#lockModalConfirm', { text: 'Lock Map' })), 'map-locked');
  assert.equal(clickEvent(button('#lockModalConfirm', { text: 'Unlock' })), null);
  assert.equal(clickEvent(button('.tour-btn-next', { text: 'Next' })), null);
  assert.equal(clickEvent(button('.tour-btn-next', { text: ' Finish ' })), 'tour-finished');
  assert.equal(clickEvent(button('.project-panel-primary', { text: 'New map' })), null);
  assert.equal(clickEvent(button('.project-panel-primary', { text: 'Create project with 2 maps' })), 'project-created');
  assert.equal(clickEvent(button('.canvas-context-menu button', { text: 'Copy link to slice' })), 'slice-link-copied');
  assert.equal(clickEvent(button('.canvas-context-menu button', { text: 'Delete column' })), null);
});

test('every button the table names by ID is on the page', () => {
  const page = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf-8');
  const ids = CLICKS.flatMap(([selector]) => selector.split(', ')).filter(s => s.startsWith('#')).map(s => s.slice(1));
  assert.ok(ids.length > 30);
  assert.deepEqual(ids.filter(id => !page.includes(`id="${id}"`)), []);
});

test('an issue tracker import reports the step to the review and the last click, by the way in', () => {
  // Through the API: Fetch, then Import to Map
  assert.equal(importStep('azureImportFetchBtn'), 'import-azure-devops-continued');
  assert.equal(importStep('azureImportConfirmBtn'), 'import-azure-devops-confirmed');
  // From a file: Continue, then Import to Map
  assert.equal(importStep('azureCsvImportParseBtn'), 'import-azure-devops-csv-continued');
  assert.equal(importStep('azureImportConfirmBtn'), 'import-azure-devops-csv-confirmed');
  // Each issue tracker keeps its own way in
  assert.equal(importStep('phabImportFetchBtn'), 'import-phabricator-continued');
  assert.equal(importStep('azureImportConfirmBtn'), 'import-azure-devops-csv-confirmed');
  assert.equal(importStep('phabImportConfirmBtn'), 'import-phabricator-confirmed');
  assert.equal(importStep('somethingElseBtn'), null);

  // Every import window in the page has the three buttons these names are built from
  const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');
  for (const key of ['jira', 'asana', 'phab', 'linear', 'azure']) {
    for (const id of [`${key}ImportFetchBtn`, `${key}CsvImportParseBtn`, `${key}ImportConfirmBtn`]) {
      assert.ok(html.includes(`id="${id}"`), id);
      assert.ok(importStep(id), id);
    }
  }
  // GitHub imports through its API only, so it has no file step
  assert.equal(importStep('githubImportFetchBtn'), 'import-github-continued');
  assert.equal(importStep('githubImportConfirmBtn'), 'import-github-confirmed');
  for (const id of ['githubImportFetchBtn', 'githubImportConfirmBtn']) assert.ok(html.includes(`id="${id}"`), id);
});

test('the GitHub menu items and the GitHub export report their own events', () => {
  assert.equal(clickEvent(button('#importGithubBtn')), 'import-github');
  assert.equal(clickEvent(button('#githubProxyExportRun')), 'export-github');
  assert.equal(clickEvent(button('[data-import]', { dataset: { import: 'github' } })), 'import-github-homepage');
});
