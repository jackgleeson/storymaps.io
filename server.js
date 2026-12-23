// Storymaps.io — AGPL-3.0 — see LICENCE for details
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';
import Database from 'better-sqlite3';

// Use createRequire to get the same CJS Yjs instance as y-websocket/bin/utils.cjs
// (avoids dual-instance issues when mixing ESM import with CJS require)
const _require = createRequire(import.meta.url);
// The version in package.json, which the MCP server reports as its own
const APP_VERSION = _require('./package.json').version;
const Y = _require('yjs');
const syncProtocol = _require('y-protocols/sync');
const encoding = _require('lib0/encoding');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = process.env.PORT || 8080;

// Shared utilities
import { DATA_DIR, LOCK_FILE, BACKUPS_DIR, getBackupFile, ensureDataDir, readJson, updateJson, generateCardId } from './server/data.js';
import { isRateLimited, isProxyRateLimited, isBackupRateLimited, isCreateRateLimited, reservePasswordAttempt, refundPasswordAttempt, mcpLimits } from './server/rate-limit.js';
import { sanitizeFilename } from './server/http-helpers.js';
import { serializeDoc, contentEtag, loadAndSerialize, appendLogEntry, diffPush, writeDocFromJson, countCards } from './server/serialization.js';
import { badValuesLine } from './server/bad-values.js';
import { createRouter } from './server/router.js';
import { createProjects } from './server/projects.js';
import { isOriginAllowed, isCliApi, parseBody } from './server/middleware.js';
import { answerBody, placeLabel, MAX_BATCH } from './server/mcp/protocol.js';
import { limitSaid } from './server/mcp/tools.js';
import { mcpAnalytics } from './server/mcp/analytics.js';
import { readLog, readIds, logToMap, writeMap, createMap } from './server/map-write.js';
import { watchLoads } from './server/open-docs.js';
import { makeBackup } from './server/routes/backups.js';

// Shared client modules: pure transform functions used by both server (format URLs,
// YAML body parsing) and client (import/export UI). Safe to share in this monolith
// since both sides run in Node.js/browser with identical logic.
import { jsonToYamlObj, dumpYaml } from './src/transfer/yaml.js';
import { withProject } from './src/core/project-links.js';
import { exportToCsv } from './src/transfer/csv.js';

// Set YPERSISTENCE *before* importing y-websocket utils, which reads it at load time
process.env.YPERSISTENCE = DATA_DIR;
const { setupWSConnection, docs, getPersistence } = await import('y-websocket/bin/utils');
// So a map that is being opened is not read before its content has loaded
watchLoads(getPersistence());

// =============================================================================
// SQLite Map Index
// =============================================================================

const DB_FILE = join(DATA_DIR, 'maps.db');
await ensureDataDir();
const sqlite = new Database(DB_FILE);
sqlite.pragma('journal_mode = WAL');
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS maps (
    id TEXT PRIMARY KEY,
    name TEXT,
    created_at TEXT,
    updated_at TEXT
  )
