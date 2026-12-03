import { describe, test, beforeEach, afterEach, mock } from 'node:test';
import { strict as assert } from 'node:assert';

delete process.env.DISABLE_SSRF_CHECK;

const { fakeHttps } = await import('./fake-https.js');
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

  test('with a repository, the check also says when the token cannot change its issues', async () => {
    respond = (req) => (req.path === '/user' ? [200, { login: 'alex-example' }]
      : req.path === '/repos/acme/shop' ? [200, { full_name: 'acme/shop', has_issues: true, permissions: { push: false, triage: false } }] : [404, {}]);
    const { status, json } = await call('/api/export/github/verify', creds);
    assert.equal(status, 200);
    assert.deepEqual(json, { ok: true, name: 'alex-example', warning: 'This token can read acme/shop but cannot add labels or close issues there.' });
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
