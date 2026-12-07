// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Counts how AI chats use the MCP server, with Umami Cloud, on storymaps.io only. A self-hosted
// copy, the dev server and the tests send nothing. An event is a name and, for a tool call, the ID
// of the story map or project it was for: no content and no address of the chat. The ID goes as
// the page (/mcp/<map> or /mcp/p/<project>) for filters, and as a property for the Properties
// tab. A connect, and a call that names neither, has the page /mcp. The browser side of the
// analytics is src/features/analytics.js.

import { WEBSITE_ID, LIVE_HOSTNAME } from '../../src/features/analytics.js';

const SEND_TO = 'https://gateway.umami.is/api/send';
// Umami drops anything it takes for a bot, so this reads as a browser would
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) Storymaps.io/1.0 MCP';
// One busy chat can make hundreds of calls, and Umami counts every event against the month
const DAILY_CAP = 2000;
// A chat names itself, so the names are not ours to trust: this many different ones in a day,
// and the rest count as other
const CLIENT_NAMES_A_DAY = 20;

// The page and the property of an event, from the story map or project a call was for
export const eventPlace = ({ map, project } = {}) => {
  if (map) return { url: `/mcp/${map}`, data: { map } };
  if (project) return { url: `/mcp/p/${project}`, data: { project } };
  return { url: '/mcp' };
};

const post = (name, where) => {
  fetch(SEND_TO, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({ type: 'event', payload: { website: WEBSITE_ID, hostname: LIVE_HOSTNAME, name, ...eventPlace(where) } }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
};

// The name a chat app gives for itself, cut down to what an event name can hold
export const clientSlug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

export const createMcpAnalytics = ({ send = post, now = Date.now, dailyCap = DAILY_CAP } = {}) => {
  let day = '';
  let sent = 0;
  let clients = new Set();
  // Sends nothing off storymaps.io or once the day's cap is reached. Never waits and never throws,
  // so the chat gets its answer whatever happens here.
  const track = (host, name, where) => {
    if (String(host || '').split(':')[0] !== LIVE_HOSTNAME) return false;
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) { day = today; sent = 0; clients = new Set(); }
    if (sent >= dailyCap) return false;
    sent++;
    try { send(name, where); } catch { /* counting is never worth an error */ }
    return true;
  };
  return {
    // A chat connecting, and which chat app it says it is
    connect(host, clientName) {
      if (!track(host, 'mcp-connect')) return;
      let slug = clientSlug(clientName) || 'unnamed';
      if (!clients.has(slug) && clients.size >= CLIENT_NAMES_A_DAY) slug = 'other';
      clients.add(slug);
      track(host, `mcp-connect-${slug}`);
    },
    // A tool call: by the name of the tool when it worked, as one count when it was refused,
    // with the story map or project it was for
    call(host, tool, ok, where) {
      track(host, ok ? `mcp-${tool}` : 'mcp-refused', where);
    },
  };
};

export const mcpAnalytics = createMcpAnalytics();
