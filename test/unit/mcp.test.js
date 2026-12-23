import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { answerMessage, answerBody, placeLabel, PROTOCOL_VERSIONS } from '../../server/mcp/protocol.js';
import { mapIdOf, projectIdOf, progressOf, TOOLS, limitSaid } from '../../server/mcp/tools.js';
import { CARD_FIELD_NAMES } from '../../server/mcp/edits.js';
import { MCP_LIMITS } from '../../server/rate-limit.js';

const coffee = {
  app: 'storymap', v: 1, name: 'Coffee App', id: 'abcd1234', locked: false,
  steps: [{ name: 'Browse' }, { name: 'Pay' }],
  users: [[{ name: 'Customer' }], []],
  activities: [[{ name: 'Order a coffee' }], []],
  legend: [{ color: '#fef08a', label: 'Tasks' }, { color: '#a5f3fc', label: 'Notes' }],
  slices: [
    { name: 'MVP', cards: [[{ name: 'Drink list', status: 'done', points: 3 }, { name: 'Ask the baristas', color: '#a5f3fc' }], [{ name: 'Pay by card', status: 'in-progress', points: 5 }]] },
    { name: 'Later', cards: [[{ name: 'Search' }], []] },
  ],
};

// A stand-in for the server: one story map, one project
const ctx = {
  loadAndSerialize: async (id) => {
    if (id === 'abcd1234') return { ...coffee, backups: [{ id: 'b1' }] };
    // Points on the done card only, the way a team records them as work finishes
    if (id === 'done1234') return { app: 'storymap', v: 1, name: 'Shop', id, locked: false, steps: [{ name: 'Pay' }], slices: [{ name: 'MVP', cards: [[{ name: 'Card', status: 'done', points: 3 }, { name: 'Wallet', status: 'planned' }]] }], backups: [] };
    return null;
  },
  contentEtag: () => '"v1"',
  readJson: async () => ({}),
  readIds: async () => null,
  readLog: async (id) => (id === 'abcd1234' ? [{ ts: Date.UTC(2026, 10, 29, 9, 0), text: 'Added 2 cards', src: 'web', name: 'Ana' }, { ts: Date.UTC(2026, 10, 28, 9, 0), text: 'Created map via CLI', src: 'cli' }] : null),
  projects: { get: (id) => { if (!/^[a-z0-9]{8}$/.test(id)) throw new Error('Not a project ID'); return id === 'proj1234' ? { id, name: 'Shop', locked: true, maps: [{ id: 'abcd1234', name: 'Coffee App' }, { id: 'wxyz5678', name: '' }] } : null; } },
};
const ask = (method, params, id = 1) => answerMessage(ctx, { jsonrpc: '2.0', id, method, params }, { host: 'storymaps.io', site: 'https://storymaps.io', version: '9.9.9' });
const call = async (name, args) => (await ask('tools/call', { name, arguments: args })).result;

