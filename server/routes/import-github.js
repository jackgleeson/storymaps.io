import { sendSSE } from '../http-helpers.js';
import { githubTarget, githubGraphql } from '../github.js';

const MAX_ISSUES = 10_000;

// GitHub has two states. Open issues are planned; closed ones are done, whether they were
// completed, not planned or a duplicate, as Linear's canceled issues are.
const statusFromState = (state) => (state === 'CLOSED' ? 'done' : 'planned');

// The repository's issues, 100 at a time, oldest first. Pull requests are not in this list.
const ISSUES_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner url hasIssuesEnabled
    issues(first: 100, after: $after, states: [OPEN, CLOSED], orderBy: { field: CREATED_AT, direction: ASC }) {
      totalCount
      nodes {
        number title body url state
        status { name category { key } }
        labels(first: 100) { nodes { name } }
        milestone { number title url }
        parent { number repository { nameWithOwner } }
        subIssuesSummary { total }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export default function register(ctx) {
  const { route } = ctx;
  route('POST', '/api/import/github', async (req, res, params, body) => {
    if (ctx.isProxyRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Rate limit exceeded. Try again in a minute.' }));
      return;
    }
    const target = githubTarget(body);
    if (target.error) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: target.error }));
      return;
    }
    const { owner, name, headers } = target;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });

    // Phase 1 and 2: find the repository, then page through its issues
    sendSSE(res, 'progress', { phase: 'repository' });
    const found = [];
    let repository = null;
    let after = null;
    try {
      do {
        if (res.destroyed) break;
        const data = await githubGraphql(ISSUES_QUERY, { owner, name, after }, headers);
        repository = data.repository;
        if (!repository) throw new Error('Repository not found, or the token cannot see it.');
        if (!repository.hasIssuesEnabled) throw new Error('Issues are turned off in this repository.');
        const page = repository.issues;
        found.push(...(page.nodes || []));
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
        sendSSE(res, 'progress', { phase: 'issues', fetched: found.length, total: page.totalCount });
      } while (after && found.length < MAX_ISSUES);
    } catch (e) {
      sendSSE(res, 'error', { phase: repository ? 'issues' : 'repository', error: e.message });
      res.end();
      return;
    }

    // Phase 3: one plain list. The app groups the issues by milestone or by parent issue.
    const fullName = repository.nameWithOwner;
    const issues = found.slice(0, MAX_ISSUES).map(issue => {
      // A parent issue can sit in another repository, where its number means another issue
      const parent = issue.parent && issue.parent.repository?.nameWithOwner === fullName ? issue.parent.number : undefined;
      return {
        number: issue.number,
        identifier: `#${issue.number}`,
        summary: issue.title,
        description: issue.body || undefined,
        url: issue.url,
        status: statusFromState(issue.state),
        // Backlog, planned, started, completed, not_planned or duplicate. Only repositories with
        // issue statuses have one; the app chooses between this and open or closed.
        statusCategory: issue.status?.category?.key?.toLowerCase(),
        labels: (issue.labels?.nodes || []).map(l => l.name),
        parentNumber: parent,
        hasChildren: (issue.subIssuesSummary?.total || 0) > 0,
        milestoneNumber: issue.milestone?.number,
      };
    });

    // Each milestone once, in the order the issues first name it
    const milestones = [];
    const seen = new Set();
    for (const { milestone } of found) {
      if (milestone && !seen.has(milestone.number)) {
        seen.add(milestone.number);
        milestones.push({ number: milestone.number, title: milestone.title, url: milestone.url });
      }
    }

    sendSSE(res, 'done', { repository: fullName, url: repository.url, issues, milestones, issueCount: issues.length });
    res.end();
  });
}
