import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { smallMap } from '../fixtures.js';
import { startServer } from './server-process.js';

let dataDir;
let server;
before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'storymaps-mcp-'));
  server = await startServer(dataDir, { MCP_ENABLED: 'true' });
});
after(async () => {
  await server?.stop();
  await rm(dataDir, { recursive: true, force: true });
});

const post = async (message, headers = {}) => {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: typeof message === 'string' ? message : JSON.stringify(message),
  });
  return { status: res.status, type: res.headers.get('content-type'), maps: res.headers.get('x-story-map'), tools: res.headers.get('x-mcp-tool'), json: await res.json().catch(() => null) };
};

test('an AI chat connects, lists the tools and reads a story map', async () => {
  const made = await (await fetch(`${server.base}/api/maps`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...smallMap(), name: 'Coffee App' }) })).json();

  const hello = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'chat', version: '1' } } });
  assert.equal(hello.status, 200);
  assert.match(hello.type, /^application\/json/);
  assert.equal(hello.json.result.serverInfo.name, 'storymaps');

  // A notification is taken with no answer
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

  const { tools } = (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result;
  assert.ok(tools.some(tool => tool.name === 'get_map'));

  const read = (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_map', arguments: { map: `${server.base}/${made.id}` } } })).json.result;
  assert.equal(read.isError, undefined);
  assert.match(read.content[0].text, /^version: "[0-9a-f]+"\n\nname: Coffee App\n/);

  const log = (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_log', arguments: { map: made.id } } })).json.result;
  assert.match(log.content[0].text, /Created map via CLI/);
});

test('the answer to a tool call names the tool, and the story maps and projects it was for, for the access log', async () => {
  const toolCall = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const idIn = (answer) => /\/([a-z0-9]{8})$/m.exec(answer.json.result.content[0].text)[1];

  // A story map made by a chat is named by its new ID
  const made = await post(toolCall(1, 'create_map', { name: 'Tea App' }));
  const teaId = idIn(made);
  assert.equal(made.maps, teaId);
  assert.equal(made.tools, 'create_map');
  assert.equal((await post(toolCall(2, 'get_map', { map: `${server.base}/${teaId}` }))).maps, teaId);

  // A copy names the original and the copy
  const copied = await post(toolCall(3, 'copy_map', { map: teaId }));
  const copyId = idIn(copied);
  assert.equal(copied.maps, `${teaId},${copyId}`);

  // A project is written as it is in a link, and each ID is given once for a list of calls
  const started = await post(toolCall(4, 'create_project', { maps: [teaId, copyId] }));
  const projectId = /\/p\/([a-zA-Z0-9_-]+)/.exec(started.json.result.content[0].text)[1];
  assert.equal(started.maps, `p/${projectId}`);
  const several = await post([toolCall(5, 'get_info', { map: teaId }), toolCall(6, 'get_log', { map: teaId }), toolCall(7, 'get_project', { project: projectId })]);
  assert.equal(several.maps, `${teaId},p/${projectId}`);
  // while each call gives its tool, in order
  assert.equal(several.tools, 'get_info,get_log,get_project');

  // A story map that is not there is named too, and a message that is not a tool call names nothing
  assert.equal((await post(toolCall(8, 'get_map', { map: 'none0000' }))).maps, 'none0000');
  const listed = await post({ jsonrpc: '2.0', id: 9, method: 'tools/list' });
  assert.equal(listed.maps, null);
  assert.equal(listed.tools, null);
  // A tool that does not exist is not named
  assert.equal((await post(toolCall(10, 'no_such_tool', { map: teaId }))).tools, null);
});

test('the address only takes a POST, from a chat or from the site itself', async () => {
  const get = await fetch(`${server.base}/mcp`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal((await fetch(`${server.base}/mcp`, { method: 'DELETE' })).status, 405);
  // A page on another site can't use its visitors to call the tools
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://example.com' })).status, 403);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'http://localhost:3000' })).status, 200);
});

test('a body that is not JSON is a parse error', async () => {
  const bad = await post('{not json');
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, -32700);
});

const callAs = (ip, name, args) => post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { 'X-Forwarded-For': ip });
const textOf = (answer) => answer.json.result.content[0].text;
const newMap = async (name) => (await (await fetch(`${server.base}/api/maps`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...smallMap(), name }) })).json()).id;