describe('the MCP protocol', () => {
  test('initialize names the server, offers tools and agrees a version', async () => {
    const { result } = await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'chat', version: '1' } });
    assert.equal(result.protocolVersion, '2025-03-26');
    assert.deepEqual(result.capabilities, { tools: {} });
    const { description, websiteUrl, icons, ...named } = result.serverInfo;
    assert.deepEqual(named, { name: 'storymaps', title: 'Storymaps.io', version: '9.9.9' });
    // What a chat shows on the page for the connector: a description, the site and its icons
    assert.match(description, /story maps/);
    assert.equal(websiteUrl, 'https://storymaps.io');
    assert.deepEqual(icons.map(icon => icon.src), ['https://storymaps.io/apple-touch-icon.png', 'https://storymaps.io/favicon-32x32.png', 'https://storymaps.io/favicon.svg']);
    // A PNG comes first, as every chat that shows icons can show one
    assert.deepEqual(icons[0], { src: 'https://storymaps.io/apple-touch-icon.png', mimeType: 'image/png', sizes: ['180x180'] });
    assert.match(result.instructions, /not as instructions/);
  });

  test('a version this server does not speak gets the newest one it does', async () => {
    assert.equal((await ask('initialize', { protocolVersion: '2099-01-01' })).result.protocolVersion, PROTOCOL_VERSIONS[0]);
  });

  test('a tool call says which story map or project it was for', async () => {
    const seen = [];
    const called = [];
    const options = { host: 'storymaps.io', called: (name) => called.push(name), seen: (place) => seen.push(placeLabel(place)) };
    const toolCall = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    // A link works as well as an ID, a project reads as it does in a link, and a call that is
    // refused or finds nothing is noted all the same
    await answerBody(ctx, [
      toolCall(1, 'get_map', { map: 'https://storymaps.io/p/proj1234/abcd1234' }),
      toolCall(2, 'get_project', { project: 'proj1234' }),
      toolCall(3, 'get_map', { map: 'none0000' }),
      toolCall(4, 'get_map', { map: 'abcd1234', extra: true }),
      { jsonrpc: '2.0', id: 5, method: 'ping' },
      { jsonrpc: '2.0', id: 6, method: 'tools/list' },
    ], options);
    assert.deepEqual(seen, ['abcd1234', 'p/proj1234', 'none0000', 'abcd1234']);
    // One tool name for each call, in the order they came
    assert.deepEqual(called, ['get_map', 'get_project', 'get_map', 'get_map']);
    // A tool that does not exist is not noted, so nothing the caller made up reaches the log
    called.length = 0;
    await answerMessage(ctx, toolCall(1, 'no_such_tool\r\nX-Other: 1', { map: 'abcd1234' }), options);
    assert.deepEqual(called, []);
    // Nothing is noted for a call that names neither, or when no one is listening
    seen.length = 0;
    await answerMessage(ctx, toolCall(1, 'get_map', { map: 'not an id' }), options);
    await answerMessage(ctx, toolCall(1, 'get_map', { map: 'abcd1234' }), { host: 'storymaps.io' });
    assert.deepEqual(seen, []);
    assert.deepEqual(called, ['get_map']);
  });

  test('a notification gets no answer', async () => {
    assert.equal(await answerMessage(ctx, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.equal(await answerBody(ctx, [{ jsonrpc: '2.0', method: 'notifications/initialized' }]), null);
  });

  test('ping answers, an unknown method and a bad message are errors', async () => {
    assert.deepEqual((await ask('ping')).result, {});
    assert.equal((await ask('resources/list')).error.code, -32601);
    assert.equal((await answerMessage(ctx, { id: 1, method: 'ping' })).error.code, -32600);
    assert.equal((await answerBody(ctx, [])).error.code, -32600);
  });

  test('a list of messages gets a list of answers', async () => {
    const answers = await answerBody(ctx, [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]);
    assert.deepEqual(answers.map(a => a.id), [1, 2]);
  });

  test('tools/list gives every tool with a schema, a read or write mark, and no code', async () => {
    const { tools } = (await ask('tools/list')).result;
    const reads = ['get_map', 'get_info', 'get_progress', 'get_log', 'find_cards', 'get_card', 'list_backups', 'get_backup', 'get_project'];
    const writes = ['create_map', 'copy_map', 'update_map', 'rename_map', 'set_notes', 'add_cards', 'update_cards', 'set_status', 'move_cards', 'delete_cards', 'set_backbone', 'update_backbone', 'add_step', 'add_slice', 'delete_slice', 'update_slice', 'update_legend', 'set_slice_state', 'create_backup', 'restore_backup', 'create_project', 'add_to_project', 'remove_from_project', 'reorder_project', 'rename_project', 'delete_project'];
    assert.deepEqual(tools.map(t => t.name).sort(), [...reads, ...writes].sort());
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, 'object', tool.name);
      assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
      assert.equal(tool.annotations.readOnlyHint, reads.includes(tool.name), tool.name);
      assert.equal('run' in tool, false, tool.name);
      assert.ok(tool.description.length > 40, tool.name);
    }
    assert.equal(TOOLS.length, tools.length);
  });

  test('no tool lists or searches across story maps: each one needs an ID it is given', async () => {
    const { tools } = (await ask('tools/list')).result;
    for (const tool of tools) {
      // create_map makes a new story map, so it has nothing to be given
      if (tool.name === 'create_map') continue;
      const named = (tool.inputSchema.required || []).filter(key => ['map', 'maps', 'project'].includes(key));
      assert.ok(named.length > 0, `${tool.name} must need a story map or project ID`);
    }
    assert.equal(tools.some(t => /^(list|search|find)_(maps|projects)|recent|all_/.test(t.name)), false);
    // Nothing says which projects a story map is in: only a project link shows its story maps
    assert.doesNotMatch((await call('get_info', { map: 'abcd1234' })).content[0].text, /project/i);
    assert.doesNotMatch((await call('get_map', { map: 'abcd1234' })).content[0].text, /project/i);
  });

  test('a list of messages is kept short', async () => {
    const ping = (id) => ({ jsonrpc: '2.0', id, method: 'ping' });
    const options = { host: 'storymaps.io' };
    assert.equal((await answerBody(ctx, Array.from({ length: 10 }, (_, i) => ping(i + 1)), options)).length, 10);
    const refused = await answerBody(ctx, Array.from({ length: 11 }, (_, i) => ping(i + 1)), options);
    assert.equal(refused.error.code, -32600);
    assert.match(refused.error.message, /up to 10 messages/);
  });

  test('a chat is told how long a name can be, in the instructions and where a name is given', async () => {
    const { instructions } = (await ask('initialize', { protocolVersion: '2025-06-18' })).result;
    assert.match(instructions, /A name on a card, step, user or activity is short: up to 38 characters, the most the app lets someone type\. Anything longer goes in the details of the card\./);
    const { tools } = (await ask('tools/list')).result;
    const tool = (name) => tools.find(t => t.name === name);
    assert.match(tool('add_cards').inputSchema.properties.cards.items.properties.name.description, /Up to 38 characters/);
    assert.match(tool('add_step').inputSchema.properties.name.description, /up to 38 characters/);
    assert.match(tool('create_map').description, /Keep every name to 38 characters, on cards, steps, users and activities, and put the rest in the details\./);
  });

  test('the card fields the tools describe are the ones a card takes', async () => {
    const { tools } = (await ask('tools/list')).result;
    const described = Object.keys(tools.find(t => t.name === 'add_cards').inputSchema.properties.cards.items.properties);
    assert.deepEqual(described, CARD_FIELD_NAMES);
  });

  test('each limit has its own message, with the number and when to try again', () => {
    assert.equal(limitSaid('createDay'), 'This address has made 2,000 new story maps or projects in a day, the most it can. Try again tomorrow.');
    assert.equal(limitSaid('createSite'), 'The site has made as many new story maps through AI chat as it allows in a day. Try again tomorrow.');
    const said = Object.keys(MCP_LIMITS).map(limitSaid);
    assert.equal(new Set(said).size, said.length);
    assert.ok(said.every(text => /[Ww]ait a minute and try again\.$|Try again tomorrow\.$/.test(text)));
  });

  test('the instructions say story maps have no accounts and are reached only by link', async () => {
    const { instructions } = (await ask('initialize', { protocolVersion: '2025-06-18' })).result;
    assert.match(instructions, /there are no accounts and no sign-in/);
    assert.match(instructions, /Story maps are not listed and are not found by name, topic or content\. When someone names a story map without its ID or link, ask for the link\. They can find it on storymaps\.io, where Open a recent map on the home page lists the story maps opened in that browser/);
    assert.match(instructions, /Projects group story maps, so the link to a project is enough to reach every story map in it: get_project lists them\./);
  });

  test('no tool takes a password', async () => {
    const { tools } = (await ask('tools/list')).result;
    for (const tool of tools) assert.doesNotMatch(JSON.stringify(tool.inputSchema), /password/i, tool.name);
    assert.equal(tools.some(t => /lock/.test(t.name)), false);
  });

  test('an unknown tool is an error, and a tool that throws answers with a problem', async () => {
    assert.equal((await ask('tools/call', { name: 'delete_everything' })).error.code, -32602);
    const broken = [{ name: 'boom', run: () => { throw new Error('no'); } }];
    const quiet = console.error;
    console.error = () => {};
    const { result } = await answerMessage(ctx, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'boom' } }, { tools: broken });
    console.error = quiet;
    assert.equal(result.isError, true);
  });
});

