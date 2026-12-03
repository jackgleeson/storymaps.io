import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import { strict as assert } from 'node:assert';

delete process.env.DISABLE_SSRF_CHECK;
// The import module also holds the import window; stub the page so it loads
globalThis.document ??= { getElementById: () => null };
globalThis.window ??= { location: { hostname: 'storymaps.io' } };
globalThis.location ??= { hostname: 'storymaps.io' };

const { fakeHttps } = await import('./fake-https.js');
const { githubRepository } = await import('/src/transfer/export-issues.js');
const { groupGithubIssues } = await import('/src/transfer/github-imports.js');
const { timing } = await import('../../server/github.js');
const registerImport = (await import('../../server/routes/import-github.js')).default;
const registerExport = (await import('../../server/routes/export-github.js')).default;

// The routes call api.github.com and stream progress back as server-sent events. The calls are
// answered with canned responses here.
const handlers = {};
const ctx = {
  route: (method, path, handler) => { handlers[`${method} ${path}`] = handler; },
  isProxyRateLimited: (req) => req.limited === true,
};
registerImport(ctx);
registerExport(ctx);

let requests;
let respond;
beforeEach(() => {
  timing.writePause = 0;
  timing.second = 0;
  requests = [];
  fakeHttps(async (req) => {
    const request = { ...req, json: req.body ? JSON.parse(req.body) : undefined, path: new URL(req.url).pathname + new URL(req.url).search };
    requests.push(request);
    return respond(request);
  });
});
afterEach(() => mock.restoreAll());

const call = async (path, body, { limited = false } = {}) => {
  const out = { status: null, chunks: [] };
  const res = {
    destroyed: false,
    writeHead: (status) => { out.status = status; },
    write: (chunk) => { out.chunks.push(chunk); },
    end: (chunk) => { if (chunk) out.chunks.push(chunk); },
  };
  await handlers[`POST ${path}`]({ headers: {}, limited }, res, {}, body);
  const text = out.chunks.join('');
  if (!text.startsWith('event:')) return { status: out.status, json: JSON.parse(text) };
  const events = text.split('\n\n').filter(Boolean).map(block => {
    const [eventLine, dataLine] = block.split('\n');
    return { event: eventLine.slice('event: '.length), data: JSON.parse(dataLine.slice('data: '.length)) };
  });
  const progress = events.filter(e => e.event === 'progress').map(e => e.data);
  return { status: out.status, progress, done: events.find(e => e.event === 'done')?.data, error: events.find(e => e.event === 'error')?.data };
};

const creds = { repository: 'acme/shop', token: 'ghp_secret' };

// One page of the GraphQL answer for the issues of acme/shop
const issuePage = (nodes, { next = null, total = nodes.length, repository = {} } = {}) => [200, {
  data: {
    repository: {
      nameWithOwner: 'acme/shop', url: 'https://github.com/acme/shop', hasIssuesEnabled: true, ...repository,
      issues: { totalCount: total, nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } },
    },
  },
}];
const issue = (number, extra = {}) => ({
  number, title: `Issue ${number}`, body: '', url: `https://github.com/acme/shop/issues/${number}`, state: 'OPEN',
  labels: { nodes: [] }, milestone: null, parent: null, subIssuesSummary: { total: 0 }, ...extra,
});