`);

// Total edits per map = activity-log entries, counted from when this column was added.
// The date counting started is kept so older maps can show "since <date>".
sqlite.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
if (!sqlite.prepare('PRAGMA table_info(maps)').all().some(c => c.name === 'edit_count')) {
  sqlite.exec('ALTER TABLE maps ADD COLUMN edit_count INTEGER NOT NULL DEFAULT 0');
  sqlite.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('edit_count_since', ?)").run(new Date().toISOString());
}
const editCountSince = sqlite.prepare("SELECT value FROM meta WHERE key = 'edit_count_since'").get()?.value || null;

const stmtInsert = sqlite.prepare(
  'INSERT OR IGNORE INTO maps (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
);
const stmtUpdate = sqlite.prepare(
  'UPDATE maps SET name = ?, updated_at = ?, edit_count = edit_count + ? WHERE id = ?'
);
const stmtExists = sqlite.prepare('SELECT 1 FROM maps WHERE id = ?');

// IDs of maps deleted with server/admin/delete-map.js. A deleted map leaves no data behind, so
// without this an old copy pushed from the CLI, or a tab still open on it, would bring it back
// at its old link.
sqlite.exec('CREATE TABLE IF NOT EXISTS deleted_maps (id TEXT PRIMARY KEY, deleted_at TEXT)');
const stmtDeleted = sqlite.prepare('SELECT 1 FROM deleted_maps WHERE id = ?');
const isDeletedMap = (id) => !!stmtDeleted.get(id);
const stmtMeta = sqlite.prepare('SELECT created_at, updated_at, edit_count FROM maps WHERE id = ?');
// The "story maps created" count on the home page: every map with a row in the index
const stmtCount = sqlite.prepare('SELECT count(*) AS n FROM maps');

// Map and project IDs: 8 lower-case letters and digits
const randomId = () => {
  const num = Array.from(randomBytes(6)).reduce((acc, b) => acc * 256n + BigInt(b), 0n);
  return num.toString(36).slice(-8).padStart(8, '0');
};

// Projects: maps grouped as tabs, kept in their own tables next to the map index
const projects = createProjects(sqlite, { generateId: randomId });

const generateUniqueMapId = () => {
  for (let i = 0; i < 10; i++) {
    const id = randomId();
    if (!stmtExists.get(id) && !isDeletedMap(id)) return id;
  }
  throw new Error('Failed to generate unique ID');
};

// =============================================================================
// Route Context + Registration
// =============================================================================

const { route, matchRoute } = createRouter();

// The locks, kept in memory so the WebSocket can check each live edit against them at once.
// Every change to the lock file goes through ctx.updateJson, which keeps this copy in step.
let locks = await readJson(LOCK_FILE, {});
const updateJsonKeepingLocks = async (filePath, fallback, fn) => {
  const saved = await updateJson(filePath, fallback, fn);
  if (filePath === LOCK_FILE) {
    const before = locks;
    locks = saved;
    // Edits made while a map was locked were dropped, so once anyone can edit it again, ask the
    // open connections for what the server doesn't have
    for (const mapId of Object.keys(before)) {
      if (before[mapId]?.isLocked && !locks[mapId]?.isLocked) docs.get(mapId)?.conns.forEach((_, conn) => askForMissingEdits(docs.get(mapId), conn));
    }
  }
  return saved;
};

// Send a sync step 1: the connection answers with every edit the server's copy doesn't have
const askForMissingEdits = (doc, conn) => {
  if (!doc || conn.readyState !== conn.OPEN) return;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, doc);
  conn.send(encoding.toUint8Array(encoder));
};

const ctx = {
  route,
  Y, docs, getPersistence,
  stmtInsert, stmtUpdate, stmtExists, stmtMeta, editCountSince, projects, isDeletedMap,
  getPendingEdits: (mapId) => pendingEdits.get(mapId) || 0,
  readJson, updateJson: updateJsonKeepingLocks, DATA_DIR, LOCK_FILE, getBackupFile,
  countMaps: () => stmtCount.get().n,
  serializeDoc, contentEtag, appendLogEntry, diffPush, writeDocFromJson, countCards,
  isRateLimited, isProxyRateLimited, isBackupRateLimited, isCreateRateLimited, reservePasswordAttempt, refundPasswordAttempt, mcpLimits, mcpAnalytics,
  generateUniqueMapId, generateCardId,
  loadAndSerialize: (mapId, host) => loadAndSerialize(mapId, host, { Y, docs, getPersistence, readJson, LOCK_FILE, getBackupFile }),
  readLog: (mapId) => readLog(ctx, mapId),
  writeMap: (mapId, body, options) => writeMap(ctx, mapId, body, options),
  createMap: (body, options) => createMap(ctx, body, options),
  makeBackup: (mapId, host, note, options) => makeBackup(ctx, mapId, host, note, options),
  readIds: (mapId) => readIds(ctx, mapId),
  logToMap: (mapId, text, src) => logToMap(ctx, mapId, text, src),
};

// Register all route modules
import registerStats from './server/routes/stats.js';
import registerLocks from './server/routes/locks.js';
import registerBackups from './server/routes/backups.js';
import registerProjects from './server/routes/projects.js';
import registerMaps from './server/routes/maps.js';
import registerExportJira from './server/routes/export-jira.js';
import registerExportPhabricator from './server/routes/export-phabricator.js';
import registerExportAsana from './server/routes/export-asana.js';
import registerExportLinear from './server/routes/export-linear.js';
import registerExportAzureDevops from './server/routes/export-azure-devops.js';
import registerImportJira from './server/routes/import-jira.js';
import registerImportAsana from './server/routes/import-asana.js';
import registerImportLinear from './server/routes/import-linear.js';
import registerImportAzureDevops from './server/routes/import-azure-devops.js';
import registerImportPhabricator from './server/routes/import-phabricator.js';

// Static routes before parameterized ones
registerStats(ctx);
registerMaps(ctx);    // /api/maps/new-id must register before /api/maps/:id
registerLocks(ctx);
registerBackups(ctx);
registerProjects(ctx);
// Imports and exports through the APIs of Jira, Asana, Phabricator, Linear and Azure DevOps make this server
// call addresses that people type in. IMPORT_EXPORT_ENABLED=false turns them off, and the app
// hides them. Imports and exports of files still work.
const IMPORT_EXPORT_ENABLED = process.env.IMPORT_EXPORT_ENABLED !== 'false';
// The MCP server lets AI chats read and change story maps at /mcp. It is off unless
// MCP_ENABLED=true: the address then answers 404 and no tool can be called. Nothing else on the
// site changes either way.
const MCP_ENABLED = process.env.MCP_ENABLED === 'true';
if (IMPORT_EXPORT_ENABLED) {
  registerExportJira(ctx);
  registerExportPhabricator(ctx);
  registerExportAsana(ctx);
  registerExportLinear(ctx);
  registerExportAzureDevops(ctx);
  registerImportJira(ctx);
  registerImportAsana(ctx);
  registerImportLinear(ctx);
  registerImportAzureDevops(ctx);
  registerImportPhabricator(ctx);
}

// =============================================================================
// Static File Config
// =============================================================================

const PUBLIC_DIR = join(__dirname, 'public');
const SRC_DIR = join(__dirname, 'src');
const STATIC_DIRS = [PUBLIC_DIR, SRC_DIR];

// Site pages served from public/docs/ and public/learn/. None of these can clash with a map ID, which is always 8 characters.
const PAGE_ROUTES = {
  '/docs': '/docs/index.html',
  '/learn': '/learn/index.html',
  '/developers': '/developers.html',
  '/build-with-ai': '/build-with-ai.html',
};

// Docs pages that were renamed, old address to new, written by the docs build. The old address
// sends people on to the new one, so links and search results from before the rename still arrive.
const MOVED_PAGES = await readFile(join(PUBLIC_DIR, 'docs', 'moved.json'), 'utf-8').then(JSON.parse).catch(() => ({}));

// Text files say they're UTF-8, so a stylesheet's ✓ or › never shows as "âœ“"
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.yaml': 'text/yaml',
  '.csv': 'text/csv',
};

// Extensions worth gzipping (text-based formats)
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.xml', '.txt']);

// In-memory static file cache: path -> { etag, raw, gzipped, contentType, cacheControl }
const fileCache = new Map();

// A file is only served at its plain path. Spellings like /a/./b or /a//b reach the same file,
// and each would fill the cache with another copy of it.
const isPlainPath = (path) => !path.slice(1).split('/').some(part => part === '' || part === '.' || part === '..');

// A map ID, as randomId makes them
const MAP_ID = /^[a-z0-9]{8}$/;

// Cache strategy: short cache for code (CDN/browser + ETag revalidation), long cache for assets
const cacheHeader = (ext) => {
  if (['.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2'].includes(ext)) {
    return 'public, max-age=86400'; // Images/fonts: 1 day
  }
  return 'public, max-age=10, must-revalidate'; // HTML/JS/CSS: 10s cache, then ETag revalidation
};

// =============================================================================
// HTTP Server
// =============================================================================

const server = createServer(async (req, res) => {
  try {
  const reqPath = req.url.split('?')[0];

  // The MCP server, for AI chats. One address takes every message as a POST; it opens no streams,
  // so a GET is refused. A chat's provider calls it from its own servers and sends no Origin. A
  // browser always sends one, so a request from another site is refused, as on the API routes.
  if (reqPath === '/mcp') {
    if (!MCP_ENABLED) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'The MCP server is turned off on this site' } }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Allow': 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } }));
      return;
    }
    const mcpError = (status, message) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }));
    };
    if (req.headers.origin && !isOriginAllowed(req.headers.origin)) return mcpError(403, 'Forbidden');
    const overLimit = mcpLimits.request(req);
    if (overLimit) return mcpError(429, limitSaid(overLimit));
    const body = await parseBody(req);
    if (body === null && req.destroyed) return;
    if (body?.parseError) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    // Each message in a list counts against the rate limit, as it would sent on its own
    if (Array.isArray(body)) {
      for (let i = 1; i < Math.min(body.length, MAX_BATCH); i++) {
        const over = mcpLimits.request(req);
        if (over) return mcpError(429, limitSaid(over));
      }
    }
    const site = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    // The story maps and projects the tool calls named or made. Every call is a POST to the same
    // address with the ID in its body, which an access log never holds, so the IDs go out in a
    // header of the answer, where the access log of the reverse proxy records them. The tools
    // that were called go the same way, one name for each call.
    const places = new Set();
    const called = [];
    const answer = await answerBody(ctx, body, { host: req.headers.host, site, version: APP_VERSION, req, called: (name) => called.push(name), seen: (place) => places.add(placeLabel(place)) });
    if (!answer) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(called.length ? { 'X-Mcp-Tool': called.join(',') } : {}), ...(places.size ? { 'X-Story-Map': [...places].join(',') } : {}) });
    res.end(JSON.stringify(answer));
    return;
  }

  // API routes
  if (reqPath.startsWith('/api/')) {
    const matched = matchRoute(req.method, reqPath);
    if (!matched) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    // Check origin for write requests. The CLI sends no Origin, so its routes take a request
    // without one (they are rate limited instead). A browser always sends one, so a request from
    // another site is refused on every route, and can't use its visitors to get round the limits.
    const origin = req.headers.origin;
    if (['POST', 'PUT', 'DELETE'].includes(req.method) && (origin ? !isOriginAllowed(origin) : !isCliApi(reqPath, req.method))) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return;
    }

    // Parse body for write methods
    let body = null;
    if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
      body = await parseBody(req);
      if (body === null && req.destroyed) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request body too large' }));
        return;
      }
      if (body?.validationErrors) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'YAML validation failed', errors: body.validationErrors, warnings: body.validationWarnings || [] }));
        return;
      }
      if (body?.parseError) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }
    }

    await matched.handler(req, res, matched.params, body);
    return;
  }

  // Redirect /favicon.ico -> /favicon.svg (browsers request .ico for non-HTML pages)
  if (reqPath === '/favicon.ico') {
    res.writeHead(302, { 'Location': '/favicon.svg' });
    res.end();
    return;
  }

  // A docs page that was renamed: on to its new address, keeping anything after a ?
  const movedTo = MOVED_PAGES[reqPath.replace(/\/+$/, '').replace(/\.html$/, '')];
  if (movedTo) {
    res.writeHead(301, { 'Location': movedTo + req.url.slice(reqPath.length) });
    res.end();
    return;
  }

  // Each docs and course page has one address, so search engines don't split it across several:
  // no trailing slash, no .html, and a course goes to its first lesson. /learn/cli is the list of
  // CLI courses, not a course.
  if (/^\/(docs|learn)(\/[a-z0-9-]+)*(\.html|\/+)?$/.test(reqPath)) {
    const clean = reqPath.replace(/\/+$/, '').replace(/\.html$/, '').replace(/\/index$/, '');
    const address = /^\/learn\/[a-z0-9-]+$/.test(clean) && clean !== '/learn/cli' ? `${clean}/1` : clean;
    if (address !== reqPath) {
      res.writeHead(301, { 'Location': address + req.url.slice(reqPath.length) });
      res.end();
      return;
    }
  }

  // The developers and Build with AI pages have one address each too, the page for each app builder included
  const sitePage = reqPath.match(/^(\/developers|\/build-with-ai(?:\/[a-z0-9-]+)?)(\.html|\/+)$/);
  if (sitePage) {
    res.writeHead(301, { 'Location': sitePage[1] + req.url.slice(reqPath.length) });
    res.end();
    return;
  }

  // Static files - try cache first, then disk. Site pages get clean URLs (/docs -> docs/index.html).
  // Docs and course pages built from docs/ also get clean URLs: /docs/plan-slices ->
  // docs/plan-slices.html, /learn/first-map/1 -> learn/first-map/1.html
  const docsPage = /^\/(docs|learn|build-with-ai)(\/[a-z0-9-]+)+$/.test(reqPath) ? reqPath + '.html' : null;
  let relPath = reqPath === '/' ? '/index.html' : (PAGE_ROUTES[reqPath] || docsPage || reqPath);
  const ext = extname(relPath);

  // Resolve cache key: SPA fallback uses '/index.html'
  let cacheKey = relPath;
  let cached = fileCache.get(cacheKey);

  if (!cached) {
    // Try to read from disk (resolve + startsWith guard against path traversal)
    let content;
    for (const dir of isPlainPath(relPath) ? STATIC_DIRS : []) {
      // Strip leading / and matching dir prefix (e.g. /src/app.js -> app.js for SRC_DIR)
      let filePart = relPath.slice(1);
      const dirName = basename(dir);
      if (filePart.startsWith(dirName + '/')) filePart = filePart.slice(dirName.length + 1);
      const resolved = resolve(dir, filePart);
      if (!resolved.startsWith(dir + '/') && resolved !== dir) continue;
      try {
        content = await readFile(resolved);
        break;
      } catch {
        // Try next directory
      }
    }

    // Format extension: /:mapId.json, /:mapId.yaml, or /:mapId.csv, and the same at the end of a project
    // link (/p/:project/:mapId.yaml), so a map seen in a project can be fetched the same way
    // A project link names the project, so the map comes with a project key, and only if it's in
    // that project. A plain map link never says which projects a map is in.
    const projectFormat = reqPath.match(/^\/p\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\.(?:json|yaml|csv)$/);
    if (!content && (!reqPath.includes('/', 1) || projectFormat) && (ext === '.json' || ext === '.yaml' || ext === '.csv')) {
      const mapId = projectFormat ? projectFormat[2] : reqPath.slice(1, -ext.length);
      const projectId = projectFormat ? projectFormat[1] : null;
      if (MAP_ID.test(mapId) && (!projectId || projects.isMember(projectId, mapId))) {
        const loaded = await ctx.loadAndSerialize(mapId, req.headers.host);
        if (loaded) {
          // The map as it is now, without its backups: AI tools fetch these links, and old copies of
          // the map would only mislead them. Export in the app still brings the backups along.
          const { backups, ...plain } = loaded;
          const data = withProject(plain, projectId);
          const body = ext === '.csv'
            ? exportToCsv(data)
            : ext === '.yaml'
              ? dumpYaml(jsonToYamlObj(data))
              : JSON.stringify(data, null, 2);
          const ct = ext === '.csv' ? 'text/csv' : ext === '.yaml' ? 'text/yaml' : 'application/json';
          // robots.txt must leave these open, because AI tools that obey it fetch these links.
          // The header is what keeps them out of search results.
          const headers = { 'Content-Type': ct + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
          if (ext === '.csv') headers['Content-Disposition'] = `attachment; filename="${sanitizeFilename(data.name) + '.csv'}"`;
          res.writeHead(200, headers);
          res.end(body);
          return;
        }
      }
    }

    // SPA fallback: serve index.html for paths that can be a map ID (also /new and /tour), samples,
    // and project links: /p/<project id> and /p/<project id>/<map id>, with or without a slash on the end.
    // Anything else, like /.env or /wp-login.php from scanners, is a 404
    let isHtmlFallback = false;
    const isAppPath = /^\/[a-zA-Z0-9_-]{1,64}$/.test(reqPath)
      || /^\/sample\/[a-zA-Z0-9_-]+$/.test(reqPath)
      || /^\/p\/[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)?\/?$/.test(reqPath);
    if (!content && isAppPath) {
      cacheKey = '/index.html';
      cached = fileCache.get(cacheKey);
      if (!cached) {
        try {
          content = await readFile(join(PUBLIC_DIR, 'index.html'));
          isHtmlFallback = true;
        } catch {
          // Fall through to 404
        }
      }
    }

    // Tell the app when imports and exports through issue tracker APIs are turned off
    if (content && cacheKey === '/index.html' && !IMPORT_EXPORT_ENABLED) {
      content = Buffer.from(content.toString().replace('<html lang="en">', '<html lang="en" data-integrations="off">'));
    }

    // Build cache entry from disk content
    if (content && !cached) {
      const fileExt = isHtmlFallback ? '.html' : ext;
      const etag = `"${createHash('md5').update(content).digest('hex')}"`;
      cached = {
        etag,
        raw: content,
        gzipped: COMPRESSIBLE.has(fileExt) ? gzipSync(content) : null,
        contentType: isHtmlFallback ? MIME_TYPES['.html'] : (MIME_TYPES[ext] || 'application/octet-stream'),
        cacheControl: cacheHeader(fileExt),
      };
      fileCache.set(cacheKey, cached);
    }
  }

  if (cached) {
    // Story maps and projects are people's own work, reached by their link, so they stay out of
    // search results. The home page and the tour are the app pages meant to be found. The docs
    // search index is data for the search box, not a page to find.
    const unlisted = (cacheKey === '/index.html' && reqPath !== '/' && reqPath !== '/tour') || reqPath === '/docs/search.json';
    const robots = unlisted ? { 'X-Robots-Tag': 'noindex' } : {};

    if (req.headers['if-none-match'] === cached.etag) {
      res.writeHead(304, { 'Cache-Control': cached.cacheControl, ...robots });
      res.end();
      return;
    }

    const headers = {
      'Content-Type': cached.contentType,
      'Cache-Control': cached.cacheControl,
      'ETag': cached.etag,
      ...robots,
    };

    const acceptGzip = (req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptGzip && cached.gzipped) {
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(cached.gzipped);
    } else {
      res.writeHead(200, headers);
      res.end(cached.raw);
    }
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
  }
  } catch (err) {
    console.error('Request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    }
  }
});

// =============================================================================
// SQLite Update Tracking
// =============================================================================

// Debounce map for update writes (mapId -> timeout)
const updateTimers = new Map();
// Activity-log entries seen since the last write (mapId -> count), saved with updated_at
const pendingEdits = new Map();
// Log entries older than this are replays from a reconnecting client, not new edits
const RECENT_EDIT_MS = 10 * 60_000;

// y-websocket drops a doc from `docs` before destroying it, so callers pass the doc in
const flushMapUpdate = (mapId, doc = docs.get(mapId)) => {
  if (!updateTimers.has(mapId)) return;
  clearTimeout(updateTimers.get(mapId));
  updateTimers.delete(mapId);
  try {
    if (doc) {
      const ymap = doc.getMap('storymap');
      const name = ymap.get('name') || 'untitled';
      const edits = pendingEdits.get(mapId) || 0;
      pendingEdits.delete(mapId);
      stmtUpdate.run(name, new Date().toISOString(), edits, mapId);
    }
  } catch (err) {
    console.error(`SQLite flush error for ${mapId}:`, err.message);
  }
};

const trackMapUpdate = (mapId, doc) => {
  if (updateTimers.has(mapId)) clearTimeout(updateTimers.get(mapId));
  updateTimers.set(mapId, setTimeout(() => flushMapUpdate(mapId, doc), 2_000));
};

// Track which docs we've already hooked
const trackedDocs = new Set();

// =============================================================================
// WebSocket Server
// =============================================================================

// The first sync message with the whole map can be large, so the limit is well above the 5 MB
// allowed for a request body, and far below the 100 MiB that ws allows by default
const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 * 1024 });

// y-websocket applies every update a connection sends. On a locked map only a connection that
// has sent the password hash can edit: the app sends it as a text message once it has unlocked
// the map, since every Yjs message is binary. Reading the map and presence always work.
const MESSAGE_SYNC = 0;
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;
const keepLockedMapsReadOnly = (ws, docName) => {
  let passwordHash = null;
  const on = ws.on.bind(ws);
  ws.on = (event, listener) => on(event, event !== 'message' ? listener : (data, isBinary) => {
    // y-websocket sets binaryType to 'arraybuffer', so read the bytes through a view
    if (!isBinary) {
      const text = Buffer.from(data).toString();
      if (!text.startsWith('lock:')) return;
      passwordHash = text.slice(5);
      // Yjs applies a client's edits in order, so one dropped while the map was locked would
      // hold back all that follow. Ask for them again now this connection can edit.
      if (passwordHash === locks[docName]?.passwordHash) askForMissingEdits(docs.get(docName), ws);
      return;
    }
    const lock = locks[docName];
    const bytes = new Uint8Array(data);
    const edits = bytes[0] === MESSAGE_SYNC && (bytes[1] === SYNC_STEP_2 || bytes[1] === SYNC_UPDATE);
    if (edits && lock?.isLocked && passwordHash !== lock.passwordHash) return;
    listener(data, isBinary);
  });
};

const badValueChecked = new Set();
const BAD_VALUE_CHECK_MS = Number(process.env.BAD_VALUE_CHECK_MS) || 5000;
wss.on('connection', (ws, req) => {
  // A connection that breaks the protocol (too many fragments, a message over the size limit)
  // emits 'error', then ws closes it. Without a listener, the error would crash the server.
  ws.on('error', (err) => console.warn(`WebSocket connection closed: ${err.message}`));
  if (!isOriginAllowed(req.headers.origin)) {
    ws.close(4403, 'Forbidden');
    return;
  }
  const docName = (req.url || '').slice(1).split('?')[0];
  if (!MAP_ID.test(docName)) {
    ws.close(4400, 'Not a map');
    return;
  }
  // A tab still open on a deleted map would otherwise send the map back when it reconnects
  if (isDeletedMap(docName)) {
    ws.close(4410, 'Map deleted');
    return;
  }
  keepLockedMapsReadOnly(ws, docName);
  setupWSConnection(ws, req, { docName });

  // Hook into the doc for SQLite tracking
  const doc = docs.get(docName);
  if (doc && !trackedDocs.has(docName)) {
    trackedDocs.add(docName);

    // Record map creation (INSERT OR IGNORE - won't overwrite migrated data)
    const now = new Date().toISOString();
    stmtInsert.run(docName, 'untitled', now, now);

    // Track updates with debounce
    doc.on('update', () => trackMapUpdate(docName, doc));

    // A map stored with a value the browser cannot draw (see server/bad-values.js) opens to a blank
    // page. Log which map and which fields, once the map has had time to load from disk. Once per
    // map while the server runs, and never the values themselves.
    if (!badValueChecked.has(docName)) {
      badValueChecked.add(docName);
      setTimeout(() => {
        if (docs.get(docName) !== doc) return;
        try {
          const line = badValuesLine(docName, serializeDoc(doc));
          if (line) console.warn(line);
        } catch (err) {
          console.warn(`[${new Date().toISOString()}] [bad-values] ${docName}: could not be read: ${err.message}`);
        }
      }, BAD_VALUE_CHECK_MS).unref();
    }

    // Count activity-log entries from connected clients. Loading a map from disk replays
    // its log with no origin, and CLI pushes are counted by the PUT route.
    // A client that connects before the map has loaded from disk re-sends entries the server
    // doesn't have yet, so only count entries created in the last few minutes.
    doc.getArray('log').observe((event) => {
      if (!event.transaction.origin) return;
      const cutoff = Date.now() - RECENT_EDIT_MS;
      const added = event.changes.delta.reduce((n, d) =>
        n + (d.insert ? d.insert.filter(entry => typeof entry?.ts === 'number' && entry.ts > cutoff).length : 0), 0);
      if (added) pendingEdits.set(docName, (pendingEdits.get(docName) || 0) + added);
    });

    // Flush pending writes when all clients disconnect and doc closes
    doc.on('destroy', () => {
      flushMapUpdate(docName, doc);
      trackedDocs.delete(docName);
    });
  }
});

// =============================================================================
// Start
// =============================================================================

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}/`);
});

