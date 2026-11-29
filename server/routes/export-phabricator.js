import { validateExternalUrl, curlPost } from '../http-helpers.js';
import { markdownToRemarkup } from '../../src/transfer/markup.js';
import { cleanIssues, invalidIssues, createEach } from '../export-issues.js';

export default function register(ctx) {
  const { route } = ctx;
  route('POST', '/api/export/phabricator/verify', async (req, res, params, body) => {
    if (ctx.isProxyRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded. Try again in a minute.' }));
      return;
    }
    const { instanceUrl, token } = body;
    if (!instanceUrl || !token) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Missing required fields: instanceUrl, token' }));
      return;
    }
    const origin = validateExternalUrl(instanceUrl);
    if (!origin) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid instance URL. Must be HTTPS and a public host.' }));
      return;
    }
    try {
      const params = new URLSearchParams();
      params.set('api.token', token);
      const data = await curlPost(`${origin}/api/user.whoami`, params, 10_000);
      if (data.error_code) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: data.error_info || 'Authentication failed' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, userName: data.result?.userName || data.result?.realName || 'Unknown' }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: `Connection failed: ${e.message}` }));
    }
  });

  route('POST', '/api/export/phabricator', async (req, res, params, body) => {
    if (ctx.isProxyRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded. Try again in a minute.' }));
      return;
    }
    const { instanceUrl, token: phabToken, tags, parent } = body;
    if (!instanceUrl || !phabToken) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing required fields: instanceUrl, token' }));
      return;
    }
    const issues = cleanIssues(body.issues);
    if (!issues) return invalidIssues(res);
    const origin = validateExternalUrl(instanceUrl);
    if (!origin) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid instance URL. Must be HTTPS and a public host.' }));
      return;
    }
    // An optional parent task, T123: every task is made as a subtask of it. Phabricator wants the
    // internal ID of the parent, so it is looked up first, which also stops the export before any
    // task is made when the parent can't be found.
    let parentPhid = null;
    if (parent != null && parent !== '') {
      const number = /^T?(\d{1,12})$/i.exec(String(parent).trim())?.[1];
      const fail = (status, error) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error }));
      };
      if (!number) return fail(400, 'The parent task must be a task ID, such as T123.');
      try {
        const search = new URLSearchParams();
        search.set('api.token', phabToken);
        search.set('constraints[ids][0]', number);
        const found = await curlPost(`${origin}/api/maniphest.search`, search, 10_000);
        if (found.error_code) return fail(502, found.error_info || found.error_code);
        parentPhid = found.result?.data?.[0]?.phid || null;
      } catch (e) {
        return fail(502, `Connection failed: ${e.message}`);
      }
      if (!parentPhid) return fail(404, `Parent task T${number} was not found. No tasks were made.`);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    const apiUrl = `${origin}/api/maniphest.edit`;
    const phabStatus = { none: 'open', planned: 'open', 'in-progress': 'progress', blocked: 'stalled', done: 'resolved' };
    // Phabricator tags are projects that must already exist, so only the ones typed into the
    // export window are added. The slice and the step are lines in the description.
    const userTags = Array.isArray(tags) ? tags.filter(t => typeof t === 'string' && t).slice(0, 50) : [];
    await createEach(res, issues, async (issue) => {
      const txn = new URLSearchParams();
      txn.set('api.token', phabToken);
      let i = 0;
      if (parentPhid) {
        txn.set(`transactions[${i}][type]`, 'parent');
        txn.set(`transactions[${i++}][value]`, parentPhid);
      }
      txn.set(`transactions[${i}][type]`, 'title');
      txn.set(`transactions[${i++}][value]`, issue.title);
      txn.set(`transactions[${i}][type]`, 'description');
      txn.set(`transactions[${i++}][value]`, markdownToRemarkup(issue.description));
      txn.set(`transactions[${i}][type]`, 'status');
      txn.set(`transactions[${i++}][value]`, phabStatus[issue.status]);
      if (userTags.length) {
        txn.set(`transactions[${i}][type]`, 'projects.add');
        userTags.forEach((tag, j) => txn.set(`transactions[${i}][value][${j}]`, tag));
      }
      const data = await curlPost(apiUrl, txn);
      if (data.error_code) throw new Error(data.error_info || data.error_code);
      return { id: `T${data.result.object.id}` };
    });
  });
}