describe('GitHub import', () => {
  test('reads every issue of the repository, page by page, with its status, labels, milestone and parent', async () => {
    const checkout = { number: 1, title: 'Checkout', url: 'https://github.com/acme/shop/milestone/1' };
    const pages = {
      null: issuePage([
        issue(1, { title: 'Pay', body: 'Pay by **card**', subIssuesSummary: { total: 1 }, milestone: checkout }),
        issue(2, { state: 'CLOSED', labels: { nodes: [{ name: 'mvp' }] }, parent: { number: 1, repository: { nameWithOwner: 'acme/shop' } }, milestone: checkout }),
      ], { next: 'c1', total: 3 }),
      c1: issuePage([issue(3, { parent: { number: 1, repository: { nameWithOwner: 'acme/other' } } })], { total: 3 }),
    };
    respond = (req) => pages[req.json.variables.after];
    const { status, progress, done } = await call('/api/import/github', creds);

    assert.equal(status, 200);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].path, '/graphql');
    assert.equal(requests[0].headers.Authorization, 'Bearer ghp_secret');
    assert.deepEqual(requests[0].json.variables, { owner: 'acme', name: 'shop', after: null });
    assert.deepEqual(progress.map(p => p.fetched).filter(Boolean), [2, 3]);

    assert.equal(done.repository, 'acme/shop');
    assert.equal(done.issueCount, 3);
    assert.deepEqual(done.milestones, [checkout]);
    assert.deepEqual(done.issues[0], {
      number: 1, identifier: '#1', summary: 'Pay', description: 'Pay by **card**', url: 'https://github.com/acme/shop/issues/1',
      status: 'planned', labels: [], hasChildren: true, milestoneNumber: 1,
    });
    assert.equal(done.issues[1].status, 'done');
    assert.deepEqual(done.issues[1].labels, ['mvp']);
    assert.equal(done.issues[1].parentNumber, 1);
    // Its parent sits in another repository, where #1 is another issue
    assert.equal(done.issues[2].parentNumber, undefined);
  });

  test('each issue carries its GitHub status category too, when the repository has statuses', async () => {
    respond = () => issuePage([
      issue(1, { status: { name: 'In review', category: { key: 'started' } } }),
      issue(2, { state: 'CLOSED', status: null }),
    ]);
    const { done } = await call('/api/import/github', creds);
    assert.match(requests[0].json.query, /status \{ name category \{ key \} \}/);
    assert.equal(done.issues[0].statusCategory, 'started');
    assert.equal(done.issues[0].status, 'planned');
    assert.equal(done.issues[1].statusCategory, undefined);
  });

  test('a repository with issues turned off ends with an error', async () => {
    respond = () => issuePage([], { repository: { hasIssuesEnabled: false } });
    const { error } = await call('/api/import/github', creds);
    assert.equal(error.error, 'Issues are turned off in this repository.');
  });

  test('a repository the token cannot see ends with an error that says so', async () => {
    respond = () => [200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: "Could not resolve to a Repository with the name 'acme/shop'." }] }];
    const { error } = await call('/api/import/github', creds);
    assert.equal(error.error, 'Repository not found, or the token cannot see it.');
  });

  test('a wrong token ends with an error that says so', async () => {
    respond = () => [401, { message: 'Bad credentials' }];
    const { error } = await call('/api/import/github', creds);
    assert.match(error.error, /^Authentication failed/);
  });

  test('a rate limit answer that asks for a short wait is waited out once', async () => {
    let calls = 0;
    respond = () => (++calls === 1 ? [403, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '5' }] : issuePage([issue(1)]));
    const { done } = await call('/api/import/github', creds);
    assert.equal(calls, 2);
    assert.equal(done.issueCount, 1);
  });

  test('the repository must be owner/name, and the token is required', async () => {
    for (const body of [{ token: 'x' }, { repository: 'acme', token: 'x' }, { repository: 'acme/shop/issues', token: 'x' }, { repository: '../shop', token: 'x' }, { repository: 'acme/..', token: 'x' }, { repository: 'acme/shop' }]) {
      const { status } = await call('/api/import/github', body);
      assert.equal(status, 400, JSON.stringify(body));
    }
    assert.equal(requests.length, 0);
  });

  test('a rate-limited caller gets 429 and GitHub is not called', async () => {
    const { status } = await call('/api/import/github', creds, { limited: true });
    assert.equal(status, 429);
    assert.equal(requests.length, 0);
  });
});