// Log active presence every 30 seconds
setInterval(() => {
  const rooms = [];
  for (const [name, doc] of docs) {
    const count = doc.awareness.getStates().size;
    if (count > 0) rooms.push(`${name}(${count})`);
  }
  if (rooms.length > 0) {
    console.log(`[${new Date().toISOString()}] [presence] ${rooms.length} active rooms: ${rooms.join(', ')}`);
  }
}, 30_000);

// Graceful shutdown: stop connections, flush LevelDB + SQLite, then exit
const gracefulShutdown = async () => {
  // Force exit after 5s if cleanup hangs
  const forceExit = setTimeout(() => {
    console.error('Shutdown timed out, forcing exit.');
    process.exit(1);
  }, 5_000);
  forceExit.unref();

  try {
    console.log('Shutting down...');

    // Stop accepting new connections
    server.close();
    wss.close();

    // Close all WebSocket clients
    for (const ws of wss.clients) {
      ws.close();
    }

    // Flush all active Yjs docs to LevelDB, then destroy
    const persistence = getPersistence();
    for (const [name, doc] of docs) {
      try {
        if (persistence) await persistence.writeState(name, doc);
        doc.destroy();
      } catch (err) {
        console.error(`Error flushing doc ${name}:`, err.message);
      }
    }

    // Close LevelDB
    if (persistence?.provider?.destroy) {
      await persistence.provider.destroy();
    }

    // Flush pending SQLite writes
    for (const mapId of updateTimers.keys()) {
      flushMapUpdate(mapId);
    }
    sqlite.close();

    console.log('Shutdown complete.');
  } catch (err) {
    console.error('Error during shutdown:', err);
  } finally {
    process.exit(0);
  }
};
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