test('a list of messages counts each one against the limit for the address', async () => {
  const from = { 'X-Forwarded-For': '10.77.0.9' };
  const list = Array.from({ length: 10 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
  // 600 messages a minute: sixty lists of ten use them up, where sixty single requests would not
  for (let i = 0; i < 60; i++) assert.equal((await post(list, from)).status, 200);
  assert.equal((await post(list, from)).status, 429);
  const over = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, from);
  assert.equal(over.status, 429);
  // It says which limit was hit and when to try again
  assert.equal(over.json.error.message, 'This address has sent more than 600 requests in a minute. Wait a minute and try again.');
  // A longer list is refused outright
  const long = await post(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })), { 'X-Forwarded-For': '10.77.0.10' });
  assert.match(long.json.error.message, /up to 10 messages/);
});

test('an address that looks up too many story maps that are not there is refused, even for one that is', async () => {
  const id = await newMap('Guessed at');
  const guesser = '10.77.1.1';
  for (let i = 0; i < 19; i++) assert.match(textOf(await callAs(guesser, 'get_info', { map: `zzzzzz${String(i).padStart(2, '0')}` })), /No story map was found/);
  // A project that is not there counts too
  assert.match(textOf(await callAs(guesser, 'get_project', { project: 'nosuchproject' })), /No project was found/);
  assert.equal((await callAs(guesser, 'get_info', { map: id })).status, 429);
  const blocked = await callAs(guesser, 'get_info', { map: 'zzzzzz99' });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error.message, 'More than 20 story maps or projects that do not exist were asked for from this address in a minute. Check the links, wait a minute and try again.');
  // Another address is not affected, and an ID in the wrong shape is not a lookup
  assert.match(textOf(await callAs('10.77.1.2', 'get_info', { map: id })), /Guessed at/);
  for (let i = 0; i < 25; i++) assert.match(textOf(await callAs('10.77.1.3', 'get_info', { map: 'not an id' })), /Give the ID/);
  assert.match(textOf(await callAs('10.77.1.3', 'get_info', { map: id })), /Guessed at/);
});

test('reads and changes are limited for each story map, whatever address they come from', async () => {
  const busy = await newMap('Busy');
  const quiet = await newMap('Quiet');
  // 120 reads a minute, each from a different address
  for (let i = 0; i < 120; i++) assert.match(textOf(await callAs(`10.78.0.${i + 1}`, 'get_info', { map: busy })), /Busy/);
  assert.equal(textOf(await callAs('10.78.1.1', 'get_info', { map: busy })), 'This story map has been read more than 120 times in a minute. Wait a minute and try again.');
  assert.match(textOf(await callAs('10.78.1.1', 'get_info', { map: quiet })), /Quiet/);
  // Changes have their own count of 60, so a story map that is read a lot can still be changed
  for (let i = 0; i < 60; i++) assert.match(textOf(await callAs(`10.79.0.${i + 1}`, 'rename_map', { map: busy, name: `Busy ${i}` })), /Renamed/);
  assert.match(textOf(await callAs('10.79.1.1', 'rename_map', { map: busy, name: 'Once more' })), /^This story map has been changed more than 60 times in a minute\. Wait a minute and try again\.$/);
  assert.match(textOf(await callAs('10.79.1.1', 'rename_map', { map: quiet, name: 'Quiet two' })), /Renamed/);
});

test('one address can make 30 story maps a minute from a chat', async () => {
  const maker = '10.80.0.1';
  for (let i = 0; i < 30; i++) assert.match(textOf(await callAs(maker, 'create_map', { name: `Made ${i}` })), /^Made the story map/);
  assert.match(textOf(await callAs(maker, 'create_map', { name: 'One too many' })), /^More than 30 new story maps or projects were made from this address in a minute\. Wait a minute and try again\.$/);
  assert.match(textOf(await callAs('10.80.0.2', 'create_map', { name: 'From elsewhere' })), /^Made the story map/);
});