describe('GitHub token check', () => {
  test('a good token answers with the name of its user', async () => {
    respond = (req) => (req.path === '/user' ? [200, { login: 'alex-example' }] : [404, {}]);
    const { status, json } = await call('/api/export/github/verify', { token: 'ghp_secret' });
    assert.equal(status, 200);
    assert.deepEqual(json, { ok: true, name: 'alex-example' });
    assert.equal(requests[0].headers.Authorization, 'Bearer ghp_secret');
  });

  // GitHub reports the role of the account on the repository, not what the token may do
  const readOnly = (req) => (req.path === '/user' ? [200, { login: 'alex-example' }]
    : req.path === '/repos/acme/shop' ? [200, { full_name: 'acme/shop', has_issues: true, permissions: { push: false, triage: false } }] : [404, {}]);

  test('with a repository, the check also says when the account cannot change its issues', async () => {
    respond = readOnly;
    const { status, json } = await call('/api/export/github/verify', creds);
    assert.equal(status, 200);
    assert.deepEqual(json, { ok: true, name: 'alex-example', warning: 'Your account cannot add labels in acme/shop, so GitHub drops them from new issues.' });
  });

  // GitHub sets labels on a new issue only for accounts with push access, and drops them silently otherwise
  test('an account with triage access is warned too, because labels need push access', async () => {
    respond = (req) => (req.path === '/user' ? [200, { login: 'alex-example' }]
      : req.path === '/repos/acme/shop' ? [200, { full_name: 'acme/shop', has_issues: true, permissions: { push: false, triage: true } }] : [404, {}]);
    const { json } = await call('/api/export/github/verify', creds);
    assert.match(json.warning, /cannot add labels in acme\/shop/);
  });

  test('for an import, read access is enough and gets no warning', async () => {
    respond = readOnly;
    const { json } = await call('/api/export/github/verify', { ...creds, forImport: true });
    assert.deepEqual(json, { ok: true, name: 'alex-example' });
  });

  test('the token check needs a token', async () => {
    const { status } = await call('/api/export/github/verify', {});
    assert.equal(status, 400);
  });

  test('a wrong token answers 401', async () => {
    respond = () => [401, { message: 'Bad credentials' }];
    const { status, json } = await call('/api/export/github/verify', { token: 'ghp_wrong' });
    assert.equal(status, 401);
    assert.equal(json.ok, false);
    assert.match(json.error, /^Authentication failed/);
  });
});

