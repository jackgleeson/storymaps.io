import { describe, test, before, after, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import { writeDocFromJson } from '../../server/serialization.js';
import { smallMap } from '../fixtures.js';
import { startServer } from './server-process.js';

const ORIGIN = 'http://localhost:3000';
let server, base, wsBase, dataDir;

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'storymaps-test-'));
  server = await startServer(dataDir);
  ({ base, wsBase } = server);
});

after(async () => {
  await server.stop();
  await rm(dataDir, { recursive: true, force: true });
});

const api = async (method, path, { body, yaml = false, headers = {} } = {}) => {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['Content-Type'] = yaml ? 'text/yaml' : 'application/json';
    init.body = yaml || typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, text, json };
};

// A raw request, for paths fetch() would tidy up (like /../server.js)
const rawGet = (path) => new Promise((resolve, reject) => {
  const req = request(base + '/', { path }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end();
});

let nextAddress = 0;
const newAddress = () => ({ 'x-forwarded-for': `198.51.100.${++nextAddress}` });
const createMap = async (map = smallMap()) => (await api('POST', '/api/maps', { body: map, headers: newAddress() })).json.id;

const waitFor = async (check, label, ms = 5_000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${label}`);
};

// A browser-like client: a Yjs document connected to the server over a WebSocket
class BrowserWebSocket extends WebSocket {
  constructor(url, protocols) { super(url, protocols, { origin: ORIGIN }); }
}
const providers = [];
const connect = async (mapId) => {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(wsBase, mapId, doc, { WebSocketPolyfill: BrowserWebSocket, disableBc: true });
  providers.push(provider);
  await waitFor(() => provider.synced, 'the first sync');
  return { doc, provider, ymap: doc.getMap('storymap') };
};
afterEach(() => {
  while (providers.length) {
    const provider = providers.pop();
    provider.destroy();
    provider.doc.destroy(); // also stops the presence timer, which would keep the test running
  }
});

describe('WebSocket sync', () => {
  test('refuses a connection from another site', async () => {
    const ws = new WebSocket(`${wsBase}/abc12345`, { origin: 'https://evil.example' });
    const [code] = await once(ws, 'close');
    assert.equal(code, 4403);
  });

  test('refuses a connection to anything but a map', async () => {
    for (const room of ['api/maps', 'weird%20name', 'abc1234', 'abc123456', 'ABCD1234']) {
      const ws = new WebSocket(`${wsBase}/${room}`, { origin: ORIGIN });
      const [code] = await once(ws, 'close');
      assert.equal(code, 4400, room);
    }
  });

  test('refuses a connection with no origin', async () => {
    const ws = new WebSocket(`${wsBase}/abc12345`);
    const [code] = await once(ws, 'close');
    assert.equal(code, 4403);
  });

  // A flood of one-byte message fragments once made the server hold far more memory than the
  // message size limit allows, until it ran out (GHSA-96hv-2xvq-fx4p, fixed in ws 8.21.0)
  test('closes a connection that floods tiny message fragments, and keeps serving', async () => {
    const ws = new WebSocket(`${wsBase}/flood123`, { origin: ORIGIN });
    await once(ws, 'open');
    const closed = once(ws, 'close');
    const MAX = 200_000;
    let sent = 0;
    const fragment = Buffer.alloc(1);
    const send = () => {
      if (ws.readyState !== WebSocket.OPEN || sent >= MAX) return;
      sent++;
      ws.send(fragment, { fin: false }, (err) => { if (!err) send(); });
    };
    send();
    const timeout = new Promise((resolve) => setTimeout(() => resolve(['timed out']), 15_000));
    const [code] = await Promise.race([closed, timeout]);
    ws.terminate();
    // The server's close frame can be lost while the client is still sending, so any close
    // counts. Sends finish before the server reads them, so the count sent proves nothing.
    assert.notEqual(code, 'timed out', `the server should cut the connection off after ${sent} fragments`);
    assert.equal((await api('GET', '/api/stats')).status, 200);
  });

  test('a client gets a map made over the API', async () => {
    const id = await createMap();
    const { ymap } = await connect(id);
    assert.equal(ymap.get('name'), 'Small');
    assert.equal(ymap.get('columns').length, 2);
  });

  test('an edit from one client reaches the other', async () => {
    const id = await createMap();
    const a = await connect(id);
    const b = await connect(id);
    a.ymap.set('name', 'Edited live');
    await waitFor(() => b.ymap.get('name') === 'Edited live', 'the edit to arrive');
  });

  test('an edit over the WebSocket can be pulled from the API', async () => {
    const id = await createMap();
    const a = await connect(id);
    a.ymap.set('name', 'Saved by the browser');
    await waitFor(async () => (await api('GET', `/api/maps/${id}`)).json?.name === 'Saved by the browser', 'the API to return the edit');
  });

  test('a map is still there after everyone leaves', async () => {
    const id = await createMap();
    const a = await connect(id);
    a.ymap.set('name', 'Kept on disk');
    await new Promise(resolve => setTimeout(resolve, 200));
    a.provider.destroy();
    const b = await connect(id);
    assert.equal(b.ymap.get('name'), 'Kept on disk');
  });

  test('a push over the API reaches a connected client', async () => {
    const id = await createMap();
    const a = await connect(id);
    await api('PUT', `/api/maps/${id}`, { body: { ...smallMap(), name: 'Pushed by the CLI' } });
    await waitFor(() => a.ymap.get('name') === 'Pushed by the CLI', 'the push to arrive');
  });

  test('a push written with the old keys is taken, and comes back out with the new ones', async () => {
    const id = await createMap();
    const old = { app: 'storymap', v: 1, name: 'Old file', steps: [{ name: 'Browse', body: 'The menu' }], users: [[]], activities: [[]], slices: [{ name: 'MVP', stories: [[{ name: 'List drinks', body: 'Hot and cold' }]] }] };
    assert.equal((await api('PUT', `/api/maps/${id}`, { body: old })).status, 200);
    const { json } = await api('GET', `/api/maps/${id}`);
    assert.deepEqual(json.slices[0].cards[0][0], { name: 'List drinks', details: 'Hot and cold' });
    assert.equal(json.steps[0].details, 'The menu');
    assert.doesNotMatch(JSON.stringify(json), /"stories"|"body"/);
    const yaml = (await api('GET', `/${id}.yaml`)).text;
    assert.match(yaml, /\n {4}cards:\n {6}Browse:\n {8}- name: List drinks\n {10}details: Hot and cold\n/);

    // A file with the old key and the new one in the same place is refused, and says where
    const both = { ...old, slices: [{ name: 'MVP', cards: [[]], stories: [[{ name: 'List drinks' }]] }] };
    const refused = await api('PUT', `/api/maps/${id}`, { body: both });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /slices\[0\] has both "cards" and "stories"/);
  });

  test('a CLI from before the new keys cannot push, and a current one can', async () => {
    const id = await createMap();
    const body = { ...smallMap(), name: 'From the CLI' };
    const old = await api('PUT', `/api/maps/${id}`, { body, headers: { 'User-Agent': 'storymaps-cli/1.4.9' } });
    assert.equal(old.status, 426);
    assert.match(old.json.error, /too old to push to this site\. Update it with: npm install -g storymaps@latest \(1\.5\.0 or later is needed\)\. Nothing was changed\./);
    assert.notEqual((await api('GET', `/api/maps/${id}`)).json.name, 'From the CLI');
    // Pulling still works for it
    assert.equal((await api('GET', `/api/maps/${id}`, { headers: { 'User-Agent': 'storymaps-cli/1.4.9' } })).status, 200);
    for (const agent of ['storymaps-cli/1.5.0', 'storymaps-cli/1.10.2', 'storymaps-cli/2.0.0', 'curl/8.0', 'node']) {
      assert.equal((await api('PUT', `/api/maps/${id}`, { body, headers: { 'User-Agent': agent } })).status, 200, agent);
    }
  });

  test('a new map made in the browser is added to the map index', async () => {
    const doc = new Y.Doc();
    writeDocFromJson(doc, smallMap(), Y);
    const id = 'brows3r1';
    const a = await connect(id);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(doc));
    await waitFor(async () => (await api('GET', `/api/maps/${id}/meta`)).status === 200, 'the map index row');
  });

  test('activity log entries from the browser count as edits', async () => {
    const id = await createMap();
    const a = await connect(id);
    a.doc.getArray('log').push([{ ts: Date.now(), src: 'web', text: 'Added a card', sid: 's1', ids: [] }]);
    // Edit counts are written 2 seconds after the last change
    await waitFor(async () => (await api('GET', `/api/maps/${id}/meta`)).json?.edit_count === 1, 'the edit count', 6_000);
  });
});

// A SHA-256 of the password, as the app and the CLI send it
const h = (password) => createHash('sha256').update(password).digest('hex');
// Locking and unlocking allow 10 a minute from one address, so each request has its own
const lockPost = (path, body, headers = {}) => api('POST', path, { body, headers: { ...newAddress(), ...headers } });

describe('locks', () => {
  test('a map can be locked, and unlocked with the password', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner-hash') });
    assert.equal((await api('GET', `/api/lock/${id}`)).json.isLocked, true);
    assert.equal((await lockPost(`/api/lock/${id}/unlock`, { passwordHash: h('wrong') })).status, 403);
    assert.equal((await lockPost(`/api/lock/${id}/unlock`, { passwordHash: h('owner-hash') })).status, 200);
  });

  test('a lock and a removed lock from the CLI go in the activity log, and ones from the app are left to it', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('cli-hash') });
    assert.equal((await lockPost(`/api/lock/${id}/remove`, { passwordHash: h('cli-hash') })).status, 200);
    const texts = () => api('GET', `/api/maps/${id}/log`).then(r => r.json.filter(e => e.src === 'cli' && /lock/i.test(e.text)).map(e => e.text));
    assert.deepEqual((await texts()).sort(), ['Locked map', 'Removed map lock']);
    // The app logs its own locks, so a request with the site's origin adds nothing here
    await lockPost(`/api/lock/${id}`, { passwordHash: h('app-hash') }, { origin: base });
    assert.equal((await texts()).length, 2);
  });

  test('the owner can lock again with the same password', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner-hash') });
    assert.equal((await lockPost(`/api/lock/${id}`, { passwordHash: h('owner-hash') })).status, 200);
  });

  test('the password can be changed by sending the current one', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('old-hash') });
    const change = await lockPost(`/api/lock/${id}`, { passwordHash: h('new-hash'), currentPasswordHash: h('old-hash') });
    assert.equal(change.status, 200);
    assert.equal((await lockPost(`/api/lock/${id}/unlock`, { passwordHash: h('old-hash') })).status, 403);
    assert.equal((await lockPost(`/api/lock/${id}/unlock`, { passwordHash: h('new-hash') })).status, 200);
  });

  test('a wrong current password does not change the password', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner-hash') });
    const change = await lockPost(`/api/lock/${id}`, { passwordHash: h('new-hash'), currentPasswordHash: h('guess') });
    assert.equal(change.status, 403);
  });

  test('locking a map that is already locked needs its password', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner-hash') });
    const takeover = await lockPost(`/api/lock/${id}`, { passwordHash: h('someone-else') });
    assert.equal(takeover.status, 403);
    assert.equal((await lockPost(`/api/lock/${id}/unlock`, { passwordHash: h('owner-hash') })).status, 200, 'the owner can still unlock');
  });

  test('a lock needs a SHA-256 password hash, and a map that exists', async () => {
    const id = await createMap();
    for (const passwordHash of ['short', 'x'.repeat(64), { a: 1 }, h('a').repeat(1000)]) {
      assert.equal((await lockPost(`/api/lock/${id}`, { passwordHash })).status, 400, JSON.stringify(passwordHash).slice(0, 20));
    }
    assert.equal((await lockPost('/api/lock/nosuchmap1', { passwordHash: h('a') })).status, 404);
    assert.equal((await api('GET', `/api/lock/${id}`)).json.isLocked, false);
  });

  test('guessing the password by locking again is rate limited', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner') });
    const from = { 'x-forwarded-for': '203.0.113.90' };
    const tries = [];
    for (let i = 0; i < 11; i++) tries.push((await lockPost(`/api/lock/${id}`, { passwordHash: h(`guess${i}`) }, from)).status);
    assert.deepEqual(tries, [...Array(10).fill(403), 429]);
  });

  test('a locked map takes no live edits from a connection without the password', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner') });
    const { ymap } = await connect(id);
    ymap.set('name', 'Changed while locked');
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.notEqual((await api('GET', `/api/maps/${id}`)).json.name, 'Changed while locked');
  });

  test('a connection that sends the password can edit a locked map', async () => {
    const id = await createMap();
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner') });
    const { ymap, provider } = await connect(id);
    provider.ws.send(`lock:${h('wrong')}`);
    ymap.set('name', 'Wrong password');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.notEqual((await api('GET', `/api/maps/${id}`)).json.name, 'Wrong password');
    provider.ws.send(`lock:${h('owner')}`);
    ymap.set('name', 'Unlocked edit');
    await waitFor(async () => (await api('GET', `/api/maps/${id}`)).json.name === 'Unlocked edit', 'the edit');
  });
});

describe('HTTP API', () => {
  test('an unknown API path is a 404', async () => {
    assert.equal((await api('GET', '/api/nothing')).status, 404);
  });

  test('the map count is the maps that exist, even when many are made at the same moment', async () => {
    const before = (await api('GET', '/api/stats')).json.mapCount;
    const made = await Promise.all(Array.from({ length: 30 }, () => api('POST', '/api/maps', { body: smallMap(), headers: newAddress() })));
    assert.ok(made.every(r => r.status === 201));
    assert.equal((await api('GET', '/api/stats')).json.mapCount, before + 30);
  });

  test('backups of the same map made at the same moment keep one copy, in a file that still reads', async () => {
    const id = await createMap();
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => api('POST', `/api/backups/${id}`, { body: { note: `b${i}` }, headers: { origin: ORIGIN, ...newAddress() } })));
    assert.ok(made.every(r => r.status === 200));
    assert.equal(new Set(made.map(r => r.json.id)).size, 1, 'every request answers with the same backup');
    assert.equal(made.filter(r => r.json.unchanged).length, 5);
    assert.equal((await api('GET', `/api/backups/${id}`)).json.length, 1);
  });

  test('an imported backup keeps only the fields the app reads, and cannot claim to be from the future', async () => {
    const id = await createMap();
    const backups = [
      { id: 'future', data: '{}', timestamp: '9999-01-01T00:00:00Z', cardCount: '<img src=x onerror=alert(1)>', extra: 'x' },
      { id: 'notjson', data: '<script>' },
      { id: '../escape', data: '{}' },
    ];
    assert.equal((await api('POST', `/api/backups/${id}/import`, { body: { backups }, headers: { origin: ORIGIN, ...newAddress() } })).status, 200);
    const list = (await api('GET', `/api/backups/${id}`)).json;
    assert.deepEqual(list.map(b => b.id), ['future']);
    assert.equal(list[0].cardCount, 0);
    assert.ok(Date.parse(list[0].timestamp) <= Date.now());
    assert.equal((await api('GET', `/api/backups/${id}/future`)).json.extra, undefined);
    assert.equal((await api('POST', '/api/backups/nosuchmap1/import', { body: { backups }, headers: { origin: ORIGIN, ...newAddress() } })).status, 404);
  });

  test('backups of a locked map are only made or imported with its password, and never deleted', async () => {
    const id = await createMap();
    const made = (await api('POST', `/api/backups/${id}`, { body: { note: 'x' }, headers: { origin: ORIGIN, ...newAddress() } })).json;
    await lockPost(`/api/lock/${id}`, { passwordHash: h('owner') });
    const backups = [{ id: 'imported1', data: '{}' }];
    const headers = { origin: ORIGIN };
    assert.equal((await api('POST', `/api/backups/${id}`, { body: { note: 'y' }, headers: { ...newAddress() } })).status, 423, 'not from the CLI');
    assert.equal((await api('POST', `/api/backups/${id}`, { body: { note: 'y' }, headers: { ...headers, ...newAddress() } })).status, 423, 'not from the app');
    assert.equal((await api('POST', `/api/backups/${id}/import`, { body: { backups }, headers: { ...headers, ...newAddress() } })).status, 423);
    assert.equal((await api('GET', `/api/backups/${id}`)).json.length, 1);
    const withPassword = { ...headers, 'x-lock-password': h('owner') };
    assert.equal((await api('POST', `/api/backups/${id}/import`, { body: { backups }, headers: { ...withPassword, ...newAddress() } })).status, 200);
    assert.notEqual((await api('DELETE', `/api/backups/${id}/${made.id}`, { headers: withPassword })).status, 200);
    assert.deepEqual((await api('GET', `/api/backups/${id}`)).json.map(b => b.id).sort(), [made.id, 'imported1'].sort());
  });

  test('writes from another site are refused, except the CLI routes', async () => {
    const id = await createMap();
    const fromEvil = await api('POST', `/api/backups/${id}/import`, { body: { backups: [] }, headers: { origin: 'https://evil.example' } });
    assert.equal(fromEvil.status, 403);
    const noOrigin = await api('POST', `/api/backups/${id}/import`, { body: { backups: [] } });
    assert.equal(noOrigin.status, 403);
    assert.equal((await api('POST', '/api/maps', { body: smallMap() })).status, 201, 'the CLI can create maps without an origin');
    const cliRouteFromEvil = await api('POST', '/api/maps', { body: smallMap(), headers: { origin: 'https://evil.example', ...newAddress() } });
    assert.equal(cliRouteFromEvil.status, 403, 'another site cannot use the CLI routes either');
    const backup = await api('POST', `/api/backups/${id}`, { body: { note: 'x' }, headers: { 'x-forwarded-for': '203.0.113.78' } });
    assert.equal(backup.status, 200, 'the CLI can make a backup without an origin');
    const [entry] = (await api('GET', `/api/maps/${id}/log`)).json;
    assert.deepEqual([entry.src, entry.text], ['cli', 'Created backup'], 'and it goes in the activity log');
  });

  test('one address can create 10 maps a minute, while others still can', async () => {
    const headers = { 'x-forwarded-for': '203.0.113.50' };
    for (let i = 0; i < 10; i++) {
      assert.equal((await api('POST', '/api/maps', { body: smallMap(), headers })).status, 201, `map ${i + 1}`);
    }
    const refused = await api('POST', '/api/maps', { body: smallMap(), headers });
    assert.equal(refused.status, 429);
    assert.equal(refused.json.error, 'Too many new maps from your address. Try again later.');
    assert.equal((await api('POST', '/api/maps', { body: smallMap(), headers: newAddress() })).status, 201);
  });

  test('a push to an unused ID makes a map, counted as a new map, and can ask to create only', async () => {
    const headers = { 'x-forwarded-for': '203.0.113.60' };
    for (let i = 0; i < 10; i++) {
      assert.equal((await api('PUT', `/api/maps/newmap0${i}`, { body: smallMap(), headers })).status, 200, `map ${i + 1}`);
    }
    // The 11th new map in a minute is refused, as on POST /api/maps, while pushes to maps that exist go on
    assert.equal((await api('PUT', '/api/maps/newmap10', { body: smallMap(), headers })).status, 429);
    assert.equal((await api('PUT', '/api/maps/newmap00', { body: smallMap(), headers })).status, 200);
    // If-None-Match: * never writes over a map that already has the ID
    const taken = await api('PUT', '/api/maps/newmap00', { body: { ...smallMap(), name: 'Mine' }, headers: { ...newAddress(), 'if-none-match': '*' } });
    assert.equal(taken.status, 412);
    assert.notEqual((await api('GET', '/api/maps/newmap00')).json.name, 'Mine');
    assert.equal((await api('PUT', '/api/maps/newmap99', { body: smallMap(), headers: { ...newAddress(), 'if-none-match': '*' } })).status, 200);
  });

  test('wrong passwords on a push count against the limit on wrong passwords, and right ones do not', async () => {
    const id = await createMap();
    const [secret, wrong] = ['e'.repeat(64), 'f'.repeat(64)];
    const headers = { 'x-forwarded-for': '203.0.113.61' };
    assert.equal((await api('POST', `/api/lock/${id}`, { body: { passwordHash: secret }, headers: newAddress() })).status, 200);
    for (let i = 0; i < 12; i++) {
      assert.equal((await api('PUT', `/api/maps/${id}`, { body: smallMap(), headers: { ...headers, 'x-lock-password': secret } })).status, 200, `right ${i + 1}`);
    }
    // No password at all is a plain 423, not a guess
    assert.equal((await api('PUT', `/api/maps/${id}`, { body: smallMap(), headers })).status, 423);
    for (let i = 0; i < 10; i++) {
      assert.equal((await api('PUT', `/api/maps/${id}`, { body: smallMap(), headers: { ...headers, 'x-lock-password': wrong } })).status, 423, `wrong ${i + 1}`);
    }
    assert.equal((await api('PUT', `/api/maps/${id}`, { body: smallMap(), headers: { ...headers, 'x-lock-password': wrong } })).status, 429);
  });

  test('checking a map password only counts wrong ones', async () => {
    const id = await createMap();
    const [secret, wrong] = ['1'.repeat(64), '2'.repeat(64)];
    const headers = { 'x-forwarded-for': '203.0.113.62' };
    assert.equal((await api('POST', `/api/lock/${id}`, { body: { passwordHash: secret }, headers: newAddress() })).status, 200);
    for (let i = 0; i < 15; i++) {
      assert.equal((await api('POST', `/api/lock/${id}/unlock`, { body: { passwordHash: secret }, headers })).status, 200, `right ${i + 1}`);
    }
    for (let i = 0; i < 10; i++) {
      assert.equal((await api('POST', `/api/lock/${id}/unlock`, { body: { passwordHash: wrong }, headers })).status, 403, `wrong ${i + 1}`);
    }
    assert.equal((await api('POST', `/api/lock/${id}/unlock`, { body: { passwordHash: secret }, headers })).status, 429);
  });

  test('invalid JSON is a 400', async () => {
    const res = await api('POST', '/api/maps', { body: '{nope' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Invalid JSON');
  });

  test('YAML that fails validation is a 400 with the errors', async () => {
    const res = await api('POST', '/api/maps', { body: 'name: x\nsteps: []\n', yaml: true });
    assert.equal(res.status, 400);
    assert.deepEqual(res.json.errors, ['Missing or empty "steps" list']);
  });

  test('YAML with a value of the wrong kind, which would stop the map opening, is a 400', async () => {
    const card = 'name: x\nsteps:\n  - Browse\nslices:\n  - name: MVP\n    cards:\n      Browse:\n        - name: One\n          color: {a: 1}\n';
    const res = await api('POST', '/api/maps', { body: card, yaml: true });
    assert.equal(res.status, 400);
    assert.match(res.json.errors.join(), /"color" must be text/);
    // A mistyped status is kept and does no harm, so it is still accepted
    const typo = await api('POST', '/api/maps', { body: card.replace('color: {a: 1}', 'status: donee'), yaml: true });
    assert.equal(typo.status, 201);
  });

  test('a map can be created from YAML', async () => {
    const res = await api('POST', '/api/maps', { body: 'name: From YAML\nsteps:\n  - Browse\n', yaml: true });
    assert.equal(res.status, 201);
    assert.equal((await api('GET', `/api/maps/${res.json.id}`)).json.name, 'From YAML');
  });

  test('a body over 5 MB is refused', async () => {
    const res = await fetch(`${base}/api/maps`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(5_242_881) })
      .then(r => r.status, () => 'connection closed');
    assert.ok(res === 413 || res === 'connection closed', `got ${res}`);
  });
});

describe('pages and files', () => {
  test('serves the app at / and at a map URL', async () => {
    for (const path of ['/', '/abc12345']) {
      const res = await api('GET', path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /text\/html/);
      assert.match(res.text, /<title>/);
    }
  });

  test('serves source files and compresses them', async () => {
    const res = await api('GET', '/src/core/constants.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/javascript/);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    assert.match(res.text, /generateId/);
  });

  test('answers 304 when the file has not changed', async () => {
    const first = await api('GET', '/src/core/constants.js');
    const again = await api('GET', '/src/core/constants.js', { headers: { 'if-none-match': first.headers.get('etag') } });
    assert.equal(again.status, 304);
  });

  test('files outside public and src cannot be read', async () => {
    for (const path of ['/../server.js', '/src/../server.js', '/src/../../package.json', '/%2e%2e/server.js', '/data/locks.json',
      '/server/admin/delete-map.js', '/src/../server/admin/delete-map.js', '/%2e%2e/server/admin/delete-map.js']) {
      const res = await rawGet(path);
      assert.ok(!res.text.includes('createServer') && !res.text.includes('"dependencies"') && !res.text.includes('passwordHash') && !res.text.includes('clearDocument'), `${path} leaked a file`);
    }
  });

  test('AI tools may fetch the format links of a map, which stay out of search results', async () => {
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    assert.ok(!/\.(yaml|json|csv)/.test(robots), 'robots.txt leaves the format links open');
    assert.match(robots, /Disallow: \/api\//);
    // Only the page that starts a new map in a project is closed, not a map whose ID begins with "new"
    assert.ok(!/^Disallow: \/p\/\*\/new$/m.test(robots), 'a project map with an ID like new12abc stays open');
    assert.match(robots, /^Disallow: \/p\/\*\/new\$$/m);

    const id = await createMap();
    for (const ext of ['yaml', 'json', 'csv']) {
      const res = await fetch(`${base}/${id}.${ext}`);
      assert.equal(res.status, 200, ext);
      assert.equal(res.headers.get('x-robots-tag'), 'noindex', ext);
    }
  });

  test('locking a project with its maps leaves a map with another password alone', async () => {
    const [one, two, own] = [await createMap(), await createMap(), await createMap()];
    const origin = { origin: 'http://localhost' };
    const post = (path, body) => api('POST', path, { body, headers: { ...origin, ...newAddress() } });
    const [secret, other] = ['a'.repeat(64), 'b'.repeat(64)];
    const { id } = (await post('/api/projects', { mapIds: [one, two, own], name: 'Cafe' })).json.project;
    await post(`/api/lock/${own}`, { passwordHash: other });

    const locked = await post(`/api/projects/${id}/lock`, { passwordHash: secret, lockMaps: true });
    assert.equal(locked.status, 200);
    assert.deepEqual(locked.json.skipped, [own]);
    assert.equal(locked.json.project.locked, true);
    assert.deepEqual(locked.json.project.maps.map(m => m.lock), ['project', 'project', 'map']);
    assert.ok(!locked.text.includes(secret), 'the password stays on the server');
    assert.equal((await api('GET', `/api/lock/${one}`)).json.isLocked, true);

    assert.equal((await post(`/api/projects/${id}/name`, { name: 'Nope' })).status, 423);
    assert.equal((await post(`/api/projects/${id}/name`, { name: 'Nope', lockPasswordHash: other })).status, 423);
    assert.equal((await post(`/api/projects/${id}/delete`, {})).status, 423);
    assert.equal((await post(`/api/projects/${id}/remove`, { mapId: one })).status, 423);
    assert.equal((await post(`/api/projects/${id}/name`, { name: 'Coffee', lockPasswordHash: secret })).json.project.name, 'Coffee');

    assert.equal((await post(`/api/projects/${id}/unlock`, { passwordHash: other })).status, 403);
    assert.equal((await post(`/api/projects/${id}/unlock`, { passwordHash: secret })).status, 200);

    const removed = await post(`/api/projects/${id}/lock/remove`, { passwordHash: secret, removeMaps: true });
    assert.equal(removed.json.project.locked, false);
    assert.deepEqual(removed.json.project.maps.map(m => m.lock), [undefined, undefined, 'map']);
    assert.equal((await api('GET', `/api/lock/${own}`)).json.isLocked, true);
  });

  test('only wrong passwords count against the project lock limit', async () => {
    const maps = [await createMap(), await createMap()];
    const headers = { origin: 'http://localhost', 'x-forwarded-for': '198.51.100.250' };
    const post = (path, body) => api('POST', path, { body, headers });
    const [secret, wrong] = ['a'.repeat(64), 'b'.repeat(64)];
    const { id } = (await post('/api/projects', { mapIds: maps, name: 'Cafe' })).json.project;
    assert.equal((await post(`/api/projects/${id}/lock`, { passwordHash: secret })).status, 200);

    for (let i = 0; i < 4; i++) {
      assert.equal((await post(`/api/projects/${id}/map-lock`, { mapId: maps[0], action: 'lock', passwordHash: secret })).status, 200);
      assert.equal((await post(`/api/projects/${id}/map-lock`, { mapId: maps[0], action: 'unlock', passwordHash: secret })).status, 200);
    }
    // Setting the password above used one of the ten attempts
    for (let i = 0; i < 9; i++) {
      assert.equal((await post(`/api/projects/${id}/unlock`, { passwordHash: wrong })).status, 403);
    }
    assert.equal((await post(`/api/projects/${id}/unlock`, { passwordHash: wrong })).status, 429);
    assert.equal((await post(`/api/projects/${id}/unlock`, { passwordHash: secret })).status, 429);
  });

  test('re-locking with new passwords cannot be used to guess the password of a map', async () => {
    const map = await createMap();
    const headers = { origin: 'http://localhost', 'x-forwarded-for': '198.51.100.251' };
    const post = (path, body) => api('POST', path, { body, headers });
    const { id } = (await post('/api/projects', { mapIds: [map], name: 'Guesses' })).json.project;
    const hash = (n) => n.toString(16).repeat(64);
    assert.equal((await post(`/api/projects/${id}/lock`, { passwordHash: hash(1) })).status, 200);
    for (let n = 2; n <= 10; n++) {
      assert.equal((await post(`/api/projects/${id}/lock`, { passwordHash: hash(n), currentPasswordHash: hash(n - 1) })).status, 200);
    }
    assert.equal((await post(`/api/projects/${id}/lock`, { passwordHash: hash(11), currentPasswordHash: hash(10) })).status, 429);
  });

  test('guesses sent at the same time all count against the limit', async () => {
    const map = await createMap();
    const headers = { origin: 'http://localhost', 'x-forwarded-for': '198.51.100.252' };
    const post = (path, body) => api('POST', path, { body, headers });
    const { id } = (await post('/api/projects', { mapIds: [map], name: 'Parallel' })).json.project;
    await post(`/api/lock/${map}`, { passwordHash: 'c'.repeat(64) });
    const guesses = Array.from({ length: 15 }, (_, i) => post(`/api/projects/${id}/map-lock`, { mapId: map, action: 'unlock', passwordHash: String(i % 10).repeat(64) }));
    const statuses = (await Promise.all(guesses)).map(r => r.status);
    assert.equal(statuses.filter(s => s === 403).length, 10);
    assert.equal(statuses.filter(s => s === 429).length, 5);
  });

  test('a map row locks with the project password and unlocks with the password of its own lock', async () => {
    const [one, other] = [await createMap(), await createMap()];
    const post = (path, body) => api('POST', path, { body, headers: { origin: 'http://localhost', ...newAddress() } });
    const [secret, own] = ['a'.repeat(64), 'b'.repeat(64)];
    const { id } = (await post('/api/projects', { mapIds: [one], name: 'Cafe' })).json.project;
    await post(`/api/projects/${id}/lock`, { passwordHash: secret });

    assert.equal((await post(`/api/projects/${id}/map-lock`, { mapId: other, action: 'lock', passwordHash: secret })).status, 404);
    assert.equal((await post(`/api/projects/${id}/map-lock`, { mapId: one, action: 'lock', passwordHash: own })).status, 403);
    const locked = await post(`/api/projects/${id}/map-lock`, { mapId: one, action: 'lock', passwordHash: secret });
    assert.equal(locked.json.project.maps[0].lock, 'project');
    assert.equal((await post(`/api/projects/${id}/map-lock`, { mapId: one, action: 'unlock', passwordHash: own })).status, 403);
    assert.equal((await post(`/api/lock/${one}`, {})).status, 400);
    const unlocked = await post(`/api/projects/${id}/map-lock`, { mapId: one, action: 'unlock', passwordHash: secret });
    assert.equal(unlocked.json.project.maps[0].lock, undefined);
  });

  test('nothing can be added to a locked project without its password', async () => {
    const [one, two] = [await createMap(), await createMap()];
    const post = (path, body) => api('POST', path, { body, headers: { origin: 'http://localhost', ...newAddress() } });
    const secret = 'a'.repeat(64);
    const { id } = (await post('/api/projects', { mapIds: [one], name: 'Cafe' })).json.project;
    await post(`/api/projects/${id}/lock`, { passwordHash: secret });

    assert.equal((await post(`/api/projects/${id}/maps`, { mapId: two })).status, 423);
    assert.equal((await post(`/api/projects/${id}/maps`, { mapId: two, after: one, copy: true })).status, 423);
    assert.equal((await post(`/api/projects/${id}/maps`, { mapId: two, after: one, lockPasswordHash: secret })).status, 200);
  });

  test('map, project and sample links get the app, and paths scanners probe are a 404', async () => {
    for (const path of ['/abc12345', '/new', '/tour', '/sample/recipe-app', '/p/abc12345', '/p/abc12345/def67890', '/p/abc12345/']) {
      const res = await rawGet(path);
      assert.equal(res.status, 200, path);
      assert.ok(res.text.includes('<html'), `${path} got the app`);
    }
    for (const path of ['/src/./core/constants.js', '/src//core/constants.js', '/src/core/constants.js/', '/.env', '/%2eenv', '/.git/config', '/.git', '/wp-login.php', '/:3000', '/[id]', '/*',
      '/abc12345/', '/blog/wp-includes/js/json2.js', '/sample/x/y']) {
      assert.equal((await rawGet(path)).status, 404, path);
    }
  });

  test('a map can be downloaded as JSON, YAML or CSV from its URL', async () => {
    const id = await createMap();
    assert.equal(JSON.parse((await api('GET', `/${id}.json`)).text).name, 'Small');
    assert.match((await api('GET', `/${id}.yaml`)).text, /^name: Small/m);
    const csv = await api('GET', `/${id}.csv`);
    assert.match(csv.headers.get('content-disposition'), /filename="small\.csv"/);
  });

  test('a map downloaded from its URL leaves out its backups', async () => {
    const id = await createMap();
    const headers = { origin: ORIGIN, 'x-forwarded-for': '203.0.113.77' };
    assert.equal((await api('POST', `/api/backups/${id}`, { body: { note: 'before import' }, headers })).status, 200);
    assert.equal((await api('GET', `/api/backups/${id}`)).json.length, 1, 'the backup was made');
    assert.equal(JSON.parse((await api('GET', `/${id}.json`)).text).backups, undefined);
    const yaml = (await api('GET', `/${id}.yaml`)).text;
    assert.match(yaml, /^name: Small/m);
    assert.doesNotMatch(yaml, /backups:|before import/);
  });

  test('serves the site pages at clean URLs', async () => {
    const pages = { '/docs': 'User story mapping docs and guides - Storymaps.io', '/developers': 'User story mapping for developers - CLI, AI and self-hosting',
      '/build-with-ai': 'Turn a user story map into an app with AI app builders',
      '/build-with-ai/lovable': 'Build an app from a user story map with Lovable' };
    for (const [path, title] of Object.entries(pages)) {
      const res = await api('GET', path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /text\/html/);
      assert.match(res.text, new RegExp(`<title>${title}</title>`), path);
    }
  });

  test('gives each docs page one address', async () => {
    const moved = {
      '/docs/': '/docs', '/docs/bulk-edit-story-map-cards/': '/docs/bulk-edit-story-map-cards', '/docs/bulk-edit-story-map-cards.html': '/docs/bulk-edit-story-map-cards',
      '/docs/index.html': '/docs', '/docs/bulk-edit-story-map-cards.html?a=1': '/docs/bulk-edit-story-map-cards?a=1',
      '/developers.html': '/developers', '/developers/': '/developers', '/developers.html?a=1': '/developers?a=1',
      '/build-with-ai.html': '/build-with-ai', '/build-with-ai/': '/build-with-ai', '/build-with-ai.html?a=1': '/build-with-ai?a=1',
      '/build-with-ai/lovable.html': '/build-with-ai/lovable', '/build-with-ai/lovable/': '/build-with-ai/lovable',
    };
    for (const [from, to] of Object.entries(moved)) {
      const res = await fetch(`${base}${from}`, { redirect: 'manual' });
      assert.equal(res.status, 301, from);
      assert.equal(res.headers.get('location'), to, from);
    }
    for (const path of ['/docs', '/docs/bulk-edit-story-map-cards', '/docs/docs.css', '/docs/search.json', '/docs/cli', '/developers']) {
      assert.equal((await fetch(`${base}${path}`, { redirect: 'manual' })).status, 200, path);
    }
  });

  test('sends the old address of a renamed docs page to its new one', async () => {
    const old = '/docs/the-problem-with-big-documents-and-long-lists';
    const now = '/docs/project-documents-and-long-lists';
    for (const [from, to] of [[old, now], [`${old}/`, now], [`${old}.html`, now], [`${old}?a=1`, `${now}?a=1`]]) {
      const res = await fetch(`${base}${from}`, { redirect: 'manual' });
      assert.equal(res.status, 301, from);
      assert.equal(res.headers.get('location'), to, from);
    }
    assert.equal((await fetch(`${base}${now}`, { redirect: 'manual' })).status, 200);
  });

  test('keeps story maps and projects out of search results, and leaves the pages to find alone', async () => {
    for (const path of ['/abc12345', '/new', '/sample/recipe-app', '/p/abc12345', '/p/abc12345/def67890', '/docs/search.json']) {
      assert.equal((await fetch(`${base}${path}`)).headers.get('x-robots-tag'), 'noindex', path);
    }
    for (const path of ['/', '/tour', '/docs', '/docs/bulk-edit-story-map-cards', '/developers', '/privacy.html']) {
      assert.equal((await fetch(`${base}${path}`)).headers.get('x-robots-tag'), null, path);
    }
  });

  test('serves every built docs page at its clean URL, and nothing else under /docs', async () => {
    const index = (await api('GET', '/docs/search.json')).json;
    assert.ok(index.length > 0);
    for (const { url, title } of index) {
      const res = await api('GET', url);
      assert.equal(res.status, 200, url);
      // A builder page has its logo inside the heading
      assert.ok(res.text.replace(/<svg[^]*?<\/svg>/g, '').includes(`<h1>${title}</h1>`), url);
    }
    assert.equal((await api('GET', '/docs/not-a-page')).status, 404);
    assert.match((await api('GET', '/docs/docs.css')).headers.get('content-type'), /text\/css/);
  });

  test('/favicon.ico redirects to the SVG icon', async () => {
    const res = await fetch(`${base}/favicon.ico`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/favicon.svg');
  });
});
