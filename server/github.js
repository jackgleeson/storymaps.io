// Shared by the GitHub import and export routes. Every call goes to api.github.com, for the
// repository typed in, with a personal access token.

import { fetchWithTimeout } from './http-helpers.js';

const API = 'https://api.github.com';
// GitHub's own rules for user and organization names, and for repository names
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

// GitHub asks for at least one second between calls that change something, to stay under its
// secondary rate limit. A rate limit answer that asks for a wait of up to a minute is waited
// out once. The tests set the times to 0.
export const timing = { writePause: 1000, second: 1000, retryLimit: 60 };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const AUTH_FAILED = 'Authentication failed. Check the token, and that it can read and write issues in this repository.';
const NOT_FOUND = 'Repository not found, or the token cannot see it.';
const RATE_LIMITED = 'GitHub rate limit reached. Try again in a few minutes.';

// Check what was typed in and work out the sign-in headers. The repository is owner/name.
// Returns { error } when something is missing or can't be a real repository.
export const githubTarget = ({ repository, token } = {}, { needsRepository = true } = {}) => {
  if (!token || typeof token !== 'string') return { error: 'Missing required field: token' };
  if (token.length > 256) return { error: 'Token too long.' };
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Storymaps.io',
  };
  if (!needsRepository && !repository) return { headers };
  if (!repository || typeof repository !== 'string') return { error: 'Missing required fields: repository, token' };
  const [owner, name, ...rest] = repository.trim().split('/');
  if (rest.length || !OWNER.test(owner || '') || !REPO.test(name || '') || name === '.' || name === '..') {
    return { error: 'Invalid repository. Use owner/name, as in github.com/owner/name.' };
  }
  return { owner, name, repository: `${owner}/${name}`, base: `${API}/repos/${owner}/${name}`, headers };
};

// Seconds to wait before calling again after a rate limit answer, or null when it isn't one
const retryAfter = (r, data) => {
  if (r.status !== 403 && r.status !== 429) return null;
  const after = Number(r.headers.get('retry-after'));
  if (after > 0) return after;
  if (r.headers.get('x-ratelimit-remaining') === '0') {
    return Math.max(1, Number(r.headers.get('x-ratelimit-reset')) - Math.floor(Date.now() / 1000));
  }
  return /rate limit/i.test(data?.message || '') ? 60 : null;
};

// One call to the REST API. Returns the JSON GitHub sends, or throws with a message to show.
export const githubFetch = async (url, headers, { method = 'GET', body } = {}, ms = 30_000) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetchWithTimeout(url.startsWith('https://') ? url : API + url, {
      method,
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }, ms);
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    const wait = retryAfter(r, data);
    if (wait !== null) {
      if (attempt === 0 && wait <= timing.retryLimit) {
        await sleep(wait * timing.second);
        continue;
      }
      throw new Error(RATE_LIMITED);
    }
    if (r.status === 401) throw new Error(AUTH_FAILED);
    if (r.status === 404) throw new Error(NOT_FOUND);
    if (r.status === 410) throw new Error('Issues are turned off in this repository.');
    if (r.status >= 400) {
      const detail = data?.errors?.[0]?.message || data?.errors?.[0]?.code;
      if (data?.message) throw new Error(detail ? `${data.message}: ${detail}` : data.message);
      throw new Error(r.status === 403 ? AUTH_FAILED : `HTTP ${r.status}`);
    }
    if (data === null) throw new Error(`HTTP ${r.status} - GitHub did not send JSON`);
    return data;
  }
};

// One call to the GraphQL API. Returns the data, or throws with the first error GitHub names.
export const githubGraphql = async (query, variables, headers) => {
  const data = await githubFetch('/graphql', headers, { method: 'POST', body: { query, variables } });
  if (data.errors?.length) {
    if (data.errors[0].type === 'NOT_FOUND') throw new Error(NOT_FOUND);
    throw new Error(data.errors[0].message);
  }
  return data.data;
};

// Calls that change something wait a moment after the one before
export const writer = (headers) => {
  let last = 0;
  return async (url, options) => {
    const wait = last + timing.writePause - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await githubFetch(url, headers, options);
    } finally {
      last = Date.now();
    }
  };
};
