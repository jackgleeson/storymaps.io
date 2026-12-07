// Storymaps.io — AGPL-3.0 — see LICENCE for details
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMcpAnalytics, clientSlug, eventPlace } from '../../server/mcp/analytics.js';
import { answerMessage } from '../../server/mcp/protocol.js';

const DAY = Date.UTC(2026, 10, 30, 12);
const make = (options = {}) => {
  const sent = [];
  const places = [];
  let time = DAY;
  const analytics = createMcpAnalytics({ send: (name, where) => { sent.push(name); places.push(where); }, now: () => time, ...options });
  return { analytics, sent, places, tomorrow: () => { time += 24 * 60 * 60 * 1000; } };
};

test('events are sent on storymaps.io and nowhere else', () => {
  const { analytics, sent } = make();
  analytics.connect('localhost:3000', 'claude-ai');
  analytics.call('maps.example.com', 'get_map', true);
  assert.deepEqual(sent, []);
  analytics.connect('storymaps.io', 'Claude AI');
  analytics.call('storymaps.io', 'get_map', true);
  analytics.call('storymaps.io', 'set_status', false);
  assert.deepEqual(sent, ['mcp-connect', 'mcp-connect-claude-ai', 'mcp-get_map', 'mcp-refused']);
});

test('the name a chat gives for itself is cut down, and only so many different ones count in a day', () => {
  assert.equal(clientSlug('  Claude.AI / Desktop  '), 'claude-ai-desktop');
  assert.equal(clientSlug('x'.repeat(80)).length, 30);
  const { analytics, sent } = make();
  analytics.connect('storymaps.io', '');
  for (let i = 0; i < 25; i++) analytics.connect('storymaps.io', `client ${i}`);
  assert.equal(sent[1], 'mcp-connect-unnamed');
  assert.equal(new Set(sent.filter(name => name.startsWith('mcp-connect-'))).size, 21);
  assert.equal(sent.at(-1), 'mcp-connect-other');
});

test('a day takes only so many events, and the next day starts again', () => {
  const { analytics, sent, tomorrow } = make({ dailyCap: 3 });
  for (let i = 0; i < 10; i++) analytics.call('storymaps.io', 'get_map', true);
  assert.equal(sent.length, 3);
  tomorrow();
  analytics.call('storymaps.io', 'get_map', true);
  assert.equal(sent.length, 4);
});

test('a send that throws never reaches the chat', () => {
  const analytics = createMcpAnalytics({ send: () => { throw new Error('down'); }, now: () => DAY });
  assert.doesNotThrow(() => analytics.call('storymaps.io', 'get_map', true));
});

test('the server counts a connect, a call that worked and a call that was refused', async () => {
  const { analytics, sent, places } = make();
  const tools = [
    { name: 'get_map', inputSchema: { properties: { map: {} } }, annotations: { readOnlyHint: true }, run: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
    { name: 'set_status', inputSchema: { properties: { map: {} } }, annotations: {}, run: async () => ({ content: [{ type: 'text', text: 'locked' }], isError: true }) },
  ];
  const options = { host: 'storymaps.io', tools, req: { headers: {} } };
  const ask = (method, params) => answerMessage({ mcpAnalytics: analytics }, { jsonrpc: '2.0', id: 1, method, params }, options);
  await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-ai', version: '1' } });
  await ask('tools/list');
  await ask('tools/call', { name: 'get_map', arguments: { map: 'abcd1234' } });
  await ask('tools/call', { name: 'set_status', arguments: { map: 'abcd1234' } });
  assert.deepEqual(sent, ['mcp-connect', 'mcp-connect-claude-ai', 'mcp-get_map', 'mcp-refused']);
  // The ID is never part of a name. It goes with a call, and a connect has none.
  assert.ok(sent.every(name => !name.includes('abcd1234')));
  assert.deepEqual(places, [undefined, undefined, { map: 'abcd1234' }, { map: 'abcd1234' }]);
});

test('a call goes with the story map it names, or else the project, and nothing else from it', async () => {
  const { analytics, places } = make();
  const tools = [{ name: 'any', inputSchema: { properties: { map: {}, project: {}, maps: {}, name: {} } }, annotations: { readOnlyHint: true }, run: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }];
  const options = { host: 'storymaps.io', tools, req: { headers: {} } };
  const call = (args) => answerMessage({ mcpAnalytics: analytics }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'any', arguments: args } }, options);
  await call({ map: 'https://storymaps.io/p/proj1/abcd1234#card-x', project: 'proj1' });
  await call({ project: 'https://storymaps.io/p/proj1', maps: ['abcd1234'] });
  await call({ name: 'A new story map' });
  await call({ map: 'not an id <script>' });
  assert.deepEqual(places, [{ map: 'abcd1234' }, { project: 'proj1' }, undefined, undefined]);
});

test('the ID is the page of an event and a property of it', () => {
  assert.deepEqual(eventPlace({ map: 'abcd1234' }), { url: '/mcp/abcd1234', data: { map: 'abcd1234' } });
  assert.deepEqual(eventPlace({ project: 'proj1' }), { url: '/mcp/p/proj1', data: { project: 'proj1' } });
  assert.deepEqual(eventPlace(), { url: '/mcp' });
});