describe('GitHub export', () => {
  const issues = [
    { title: 'Card', description: 'Pay by **card**\n\nSlice: MVP\nStory map: https://storymaps.io/abc#card-1', status: 'planned', labels: ['mvp', 'pay'], points: 3 },
    { title: 'Cash', status: 'in-progress', labels: ['MVP'] },
  ];
  const shop = [200, { full_name: 'acme/shop', has_issues: true, permissions: { push: true } }];
  const writes = () => requests.filter(r => r.method !== 'GET');
  let number;
  // acme/shop already has the labels mvp and pay
  const github = (extra = () => null) => (req) => extra(req)
    || (req.method === 'GET' && req.path === '/repos/acme/shop' ? shop
      : req.method === 'GET' && req.path.startsWith('/repos/acme/shop/labels') ? [200, [{ name: 'mvp' }, { name: 'pay' }]]
        : req.method === 'POST' && req.path === '/repos/acme/shop/issues' ? [201, { number: ++number, html_url: `https://github.com/acme/shop/issues/${number}` }]
          : [404, { message: 'Not Found' }]);
  beforeEach(() => { number = 40; });

  test('one issue per card, with its text and labels, in the order of the cards', async () => {
    respond = github();
    const { status, progress, done } = await call('/api/export/github', { ...creds, issues });
    assert.equal(status, 200);
    assert.deepEqual(done, { created: 2, failed: 0 });
    assert.deepEqual(writes().map(r => [r.method, r.path, r.json]), [
      ['POST', '/repos/acme/shop/issues', { title: 'Card', body: issues[0].description, labels: ['mvp', 'pay'] }],
      // A label is matched whatever its case, and keeps the name it has on GitHub
      ['POST', '/repos/acme/shop/issues', { title: 'Cash', labels: ['mvp'] }],
    ]);
    const created = progress.filter(p => p.status === 'created');
    assert.deepEqual(created.map(p => [p.key, p.url]), [['#41', 'https://github.com/acme/shop/issues/41'], ['#42', 'https://github.com/acme/shop/issues/42']]);
  });

  test('a done card becomes a closed issue; GitHub makes every new issue open', async () => {
    respond = github((req) => (req.method === 'PATCH' ? [200, { number: 41, state: 'closed' }] : null));
    const { done } = await call('/api/export/github', { ...creds, issues: [{ title: 'Shipped', status: 'done', labels: [] }, { title: 'Blocked', status: 'blocked', labels: [] }] });
    assert.deepEqual(done, { created: 2, failed: 0 });
    assert.deepEqual(writes().map(r => [r.method, r.path, r.json]), [
      ['POST', '/repos/acme/shop/issues', { title: 'Shipped' }],
      ['PATCH', '/repos/acme/shop/issues/41', { state: 'closed', state_reason: 'completed' }],
      ['POST', '/repos/acme/shop/issues', { title: 'Blocked' }],
    ]);
  });

  test('with statuses on, each new issue gets the GitHub status of its card; a done card is still closed', async () => {
    respond = github((req) => (req.method === 'PATCH' ? [200, { number: 45, state: 'closed' }] : null));
    const cards = ['none', 'planned', 'in-progress', 'blocked', 'done'].map(status => ({ title: status, status, labels: [] }));
    const { done } = await call('/api/export/github', { ...creds, useStatuses: true, issues: cards });
    assert.deepEqual(done, { created: 5, failed: 0 });
    assert.deepEqual(writes().map(r => [r.method, r.path, r.json]), [
      ['POST', '/repos/acme/shop/issues', { title: 'none', status: 'Backlog' }],
      ['POST', '/repos/acme/shop/issues', { title: 'planned', status: 'Todo' }],
      ['POST', '/repos/acme/shop/issues', { title: 'in-progress', status: 'In progress' }],
      // GitHub has no Blocked status
      ['POST', '/repos/acme/shop/issues', { title: 'blocked', status: 'Todo' }],
      // A new issue can't start as Done. Closing it as completed moves it to Done.
      ['POST', '/repos/acme/shop/issues', { title: 'done' }],
      ['PATCH', '/repos/acme/shop/issues/45', { state: 'closed', state_reason: 'completed' }],
    ]);
  });

  test('an issue that is made but cannot be closed still counts, with a note', async () => {
    respond = github((req) => (req.method === 'PATCH' ? [403, { message: 'Resource not accessible by personal access token' }] : null));
    const { progress, done } = await call('/api/export/github', { ...creds, issues: [{ title: 'Shipped', status: 'done', labels: [] }] });
    assert.deepEqual(done, { created: 1, failed: 0 });
    assert.equal(progress.find(p => p.status === 'created').note, 'left open: Resource not accessible by personal access token');
  });

  test('labels the repository lacks are made once, before the issues', async () => {
    respond = github((req) => (req.method === 'POST' && req.path === '/repos/acme/shop/labels' ? [201, { name: req.json.name }] : null));
    const { progress } = await call('/api/export/github', { ...creds, issues: [{ title: 'A', labels: ['mvp', 'Checkout'] }, { title: 'B', labels: ['checkout'] }] });
    assert.deepEqual(writes().map(r => [r.method, r.path, r.json]), [
      ['POST', '/repos/acme/shop/labels', { name: 'Checkout' }],
      ['POST', '/repos/acme/shop/issues', { title: 'A', labels: ['mvp', 'Checkout'] }],
      ['POST', '/repos/acme/shop/issues', { title: 'B', labels: ['Checkout'] }],
    ]);
    assert.deepEqual(progress.find(p => p.type === 'labels'), { type: 'labels', status: 'creating', count: 1 });
  });

  test('a label that cannot be made is left off; the issue is still made, with a note', async () => {
    respond = github((req) => (req.method === 'POST' && req.path === '/repos/acme/shop/labels' ? [403, { message: 'Must have admin rights to Repository.' }] : null));
    const { progress, done } = await call('/api/export/github', { ...creds, issues: [{ title: 'A', labels: ['mvp', 'new-one'] }] });
    assert.deepEqual(done, { created: 1, failed: 0 });
    assert.deepEqual(writes().at(-1).json, { title: 'A', labels: ['mvp'] });
    assert.equal(progress.find(p => p.status === 'created').note, '1 label left off');
  });

  test('after a rate limit answer, the cards left are skipped with no more calls', async () => {
    let posts = 0;
    respond = github((req) => (req.method === 'POST' && req.path === '/repos/acme/shop/issues' && ++posts === 2
      ? [403, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '600' }] : null));
    const three = [{ title: 'A', labels: [] }, { title: 'B', labels: [] }, { title: 'C', labels: [] }];
    const { progress, done } = await call('/api/export/github', { ...creds, issues: three });
    assert.deepEqual(done, { created: 1, failed: 2 });
    assert.equal(posts, 2);
    assert.deepEqual(progress.filter(p => p.status === 'error').map(p => p.error), [
      'GitHub rate limit reached. Try again in a few minutes.',
      'Skipped: GitHub rate limit reached.',
    ]);
  });

  test('a rate limit answer on the close of a done card also skips the cards left', async () => {
    let posts = 0;
    respond = github((req) => {
      if (req.method === 'POST' && req.path === '/repos/acme/shop/issues') posts++;
      return req.method === 'PATCH' ? [403, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '600' }] : null;
    });
    const two = [{ title: 'A', status: 'done', labels: [] }, { title: 'B', labels: [] }];
    const { progress, done } = await call('/api/export/github', { ...creds, issues: two });
    assert.deepEqual(done, { created: 1, failed: 1 });
    assert.equal(posts, 1);
    assert.match(progress.find(p => p.status === 'created').note, /^left open: /);
    assert.deepEqual(progress.filter(p => p.status === 'error').map(p => p.error), ['Skipped: GitHub rate limit reached.']);
  });

  test('more than 200 cards are refused before any call: GitHub allows about 500 new items an hour', async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ title: `Card ${i}`, labels: [] }));
    const { status, json } = await call('/api/export/github', { ...creds, issues: many });
    assert.equal(status, 400);
    assert.match(json.error, /200/);
    assert.deepEqual(requests, []);
  });

  test('a repository the token cannot see stops the export before any write', async () => {
    respond = () => [404, { message: 'Not Found' }];
    const { done } = await call('/api/export/github', { ...creds, issues });
    assert.deepEqual(done, { created: 0, failed: 0, error: 'Repository not found, or the token cannot see it.' });
    assert.deepEqual(writes(), []);
  });

  test('a repository with issues turned off stops the export before any write', async () => {
    respond = github((req) => (req.path === '/repos/acme/shop' ? [200, { full_name: 'acme/shop', has_issues: false }] : null));
    const { done } = await call('/api/export/github', { ...creds, issues });
    assert.equal(done.error, 'Issues are turned off in this repository.');
    assert.deepEqual(writes(), []);
  });
});

