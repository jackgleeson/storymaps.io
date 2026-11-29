import { describe, test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { smallMap } from '../fixtures.js';
import { startServer } from './server-process.js';

// The MCP server is off unless MCP_ENABLED=true, so no AI chat can read or change a story map by default
const ask = (base, message) => fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) });

for (const [label, env, enabled] of [['off by default', {}, false], ['MCP_ENABLED=true', { MCP_ENABLED: 'true' }, true], ['MCP_ENABLED=false', { MCP_ENABLED: 'false' }, false]]) {
  describe(`the MCP server, ${label}`, () => {
    let server, dataDir, id;
    before(async () => {
      dataDir = await mkdtemp(join(tmpdir(), 'storymaps-test-'));
      server = await startServer(dataDir, env);
      id = (await (await fetch(`${server.base}/api/maps`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...smallMap(), name: 'Switch' }) })).json()).id;
    });
    after(async () => {
      await server.stop();
      await rm(dataDir, { recursive: true, force: true });
    });

    test(enabled ? 'the address answers and a tool reads a story map' : 'the address is a 404 for every message, and the rest of the site works', async () => {
      const messages = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_info', arguments: { map: id } } },
        [{ jsonrpc: '2.0', id: 4, method: 'ping' }],
      ];
      for (const message of messages) {
        const res = await ask(server.base, message);
        if (enabled) {
          assert.equal(res.status, 200);
        } else {
          assert.equal(res.status, 404);
          const body = await res.text();
          assert.match(body, /turned off/);
          assert.doesNotMatch(body, /Switch/);
        }
      }
      if (enabled) {
        const { result } = await (await ask(server.base, messages[2])).json();
        assert.match(result.content[0].text, /Switch/);
      }
      // The story map itself is still served either way
      assert.equal((await fetch(`${server.base}/api/maps/${id}`)).status, 200);
    });
  });
}
