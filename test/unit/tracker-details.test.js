import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { DETAILS, loadDetails, saveDetail, importGuideAnchor } from '/src/transfer/tracker-details.js';

// A stand-in for the browser's local storage
const fakeStorage = (initial = {}) => {
  const items = { ...initial };
  return {
    items,
    getItem: (key) => (key in items ? items[key] : null),
    setItem: (key, value) => { items[key] = String(value); },
    removeItem: (key) => { delete items[key]; },
  };
};

describe('remembered tracker details', () => {
  const page = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf-8');
  const ids = Object.values(DETAILS).flat();

  test('every remembered field is on the page', () => {
    assert.deepEqual(ids.filter(id => !page.includes(`id="${id}"`)), []);
  });

  test('no token, key or password field is ever remembered', () => {
    assert.deepEqual(ids.filter(id => /token|apikey|password|secret/i.test(id)), []);
    for (const id of ids) {
      const tag = page.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))[0];
      assert.doesNotMatch(tag, /type="password"/, id);
    }
    // And every password field on the page is left out
    const passwords = [...page.matchAll(/<input[^>]*type="password"[^>]*>/g)].map(m => m[0].match(/id="([^"]+)"/)[1]);
    assert.ok(passwords.length >= 8);
    assert.deepEqual(passwords.filter(id => ids.includes(id)), []);
  });

  test('saves a detail, trimmed, and reads it back', () => {
    const storage = fakeStorage();
    saveDetail('jira.instanceUrl', '  acme.atlassian.net ', storage);
    saveDetail('jira.email', 'me@example.com', storage);
    assert.deepEqual(loadDetails(storage), { 'jira.instanceUrl': 'acme.atlassian.net', 'jira.email': 'me@example.com' });
  });

  test('an emptied field forgets its detail, and nothing is left behind when all are gone', () => {
    const storage = fakeStorage();
    saveDetail('linear.teamKey', 'ENG', storage);
    saveDetail('linear.teamKey', '', storage);
    assert.deepEqual(loadDetails(storage), {});
    assert.deepEqual(storage.items, {});
  });

  test('a detail that is not on the list is never saved or read', () => {
    const storage = fakeStorage({ trackerDetails: JSON.stringify({ 'jira.token': 'secret', 'jira.email': 'me@example.com', 'linear.teamKey': 5 }) });
    assert.deepEqual(loadDetails(storage), { 'jira.email': 'me@example.com' });
    saveDetail('jira.token', 'secret', storage);
    assert.equal(storage.items.trackerDetails.includes('secret'), true, 'the junk is only dropped on the next save');
    saveDetail('jira.email', 'you@example.com', storage);
    assert.equal(storage.items.trackerDetails, JSON.stringify({ 'jira.email': 'you@example.com' }));
  });

  test('storage that is off or holds junk remembers nothing and does not throw', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
    assert.deepEqual(loadDetails(broken), {});
    assert.doesNotThrow(() => saveDetail('jira.email', 'me@example.com', broken));
    assert.deepEqual(loadDetails(fakeStorage({ trackerDetails: 'not json' })), {});
    assert.deepEqual(loadDetails(fakeStorage({ trackerDetails: '[1,2]' })), {});
  });
});

test('a Phabricator project link is split into the site and its tag', async () => {
  const { splitPhabLink } = await import('/src/transfer/tracker-details.js');
  assert.deepEqual(splitPhabLink('https://phabricator.example.org/tag/my-project/'), { instanceUrl: 'https://phabricator.example.org', tags: 'my-project' });
  assert.deepEqual(splitPhabLink('phabricator.example.org/tag/my-project', 'other'), { instanceUrl: 'phabricator.example.org', tags: 'other, my-project' });
  assert.deepEqual(splitPhabLink('https://phabricator.example.org/tag/My-Project/board/?x=1', 'my-project, other').tags, 'my-project, other');
  assert.deepEqual(splitPhabLink('https://phabricator.example.org/tag/caf%C3%A9/').tags, 'café');
  assert.equal(splitPhabLink('https://phabricator.example.org'), null);
  assert.equal(splitPhabLink('https://phabricator.example.org/T123'), null);
  assert.equal(splitPhabLink(''), null);
});

describe('the guide link in import and export windows', () => {
  const page = readFileSync('public/index.html', 'utf8');
  const windows = [...page.matchAll(/<div class="modal-overlay" id="([A-Za-z]+(?:Export|Import)Modal)">([\s\S]*?)<\/h2>([\s\S]*?)<button class="modal-close"/g)];

  test('every tracker import and export window has one, opening in a new tab', () => {
    assert.equal(windows.length, 15);
    for (const [, id, , header] of windows) {
      const link = header.match(/<a class="modal-guide" href="[^"]+"[^>]* target="_blank" rel="noopener"/);
      assert.ok(link, id);
    }
  });

  test('each one starts at a section that is on the guide, with everything for that screen below it', () => {
    const connect = { jiraProxyExportModal: 'jira-api', asanaProxyExportModal: 'asana-api', azureProxyExportModal: 'azure-devops-api', githubProxyExportModal: 'github-api' };
    // GitHub imports through its API only, so its guide has no CSV section
    const noCsv = ['githubImportModal'];
    for (const [, id, , header] of windows) {
      const [path, anchor] = header.match(/class="modal-guide" href="([^"]+)"/)[1].split('#');
      const guide = readFileSync(`public${path}.html`, 'utf8');
      const tracker = path.replace('/docs/user-story-mapping-for-', '');
      assert.equal(anchor, id.includes('Export') ? `export-to-${tracker}` : 'import-through-the-api', id);
      assert.ok(guide.includes(`id="${anchor}"`), id);
      // An API export moves to its own section once it asks for the connection
      const later = header.match(/data-connect-section="([^"]+)"/)?.[1];
      assert.equal(later, connect[id], id);
      if (later) assert.ok(guide.includes(`id="${later}"`), id);
      // The sections an import window moves between as its title changes
      if (id.includes('Import')) for (const section of ['import-a-csv-file', 'review-the-import'].slice(noCsv.includes(id) ? 1 : 0)) assert.ok(guide.includes(`id="${section}"`), `${id} ${section}`);
    }
  });

  test('an import window follows its title to the API, CSV or review section', () => {
    assert.equal(importGuideAnchor('Import from Jira'), 'import-through-the-api');
    assert.equal(importGuideAnchor('Import from Azure DevOps CSV'), 'import-a-csv-file');
    assert.equal(importGuideAnchor('Review Import'), 'review-the-import');
  });
});