describe('GitHub issues in groups', () => {
  // As the import route sends them
  const row = (number, more = {}) => ({ number, identifier: `#${number}`, summary: `Issue ${number}`, url: `https://github.com/acme/shop/issues/${number}`, status: 'planned', labels: [], hasChildren: false, ...more });
  const issues = [
    row(1, { summary: 'Checkout', hasChildren: true, milestoneNumber: 2 }),
    row(2, { summary: 'Pay by card', parentNumber: 1, milestoneNumber: 2, labels: ['pay'], description: 'Visa first', status: 'done' }),
    row(3, { summary: 'Pay in cash', parentNumber: 1, milestoneNumber: 3 }),
    row(4, { summary: 'Loose bug' }),
  ];
  const milestones = [{ number: 2, title: 'MVP', url: 'https://github.com/acme/shop/milestone/2' }, { number: 3, title: 'Later', url: 'https://github.com/acme/shop/milestone/3' }];
  const view = (epics) => epics.map(epic => [epic.key, epic.summary, epic.cards.map(card => card.key)]);

  test('by milestone: each milestone is a group, and parent issues are left out', () => {
    assert.deepEqual(view(groupGithubIssues(issues, milestones, 'milestone')), [
      ['milestone-2', 'MVP', ['#2']],
      ['milestone-3', 'Later', ['#3']],
      [null, 'No milestone', ['#4']],
    ]);
  });

  test('by parent issue: each parent issue is a group, with its sub-issues', () => {
    const epics = groupGithubIssues(issues, milestones, 'parent');
    assert.deepEqual(view(epics), [
      ['#1', 'Checkout', ['#2', '#3']],
      [null, 'No parent issue', ['#4']],
    ]);
    assert.deepEqual(epics[0].cards[0], { key: '#2', summary: 'Pay by card', description: 'Visa first', status: 'done', labels: ['pay'] });
  });

  test('the card status comes from the GitHub status, or from open and closed when that is chosen or missing', () => {
    const keys = ['backlog', 'planned', 'started', 'completed', 'not_planned', 'duplicate', undefined];
    // The three last categories are closed issues
    const closed = ['completed', 'not_planned', 'duplicate'];
    const rows = keys.map((statusCategory, i) => row(i + 1, { statusCategory, status: closed.includes(statusCategory) ? 'done' : 'planned' }));
    const statuses = (useStatuses) => groupGithubIssues(rows, [], 'milestone', { useStatuses })[0].cards.map(card => card.status);
    // The import knows planned, in progress and done. A backlog issue is planned, as in the Linear import.
    assert.deepEqual(statuses(true), ['planned', 'planned', 'in-progress', 'done', 'done', 'done', 'planned']);
    assert.deepEqual(statuses(false), ['planned', 'planned', 'planned', 'done', 'done', 'done', 'planned']);
  });

  test('by parent issue, sub-issues several levels deep all go under the top parent issue', () => {
    const rows = [
      row(1, { summary: 'Checkout', hasChildren: true }),
      row(2, { summary: 'Payments', hasChildren: true, parentNumber: 1 }),
      row(3, { summary: 'Pay by card', parentNumber: 2 }),
      row(4, { summary: 'Receipt', parentNumber: 1 }),
    ];
    assert.deepEqual(view(groupGithubIssues(rows, [], 'parent')), [['#1', 'Checkout', ['#2', '#3', '#4']]]);
  });

  test('an issue whose sub-issues all sit in another repository is a plain card, not an empty group', () => {
    const rows = [row(1, { summary: 'Shared epic', hasChildren: true, milestoneNumber: 2 }), row(2, { milestoneNumber: 2 })];
    assert.deepEqual(view(groupGithubIssues(rows, milestones, 'milestone')), [['milestone-2', 'MVP', ['#1', '#2']]]);
    assert.deepEqual(view(groupGithubIssues(rows, milestones, 'parent')), [[null, 'No parent issue', ['#1', '#2']]]);
  });
});

describe('GitHub repository field', () => {
  test('owner/name is read from what people paste: the name, a link, or a clone address', () => {
    for (const input of ['acme/shop', ' acme/shop ', 'https://github.com/acme/shop', 'github.com/acme/shop/', 'https://github.com/acme/shop/issues/12',
      'https://github.com/acme/shop.git', 'git@github.com:acme/shop.git', 'https://www.github.com/acme/shop?tab=readme']) {
      assert.equal(githubRepository(input), 'acme/shop', input);
    }
    assert.equal(githubRepository('acme/shop.js'), 'acme/shop.js');
  });

  test('anything else gives no repository', () => {
    for (const input of ['', 'acme', 'https://gitlab.com/acme/shop', 'https://github.com/acme', 'acme/shop/extra', undefined]) {
      assert.equal(githubRepository(input), '', String(input));
    }
  });
});
