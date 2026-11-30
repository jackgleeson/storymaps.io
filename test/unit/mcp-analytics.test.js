// Storymaps.io — AGPL-3.0 — see LICENCE for details
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMcpAnalytics, clientSlug } from '../../server/mcp/analytics.js';
import { answerMessage } from '../../server/mcp/protocol.js';

const DAY = Date.UTC(2026, 10, 30, 12);
const make = (options = {}) => {
  const sent = [];
  let time = DAY;
  const analytics = createMcpAnalytics({ send: (name) => sent.push(name), now: () => time, ...options });
  return { analytics, sent, tomorrow: () => { time += 24 * 60 * 60 * 1000; } };
};

test('events are names only, sent on storymaps.io and nowhere else', () => {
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
  const { analytics, sent } = make();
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
  // Nothing about the story map goes with an event
  assert.ok(sent.every(name => !name.includes('abcd1234')));
});
