import { sendSSE } from '../http-helpers.js';
import { cleanIssues, invalidIssues, createEach, errorText, uniqueLabels } from '../export-issues.js';
import { githubTarget, githubFetch, writer } from '../github.js';

// GitHub allows about 500 new issues, labels and closes an hour from one account. An export of
// 200 cards stays near that, with a close for each done card.
export const MAX_GITHUB_ISSUES = 200;
const RATE_LIMITED = 'GitHub rate limit reached. Try again in a few minutes.';

// The status a new issue starts in, for repositories with issue statuses. GitHub ignores it in
// the others. A new issue can't start as Done, and GitHub has no Blocked status.
const GITHUB_STATUS = { none: 'Backlog', planned: 'Todo', 'in-progress': 'In progress', blocked: 'Todo' };

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

export default function register(ctx) {
  const { route } = ctx;

  // Check the token. With a repository, check too that issues are on, and, for an export, that
  // the account can change them. GitHub reports the role of the account, not what the token may do.
  route('POST', '/api/export/github/verify', async (req, res, params, body) => {
    if (ctx.isProxyRateLimited(req)) return json(res, 429, { error: 'Rate limit exceeded. Try again in a minute.' });
    const target = githubTarget(body, { needsRepository: false });
    if (target.error) return json(res, 400, { ok: false, error: target.error });
    try {
      const user = await githubFetch('/user', target.headers, {}, 10_000);
      const answer = { ok: true, name: user.login || 'Unknown' };
      if (target.base) {
        const repo = await githubFetch(target.base, target.headers, {}, 10_000);
        if (!repo.has_issues) answer.warning = `Issues are turned off in ${target.repository}.`;
        // GitHub sets labels on a new issue only for accounts with push access, and drops them silently otherwise
        else if (body.forImport !== true && repo.permissions && !repo.permissions.push) {
          answer.warning = `Your account cannot add labels in ${target.repository}, so GitHub drops them from new issues.`;
        }
      }
      json(res, 200, answer);
    } catch (e) {
      json(res, /^Authentication failed/.test(e.message) ? 401 : 502, { ok: false, error: e.message });
    }
  });

  route('POST', '/api/export/github', async (req, res, params, body) => {
    if (ctx.isProxyRateLimited(req)) return json(res, 429, { error: 'Rate limit exceeded. Try again in a minute.' });
    const target = githubTarget(body);
    if (target.error) return json(res, 400, { error: target.error });
    const issues = cleanIssues(body.issues);
    if (!issues) return invalidIssues(res);
    if (issues.length > MAX_GITHUB_ISSUES) {
      return json(res, 400, { error: `GitHub takes up to ${MAX_GITHUB_ISSUES} issues in one export. Export a slice at a time.` });
    }
    const { base, headers } = target;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    const stop = (error) => {
      sendSSE(res, 'done', { created: 0, failed: 0, error: errorText(error) });
      res.end();
    };
    const write = writer(headers);

    // Labels: GitHub matches a label name whatever its case, so use the name it already has
    const labelNames = new Map();
    try {
      const repo = await githubFetch(base, headers);
      if (!repo.has_issues) throw new Error('Issues are turned off in this repository.');
      for (let page = 1; page <= 10; page++) {
        const labels = await githubFetch(`${base}/labels?per_page=100&page=${page}`, headers);
        for (const label of labels) labelNames.set(label.name.toLowerCase(), label.name);
        if (labels.length < 100) break;
      }
    } catch (e) {
      return stop(e.message);
    }

    // Make the labels the repository lacks. One that can't be made is left off its issues.
    // Each missing label once, whatever its case, spelled as it first appears
    const missing = new Map();
    for (const name of uniqueLabels(issues)) {
      const key = name.toLowerCase();
      if (!labelNames.has(key) && !missing.has(key)) missing.set(key, name);
    }
    if (missing.size) {
      sendSSE(res, 'progress', { type: 'labels', status: 'creating', count: missing.size });
      for (const name of missing.values()) {
        try {
          const label = await write(`${base}/labels`, { method: 'POST', body: { name } });
          labelNames.set(name.toLowerCase(), label.name || name);
        } catch { /* left off */ }
      }
    }

    // After a rate limit answer, more calls only fail. The cards left are skipped.
    let limited = false;
    await createEach(res, issues, async (issue) => {
      if (limited) throw new Error('Skipped: GitHub rate limit reached.');
      const input = { title: issue.title };
      if (issue.description) input.body = issue.description;
      const labels = [...new Set(issue.labels.map(name => labelNames.get(name.toLowerCase())).filter(Boolean))];
      if (labels.length) input.labels = labels;
      if (body.useStatuses === true && GITHUB_STATUS[issue.status]) input.status = GITHUB_STATUS[issue.status];
      const created = await write(`${base}/issues`, { method: 'POST', body: input }).catch((e) => {
        if (e.message === RATE_LIMITED) limited = true;
        throw e;
      });
      const result = { key: `#${created.number}`, url: created.html_url };
      const leftOff = new Set(issue.labels.map(name => name.toLowerCase()).filter(name => !labelNames.has(name))).size;
      if (leftOff) result.note = `${leftOff} label${leftOff === 1 ? '' : 's'} left off`;
      // GitHub makes every new issue open. Done cards are closed after.
      if (issue.status === 'done') {
        try {
          await write(`${base}/issues/${created.number}`, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } });
        } catch (e) {
          if (e.message === RATE_LIMITED) limited = true;
          result.note = [result.note, `left open: ${errorText(e.message)}`].filter(Boolean).join(', ');
        }
      }
      return result;
    });
  });
}