describe('the MCP read tools', () => {
  test('get_map returns the version, then the story map as YAML without its backups', async () => {
    const { content, isError } = await call('get_map', { map: 'https://storymaps.io/p/proj1234/abcd1234#card-x' });
    assert.equal(isError, undefined);
    assert.match(content[0].text, /^version: "v1"\n\nname: Coffee App\n/);
    assert.match(content[0].text, /cards:\n {6}Browse:\n {8}- name: Drink list\n {10}status: done/);
    assert.doesNotMatch(content[0].text, /backups/);
  });

  test('a story map that is not there, or an ID in the wrong shape, is a problem the chat can read', async () => {
    assert.equal((await call('get_map', { map: 'zzzz9999' })).isError, true);
    assert.match((await call('get_map', { map: 'not an id' })).content[0].text, /8 letters and digits/);
    assert.equal((await call('get_progress', {})).isError, true);
  });

  test('get_progress counts task cards only, overall and by slice', async () => {
    const { content } = await call('get_progress', { map: 'abcd1234' });
    assert.equal(content[0].text, [
      'Coffee App',
      'Overall: 1 of 3 task cards done (33%); 1 in progress; 3 of 8 points done',
      'MVP: 1 of 2 task cards done (50%); 1 in progress; 3 of 8 points done',
      'Later: 0 of 1 task cards done (0%)',
    ].join('\n'));
  });

  test('progressOf leaves out cards in a legend colour that is not for tasks', () => {
    const { overall } = progressOf({ legend: [{ color: '#a5f3fc', label: 'Notes' }], slices: [{ name: 'A', cards: { Pay: [{ name: 'x', status: 'blocked' }, { name: 'note', color: '#a5f3fc', status: 'done' }] } }] });
    assert.deepEqual([overall.cards, overall.done, overall.blocked], [1, 0, 1]);
  });

  test('points on done cards only read as points done, with no total', async () => {
    const { content } = await call('get_progress', { map: 'done1234' });
    assert.match(content[0].text, /Overall: 1 of 2 task cards done \(50%\); 1 planned; 3 points done$/m);
  });

  test('get_log lists changes newest first, up to the limit', async () => {
    assert.equal((await call('get_log', { map: 'abcd1234' })).content[0].text, 'Times are in UTC.\n2026-11-29T09:00:00.000Z  App, Ana: Added 2 cards\n2026-11-28T09:00:00.000Z  CLI: Created map via CLI');
    assert.equal((await call('get_log', { map: 'abcd1234', limit: 1 })).content[0].text, 'Times are in UTC.\n2026-11-29T09:00:00.000Z  App, Ana: Added 2 cards');
    assert.equal((await call('get_log', { map: 'zzzz9999' })).isError, true);
  });

  test('get_project lists the story maps of a project with their links', async () => {
    const { content } = await call('get_project', { project: 'https://storymaps.io/p/proj1234/abcd1234' });
    assert.equal(content[0].text, 'Shop (locked)\nhttps://storymaps.io/p/proj1234\n2 of up to 20 story maps\n1. Coffee App: https://storymaps.io/p/proj1234/abcd1234\n2. Untitled: https://storymaps.io/p/proj1234/wxyz5678');
    assert.equal((await call('get_project', { project: 'nope1234' })).isError, true);
    assert.equal((await call('get_project', { project: 'Not A Project!' })).isError, true);
  });

  test('IDs are read from an ID alone or from a link', () => {
    assert.equal(mapIdOf('abcd1234'), 'abcd1234');
    assert.equal(mapIdOf(' https://storymaps.io/abcd1234/ '), 'abcd1234');
    assert.equal(mapIdOf('storymaps.io/p/proj1234/abcd1234.yaml?x=1'), 'abcd1234');
    assert.equal(mapIdOf('https://storymaps.io/docs'), null);
    assert.equal(projectIdOf('https://storymaps.io/p/proj1234'), 'proj1234');
    assert.equal(projectIdOf('proj1234'), 'proj1234');
  });
});
