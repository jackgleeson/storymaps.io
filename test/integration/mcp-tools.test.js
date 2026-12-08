import { test, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startServer } from './server-process.js';
import { NEW_MAP_TEMPLATE } from '../../server/mcp/tools.js';

// Every tool of the MCP server, called the way an AI chat calls it, against the real server

let dataDir;
let server;
before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'storymaps-mcp-tools-'));
  server = await startServer(dataDir, { MCP_ENABLED: 'true' });
});
after(async () => {
  await server?.stop();
  await rm(dataDir, { recursive: true, force: true });
});

// Each test comes from its own address, so the limit on new maps from one address isn't reached
let address = 0;
const from = () => `10.9.${Math.floor(++address / 250)}.${address % 250 + 1}`;

const call = async (name, args, ip = from()) => {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = await res.json();
  return { text: result.content[0].text, isError: !!result.isError };
};
const ok = async (name, args) => {
  const answer = await call(name, args);
  assert.equal(answer.isError, false, `${name}: ${answer.text}`);
  return answer.text;
};
const refused = async (name, args, pattern) => {
  const answer = await call(name, args);
  assert.equal(answer.isError, true, `${name} should be refused: ${answer.text}`);
  if (pattern) assert.match(answer.text, pattern);
  return answer.text;
};

const LIBRARY = `name: Library app
users:
  - name: Reader
    step: Search
activities:
  - name: Find a book
    step: Search
steps:
  - Search
  - Reserve
  - Return
legend:
  - color: "#fef08a"
    label: Tasks
  - color: "#bef264"
    label: Questions
slices:
  - name: First release
    cards:
      Search:
        - name: Search by title
          status: done
          points: 3
      Reserve:
        - name: Reserve a book
          status: planned
          points: 5
        - name: Send a reminder
  - name: Later
    cards:
      Search:
        - name: Send a reminder
      Reserve:
        - name: How long is a book held?
          color: "#bef264"
notes: First notes
`;

const idIn = (text) => /\/([a-z0-9]{8})(?:\s|$)/.exec(text)[1];
const makeLibrary = async (name) => idIn(await ok('create_map', { yaml: LIBRARY, ...(name && { name }) }));
const cardId = async (map, filter) => /id: ([a-z0-9]+)/.exec(await ok('find_cards', { map, ...filter }))[1];
const versionOf = (text) => /version: "([0-9a-f]+)"/.exec(text)[1];
const hash = (password) => createHash('sha256').update(password).digest('hex');
const post = (path, body) => fetch(`${server.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const lockMap = async (id) => assert.equal((await post(`/api/lock/${id}`, { passwordHash: hash('tea and biscuits') })).status, 200);

test('create_map makes a story map from YAML or from a name, and get_map reads it back', async () => {
  const id = await makeLibrary();
  const yaml = await ok('get_map', { map: id });
  assert.match(yaml, /^version: "[0-9a-f]+"\n\nname: Library app\n/);
  assert.match(yaml, /- name: How long is a book held\?\n\s+color: "#bef264"/);
  assert.match(yaml, /notes: First notes/);

  const json = await ok('get_map', { map: id, format: 'json' });
  assert.equal(JSON.parse(json.slice(json.indexOf('{'))).slices[0].cards[1][0].name, 'Reserve a book');
  assert.match(await ok('get_map', { map: id, format: 'csv' }), /Search by title/);

  const named = await ok('create_map', { name: 'Blank one' });
  assert.match(named, /^Made the story map "Blank one"\./);
  assert.match(await ok('get_map', { map: idIn(named) }), /name: Blank one\n[\s\S]*New Step[\s\S]*- name: New Task\n/);

  assert.match(await ok('get_log', { map: id }), /^Times are in UTC\.\n\S+  AI chat: Created map$/);
  // YAML with no legend still gets the legend the app starts with, and update_map keeps a legend
  const bare = idIn(await ok('create_map', { yaml: 'name: Bare\nsteps:\n  - Arrive\nslices:\n  - name: MVP\n    cards:\n      Arrive:\n        - name: Buy a ticket\n' }));
  const bareYaml = await ok('get_map', { map: bare });
  assert.match(bareYaml, /legend:\n  - color: "#fef08a"\n    label: Tasks[\s\S]*label: Edge cases/);
  await ok('update_map', { map: bare, version: versionOf(bareYaml), yaml: 'name: Bare two\nsteps:\n  - Arrive\nslices:\n  - name: MVP\n    cards:\n      Arrive:\n        - name: Buy a ticket\n' });
  assert.match(await ok('get_map', { map: bare }), /name: Bare two\n[\s\S]*label: Edge cases/);
  assert.equal(idIn(await ok('create_map', { yaml: NEW_MAP_TEMPLATE })).length, 8);

  await refused('create_map', {}, /Give a name/);
  await refused('create_map', { yaml: 'name: No steps\nslices: []\n' }, /The YAML has problems[\s\S]*steps/);
  await refused('create_map', { yaml: 'name: [unclosed' }, /could not be read/);
});

test('get_info gives the facts about a story map', async () => {
  const id = await makeLibrary();
  const info = await ok('get_info', { map: id });
  assert.match(info, /^Name: Library app\nLink: http:\/\/localhost:\d+\/[a-z0-9]{8}\nID: [a-z0-9]{8}\nLocked: no\nMade: 20/);
  assert.match(info, /Users: 1\nActivities: 1\nSteps: 3\nSlices: 2\n- First release: 3 cards\n- Later: 2 cards\nCards in slices: 5\nPartials: 0/);
  assert.match(info, /Legend:\n- Tasks \(#fef08a\)\n- Questions \(#bef264\)\nNotes: 11 characters\nBackups: 0/);
  assert.match(info, /Download: \S+\.yaml, \S+\.json, \S+\.csv\nversion: "/);
  assert.match(await ok('get_progress', { map: id }), /Overall: 1 of 4 task cards done \(25%\); 1 planned; 3 of 8 points done/);
});

test('set_backbone names the steps an import leaves blank, sets users and activities, and keeps every card', async () => {
  const yaml = `name: Import
steps:
  - "[0]"
  - "[1]"
  - "[2]"
  - "[3]"
slices:
  - name: Imported
    cards:
      "[0]":
        - name: Drink list
        - name: Pay by card
      "[1]":
        - name: Choose size
      "[2]":
        - name: Order summary
      "[3]":
        - name: Notify when ready
`;
  const id = idIn(await ok('create_map', { yaml }));
  assert.match(await ok('get_info', { map: id }), /Steps: 4\n/);

  const set = await ok('set_backbone', {
    map: id,
    steps: ['Browse Menu', 'Pay', 'Pick Up Order'],
    users: [{ name: 'Customer', step: 'Browse Menu' }],
    activities: [{ name: 'Order coffee', step: 'Browse Menu' }, { name: 'Collect coffee', step: 'Pick Up Order' }],
  });
  assert.match(set, /^Set the backbone: 3 steps, 1 user, 2 activities\.\nSteps, in order: "Browse Menu", "Pay", "Pick Up Order"\.\n1 step with no name was removed\. Anything under it is now under the first step\.\nCards that were under a step with no name are still under it, by chance and not by choice\./);

  const map = await ok('get_map', { map: id });
  assert.match(map, /users:\n  - name: Customer\n    step: Browse Menu\nactivities:\n  - name: Order coffee\n    step: Browse Menu\n  - name: Collect coffee\n    step: Pick Up Order\nsteps:\n  - Browse Menu\n  - Pay\n  - Pick Up Order\n/);
  // All five cards are still there, the one from the removed step now under the first
  assert.match(await ok('find_cards', { map: id }), /^5 cards/);
  assert.match(await ok('find_cards', { map: id, step: 'Browse Menu' }), /^3 cards\n- Drink list[^\n]*\n- Pay by card[^\n]*\n- Notify when ready/);

  // The chat then places the cards
  await ok('move_cards', { map: id, cards: [{ name: 'Pay by card' }], to_step: 'Pay' });
  await ok('move_cards', { map: id, cards: [{ name: 'Notify when ready' }], to_step: 'Pick Up Order' });
  assert.match(await ok('find_cards', { map: id, step: 'Pick Up Order' }), /^2 cards\n- Order summary[^\n]*\n- Notify when ready/);
  assert.match(await ok('get_log', { map: id }), /AI chat: Set the backbone \(3 steps, 1 user, 2 activities\)/);

  await refused('set_backbone', { map: id, steps: ['Browse Menu', 'Pay'] }, /The step "Pick Up Order" is on the story map and not in the list/);
  await refused('set_backbone', { map: id }, /Give the steps, the users or the activities to set/);

  // One change to the backbone that is now there
  const changed = await ok('update_backbone', { map: id, steps: [{ name: 'Pay', set: { name: 'Checkout' } }], add_users: [{ name: 'Barista', step: 'Pick Up Order' }], activities: [{ name: 'Collect coffee', set: { name: 'Collect the order' } }] });
  assert.match(changed, /^Changed the backbone: 1 step renamed, 1 user added, 1 activity changed\./);
  const after = await ok('get_map', { map: id });
  assert.match(after, /users:\n  - name: Customer\n    step: Browse Menu\n  - name: Barista\n    step: Pick Up Order\nactivities:\n  - name: Order coffee\n    step: Browse Menu\n  - name: Collect the order\n    step: Pick Up Order\nsteps:\n  - Browse Menu\n  - Checkout\n  - Pick Up Order\n/);
  assert.match(await ok('find_cards', { map: id, step: 'Checkout' }), /^2 cards\n- Choose size[^\n]*\n- Pay by card/);
  await refused('update_backbone', { map: id, steps: [{ name: 'Pay', set: { name: 'Till' } }] }, /No step is named "Pay"/);
});

test('find_cards finds cards and gives their IDs and links', async () => {
  const id = await makeLibrary();
  const all = await ok('find_cards', { map: id });
  assert.match(all, /^5 cards\n- Search by title \| id: [a-z0-9]+ \| slice: First release \| step: Search \| status: done \| points: 3 \| http:\S+#card-[a-z0-9]+\n/);
  assert.match(await ok('find_cards', { map: id, status: 'planned' }), /^1 card\n- Reserve a book/);
  assert.match(await ok('find_cards', { map: id, legend: 'Questions' }), /^1 card\n- How long is a book held\?/);
  assert.match(await ok('find_cards', { map: id, text: 'reminder', slice: 'Later' }), /^1 card\n/);
  assert.equal(await ok('find_cards', { map: id, tag: 'nothing' }), 'No cards match.');
  assert.match(await ok('find_cards', { map: id, limit: 2 }), /3 more cards match/);
  await refused('find_cards', { map: id, step: 'Pay' }, /No step is named "Pay"/);
});

test('get_card reads one card in full, by its link or its id', async () => {
  const id = await makeLibrary();
  const card = await cardId(id, { legend: 'Questions' });
  await ok('update_cards', { map: id, cards: [{ id: card, set: { details: 'Ask the **librarians**.\n\n- two weeks\n- a month', url: 'https://example.org/T1', tags: ['policy'] } }] });

  const link = `${server.base}/${id}#card-${card}`;
  const full = await ok('get_card', { map: link, card: link });
  assert.equal(full, `Name: How long is a book held?\nID: ${card}\nSlice: Later\nStep: Reserve\nTags: policy\nLegend: Questions\nLink on the card: https://example.org/T1\nLink to the card: ${link}\nDetails:\nAsk the **librarians**.\n\n- two weeks\n- a month`);
  assert.equal(await ok('get_card', { card, map: id }), full);

  // A card with nothing more than a name and a status
  const plain = await ok('get_card', { card: await cardId(id, { status: 'planned' }), map: id });
  assert.match(plain, /^Name: Reserve a book\nID: [a-z0-9]+\nSlice: First release\nStep: Reserve\nStatus: planned\nPoints: 5\nLink to the card: \S+\nDetails: none$/);

  // The list shows the legend entry and the link on the card too, with no details
  assert.match(await ok('find_cards', { map: id, legend: 'Questions' }), /^1 card\n- How long is a book held\? \| id: [a-z0-9]+ \| slice: Later \| step: Reserve \| tags: policy \| legend: Questions \| url: https:\/\/example\.org\/T1 \| http:\S+#card-[a-z0-9]+$/);

  // A step name with a line break in it, as old story maps have, stays on one line
  const old = idIn(await ok('create_map', { yaml: 'name: Old\nsteps:\n  - "Set up\\n(build, run)"\nslices:\n  - name: V1\n    cards:\n      "Set up\\n(build, run)":\n        - name: Make a rule\n' }));
  assert.match(await ok('find_cards', { map: old }), /^1 card\n- Make a rule \| id: [a-z0-9]+ \| slice: V1 \| step: Set up \(build, run\) \| http:\S+$/);
  assert.match(await ok('get_card', { map: old, card: await cardId(old, {}) }), /\nStep: Set up \(build, run\)\n/);

  await refused('get_card', { card }, /Give the ID of the story map/);
  await refused('get_card', { map: id, card: 'not a card!' }, /Give the link to the card/);
  await refused('get_card', { card: 'zzzzzzzz', map: id }, /No card in the slices of that story map has the id "zzzzzzzz"/);
  await refused('get_card', { map: `${server.base}/zzzzzzzz#card-${card}`, card }, /No story map was found/);
});

test('set_status marks cards by ID or by name, and a shared name is refused until it is clear', async () => {
  const id = await makeLibrary();
  const reserve = await cardId(id, { text: 'Reserve a book' });
  const done = await ok('set_status', { map: id, cards: [{ id: reserve }, { name: 'How long is a book held?' }], status: 'done' });
  assert.match(done, /^Set 2 cards to done\.\n- Reserve a book \| id: \S+ \| slice: First release \| step: Reserve \| status: done/);
  assert.match(done, /A backup was taken first: [0-9a-f]+\.\nversion: "[0-9a-f]+"\nhttp/);
  // The card kept its ID through the change, so links to it still work
  assert.equal(await cardId(id, { text: 'Reserve a book' }), reserve);

  await refused('set_status', { map: id, cards: [{ name: 'Send a reminder' }], status: 'done' }, /2 cards are named "Send a reminder":\n- \[[a-z0-9]+\] "Send a reminder" in slice "First release", step "Reserve"/);
  await ok('set_status', { map: id, cards: [{ name: 'Send a reminder', slice: 'Later' }], status: 'blocked' });
  assert.match(await ok('get_progress', { map: id }), /Later: 0 of 1 task cards done \(0%\); 1 blocked/);
  assert.match(await ok('set_status', { map: id, cards: [{ id: reserve }], status: 'done' }), /Nothing was different/);
  assert.match(await ok('set_status', { map: id, cards: [{ id: reserve }], status: 'none' }), /Set 1 card to no status/);
  await refused('set_status', { map: id, cards: [{ id: 'nope' }], status: 'done' }, /No card has the id/);
  // The log words it as the app does, and a change that made no difference adds nothing
  const log = await ok('get_log', { map: id });
  assert.match(log, /AI chat: Changed card status "Reserve a book"\n\S+  AI chat: Changed card status "Send a reminder"\n\S+  AI chat: Changed status of 2 cards/);
  assert.equal(log.split('Changed').length - 1, 3);
});

test('add_cards, update_cards, move_cards and delete_cards change only the cards named', async () => {
  const id = await makeLibrary();
  const added = await ok('add_cards', { map: id, slice: 'Later', step: 'Return', cards: [{ name: 'Scan the barcode', points: 3, tags: ['hardware'] }, { name: 'What if a book is damaged?', legend: 'Questions', details: 'Ask the **librarians**.' }] });
  assert.match(added, /^Added 2 cards\.\n- Scan the barcode \| id: \S+ \| slice: Later \| step: Return \| points: 3 \| tags: hardware \|/);
  const scan = /Scan the barcode \| id: ([a-z0-9]+)/.exec(added)[1];
  assert.match(await ok('get_map', { map: id }), /- name: What if a book is damaged\?\n\s+details: Ask the \*\*librarians\*\*\.\n\s+color: "#bef264"/);

  const changed = await ok('update_cards', { map: id, cards: [{ id: scan, set: { name: 'Scan the barcode to check in', status: 'in-progress', url: 'example.com/scanners' } }] });
  assert.match(changed, /^Changed 1 card\.\n- Scan the barcode to check in \| id: \S+ \| slice: Later \| step: Return \| status: in-progress \| points: 3 \| tags: hardware/);
  assert.match(await ok('get_map', { map: id }), /url: https:\/\/example\.com\/scanners/);
  await refused('update_cards', { map: id, cards: [{ id: scan, set: { status: 'finished' } }] }, /The status is one of/);

  const moved = await ok('move_cards', { map: id, cards: [{ name: 'Scan the barcode to check in' }], to_slice: 'First release' });
  assert.match(moved, /^Moved 1 card\.\n- Scan the barcode to check in \| id: \S+ \| slice: First release \| step: Return/);
  await refused('move_cards', { map: id, cards: [{ name: 'Search by title' }] }, /Say which slice or step/);

  const gone = await ok('delete_cards', { map: id, cards: [{ name: 'What if a book is damaged?' }, { name: 'Search by title' }] });
  assert.match(gone, /^Deleted 2 cards\.\n- What if a book is damaged\? \| slice: Later \| step: Return\n- Search by title \| slice: First release \| step: Search/);
  assert.match(await ok('find_cards', { map: id }), /^5 cards/);
  await refused('add_cards', { map: id, step: 'Return', cards: [{ name: 'No slice named' }] }, /Say which slice/);
});

test('a slice gets a goal and a target date, which the reads then show', async () => {
  const id = await makeLibrary();
  assert.match(await ok('add_slice', { map: id, name: 'Someday', goal: 'Lend e-books too', date: '2027-09-30' }), /^Added the slice "Someday"\./);
  const set = await ok('update_slice', { map: id, slice: 'First release', goal: 'Find a book and borrow it', date: '2027-03-31' });
  assert.match(set, /Set the goal of the slice "First release": Find a book and borrow it\nSet the target date of the slice "First release" to 2027-03-31\./);
  const yaml = await ok('get_map', { map: id });
  assert.match(yaml, /name: First release\n\s+goal: Find a book and borrow it\n\s+targetDate: "?2027-03-31"?/);
  assert.match(yaml, /name: Someday\n\s+goal: Lend e-books too\n\s+targetDate: "?2027-09-30"?/);
  assert.match(await ok('get_info', { map: id }), /- First release: \d+ cards, target date 2027-03-31, goal: Find a book and borrow it/);
  assert.match(await ok('get_progress', { map: id }), /First release: .*target date 2027-03-31; goal: Find a book and borrow it/);
  assert.match(await ok('update_slice', { map: id, slice: 'First release', name: 'MVP', date: '' }), /Renamed the slice to "MVP"\.\nCleared the target date of the slice "MVP"\./);
  assert.match(await ok('get_log', { map: id }), /AI chat: Changed slice "MVP": name, target date/);
  await refused('update_slice', { map: id, slice: 'MVP', date: 'soon' }, /Give the date as YYYY-MM-DD/);
  await refused('update_slice', { map: id, slice: 'MVP' }, /Say what to change/);
});

test('create_map keeps the goal and the target date of each slice in the YAML', async () => {
  const made = await ok('create_map', { yaml: NEW_MAP_TEMPLATE });
  const yaml = await ok('get_map', { map: idIn(made) });
  assert.match(yaml, /name: MVP\n\s+goal: Find a recipe and cook from it\n\s+targetDate: "?2027-03-31"?/);
  assert.match(yaml, /name: V1\n\s+goal: Find any recipe by name\n/);
});

test('set_slice_state marks a slice complete, closed or open, and asks about cards that are not done', async () => {
  const id = await makeLibrary();
  // One card in the first release is planned, so the person has to choose first
  await refused('set_slice_state', { map: id, slice: 'First release', state: 'complete' }, /1 card in "First release" is not done\. Ask the person which they want, then call again with unfinished: move to move it to the top of "Later" first, or unfinished: keep/);
  assert.doesNotMatch(await ok('get_progress', { map: id }), /marked complete/);

  const moved = await ok('set_slice_state', { map: id, slice: 'First release', state: 'complete', unfinished: 'move' });
  assert.match(moved, /^Marked the slice "First release" complete and moved 1 card that was not done to the top of "Later"\./);
  // It went to the top of the same step in the next slice, and the card with no status stayed
  assert.match(await ok('find_cards', { map: id, text: 'Reserve a book' }), /slice: Later \| step: Reserve/);
  assert.match(await ok('find_cards', { map: id, slice: 'First release' }), /^2 cards\n- Search by title[^\n]*\n- Send a reminder/);
  assert.match(await ok('get_progress', { map: id }), /First release: 1 of 2 task cards done \(50%\); 3 points done; marked complete/);
  assert.match(await ok('get_info', { map: id }), /- First release: 2 cards, marked complete\n- Later: 3 cards\n/);
  assert.match(await ok('get_map', { map: id }), /collapsed: true\n\s+closedReason: complete/);
  assert.match(await ok('get_log', { map: id }), /AI chat: Marked slice "First release" complete and moved 1 card to "Later"/);

  // With no open slice after it, the cards go to a new slice
  const carried = await ok('set_slice_state', { map: id, slice: 'Later', state: 'complete', unfinished: 'move' });
  assert.match(carried, /moved 1 card that was not done to the top of "Carried over from Later"/);
  assert.match(await ok('get_info', { map: id }), /- Later: 2 cards, marked complete\n- Carried over from Later: 1 cards\n/);

  assert.match(await ok('set_slice_state', { map: id, slice: 'Later', state: 'open' }), /^Opened the slice "Later" again\./);
  assert.match(await ok('set_slice_state', { map: id, slice: 'Later', state: 'closed' }), /^Closed the slice "Later"\./);
  assert.match(await ok('get_progress', { map: id }), /Later: [^\n]*; closed/);
  assert.match(await ok('set_slice_state', { map: id, slice: 'Carried over from Later', state: 'complete', unfinished: 'keep' }), /^Marked the slice "Carried over from Later" complete\./);
  assert.match(await ok('find_cards', { map: id, slice: 'Carried over from Later' }), /Reserve a book/);
  await refused('set_slice_state', { map: id, slice: 'Nope', state: 'complete' }, /No slice is named "Nope"/);
  await refused('set_slice_state', { map: id, slice: 'Later', state: 'finished' }, /The state is one of: complete, closed, open/);
});

test('delete_slice removes the empty slice an import leaves, keeps the cards and their ids, and refuses a slice with cards', async () => {
  const id = idIn(await ok('create_map', { yaml: 'name: Shop Import\nsteps:\n  - Pay\n  - Track\nslices:\n  - name: ""\n  - name: Imported\n    cards:\n      Pay:\n        - name: Pay by card\n      Track:\n        - name: Track an order\n' }));
  const before = await cardId(id, { text: 'Track an order' });
  await refused('delete_slice', { map: id, slice: 'Imported' }, /The slice "Imported" has 2 cards in it, and only an empty slice is deleted/);
  await refused('delete_slice', { map: id }, /slice/);
  assert.match(await ok('delete_slice', { map: id, slice: '' }), /^Deleted the empty slice with no name\./);
  const yaml = await ok('get_map', { map: id });
  assert.match(yaml, /slices:\n  - name: Imported\n/);
  assert.doesNotMatch(yaml, /- name: ""\n/);
  assert.match(yaml, /- name: Pay by card/);
  // A link to a card still opens it: the cards kept their ids
  assert.equal(await cardId(id, { text: 'Track an order' }), before);
  assert.match(await ok('get_log', { map: id }), /AI chat: Deleted slice\n/);
  // The last slice stays, and a named slice that is empty goes too
  await refused('delete_slice', { map: id, slice: 'Imported' }, /keeps at least one slice/);
  await ok('add_slice', { map: id, name: 'Unused' });
  assert.match(await ok('delete_slice', { map: id, slice: 'unused' }), /^Deleted the empty slice "Unused"\./);
});

test('add_step, add_slice, rename_map and set_notes change the rest of a story map', async () => {
  const id = await makeLibrary();
  assert.match(await ok('add_step', { map: id, name: 'Collect', after: 'Reserve' }), /^Added the step "Collect"\./);
  assert.match(await ok('add_slice', { map: id, name: 'Second release', after: 'First release' }), /^Added the slice "Second release"\./);
  await ok('add_cards', { map: id, slice: 'Second release', step: 'Collect', cards: [{ name: 'Show the shelf number' }] });
  const yaml = await ok('get_map', { map: id });
  assert.match(yaml, /steps:\n  - Search\n  - Reserve\n  - Collect\n  - Return/);
  assert.match(yaml, /- name: Second release\n\s+cards:\n\s+Collect:\n\s+- name: Show the shelf number/);
  // The cards that were already there stayed under their steps
  assert.match(await ok('find_cards', { map: id, step: 'Reserve', slice: 'First release' }), /^2 cards/);
  await refused('add_step', { map: id, name: 'search' }, /already a step/);

  assert.match(await ok('rename_map', { map: id, name: 'City library' }), /^Renamed the story map to "City library"\./);
  assert.match(await ok('get_info', { map: id }), /^Name: City library/);

  assert.match(await ok('set_notes', { map: id, notes: 'Ask the librarians.', mode: 'append' }), /^Added to the notes\.\n\S+#notes/);
  assert.match(await ok('get_map', { map: id }), /notes: \|-\n  First notes\n\n  Ask the librarians\./);
  assert.match(await ok('set_notes', { map: id, notes: '# Plan' }), /^Replaced the notes\./);
  assert.match(await ok('set_notes', { map: id, notes: '' }), /^Cleared the notes\./);
  assert.doesNotMatch(await ok('get_map', { map: id }), /notes:/);
});

test('update_map replaces a story map, and is refused when it changed since it was read', async () => {
  const id = await makeLibrary();
  const read = await ok('get_map', { map: id });
  const edited = read.replace('- name: Search by title', '- name: Search by title or author');
  // The version can stay as the first line of the YAML, as get_map gives it
  assert.match(await ok('update_map', { map: id, yaml: edited }), /^Replaced the story map\./);
  assert.match(await ok('find_cards', { map: id, text: 'or author' }), /^1 card/);
  // The notes were in the YAML, so they are kept
  assert.match(await ok('get_info', { map: id }), /Notes: 11 characters/);

  // The same YAML again carries a version the story map has moved on from
  await refused('update_map', { map: id, yaml: edited }, /has changed since that version was read/);
  await refused('update_map', { map: id, yaml: LIBRARY }, /Give the version from get_map/);
  await refused('update_map', { map: id, yaml: 'name: Broken\n', version: versionOf(await ok('get_info', { map: id })) }, /The YAML has problems/);

  // A small tool takes a version too, and goes ahead on the story map as it is now
  const stale = versionOf(read);
  assert.match(await ok('rename_map', { map: id, name: 'Still in time', version: stale }), /Renamed the story map to "Still in time"\.[\s\S]*had changed since that version was read/);
});

test('small changes sent together with one version are all made', async () => {
  const id = await makeLibrary();
  const version = versionOf(await ok('get_map', { map: id }));
  const answers = await Promise.all([
    ok('add_cards', { map: id, slice: 'Later', step: 'Search', cards: [{ name: 'First at once' }], version }),
    ok('add_cards', { map: id, slice: 'Later', step: 'Search', cards: [{ name: 'Second at once' }], version }),
    ok('add_cards', { map: id, slice: 'Later', step: 'Search', cards: [{ name: 'Third at once' }], version }),
  ]);
  assert.equal(answers.filter(answer => /had changed since that version/.test(answer)).length, 2);
  assert.match(await ok('find_cards', { map: id, text: 'at once' }), /^3 cards/);
});

test('copy_map makes an unlocked copy with everything in it', async () => {
  const id = await makeLibrary();
  const copy = await ok('copy_map', { map: id });
  assert.match(copy, /^Made a copy named "Library app \(Copy\)"\./);
  const copyId = idIn(copy);
  assert.notEqual(copyId, id);
  assert.match(await ok('find_cards', { map: copyId }), /^5 cards/);
  assert.match(await ok('get_info', { map: copyId }), /Notes: 11 characters/);
  assert.match(await ok('get_log', { map: copyId }), /AI chat: Created map as a copy/);
  assert.match(await ok('copy_map', { map: id, name: 'Branch library' }), /"Branch library"/);
});

test('backups are listed, read, taken and restored', async () => {
  const id = await makeLibrary();
  assert.equal(await ok('list_backups', { map: id }), 'This story map has no backups yet.');
  const taken = await ok('create_backup', { map: id, note: 'Before the planning session' });
  const backupId = /^Took the backup ([0-9a-f]+), with \d+ cards\.$/.exec(taken)[1];
  assert.match(await ok('create_backup', { map: id }), /Nothing has changed since the backup/);

  await ok('delete_cards', { map: id, cards: [{ name: 'Search by title' }, { name: 'Reserve a book' }] });
  const list = await ok('list_backups', { map: id });
  // Deleting took no second backup: the story map was the same as in the one just taken
  assert.match(list, new RegExp(`^1 backup\\. Times are in UTC\\.\\n- ${backupId} \\| 20\\S+ \\| \\d+ cards \\| Before the planning session$`));
  assert.match(await ok('get_backup', { map: id, backup: backupId }), /^backup: [0-9a-f]+\ntaken: 20\S+\n\nname: Library app\n[\s\S]*Search by title/);

  const restored = await ok('restore_backup', { map: id, backup: backupId });
  assert.match(restored, /^Restored the backup [0-9a-f]+, taken \S+\.\nThe story map as it was before the restore is the backup [0-9a-f]+\./);
  assert.match(await ok('find_cards', { map: id }), /^5 cards/);
  assert.match(await ok('list_backups', { map: id }), /^2 backups[\s\S]*Auto: before restore/);
  assert.match(await ok('get_log', { map: id }), /AI chat: Restored backup/);
  await refused('restore_backup', { map: id, backup: 'nope' }, /No backup has that id/);
  await refused('get_backup', { map: id, backup: 'nope' }, /No backup has that id/);
});

test('a change takes a backup first, and one backup covers a run of changes', async () => {
  const id = await makeLibrary();
  const first = await ok('rename_map', { map: id, name: 'One' });
  const backupId = /A backup was taken first: ([0-9a-f]+)\./.exec(first)[1];
  const second = await ok('rename_map', { map: id, name: 'Two' });
  assert.match(second, new RegExp(`The backup from before these changes is ${backupId}\\.`));
  assert.match(await ok('list_backups', { map: id }), /^1 backup[\s\S]*Auto: before AI chat changes$/);
  assert.match(await ok('get_backup', { map: id, backup: backupId }), /name: Library app\n/);
});

test('changes sent at the same time all land', async () => {
  const id = await makeLibrary();
  const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => call('add_cards', { map: id, slice: 'Later', step: 'Return', cards: [{ name: `Card ${i}` }] })));
  assert.equal(answers.every(answer => !answer.isError), true);
  assert.match(await ok('find_cards', { map: id, slice: 'Later', step: 'Return' }), /^8 cards/);
});

test('update_legend adds, renames, recolors and removes entries, and the cards follow', async () => {
  const id = await makeLibrary();
  const info = await ok('get_info', { map: id });
  const first = /Legend:\n- (.+) \(/.exec(info)[1];
  const added = await ok('update_legend', { map: id, add: [{ label: 'Risks', color: 'purple' }] });
  assert.match(added, /^Changed the legend: 1 entry added\.\n/);
  assert.match(added, /- Risks \(purple\)/);
  await ok('add_cards', { map: id, slice: 'Later', step: 'Return', cards: [{ name: 'Books get lost', legend: 'Risks' }] });

  const changed = await ok('update_legend', { map: id, entries: [{ label: 'Risks', set: { label: 'Open risks', color: 'pink' } }] });
  assert.match(changed, /^Changed the legend: 1 entry renamed, 1 entry recolored\.\n1 card changed color with the entry\./);
  assert.match(await ok('find_cards', { map: id, legend: 'Open risks' }), /^1 card\n- Books get lost .* legend: Open risks/);
  assert.match(await ok('get_map', { map: id }), /color: "#f9a8d4"\n\s+label: Open risks/);

  const removed = await ok('update_legend', { map: id, remove: ['Open risks'] });
  assert.match(removed, /1 card that was "Open risks" keep the color pink, with no legend entry\./);
  assert.doesNotMatch(await ok('get_info', { map: id }), /Open risks/);
  assert.match(await ok('get_log', { map: id }), /Removed legend entry/);

  await refused('update_legend', { map: id, add: [{ label: first, color: 'red' }] }, /There is already a legend entry named/);
  await refused('update_legend', { map: id }, /Give a change to make/);
});

// A story map someone has just opened is held by the server before its content has loaded from
// disk. A tool that runs in that moment waits for the content.
test('a story map that is being opened in a browser is read and changed in full', async () => {
  const id = await makeLibrary();
  const open = () => new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.wsBase}/${id}`, { origin: 'http://localhost:3000' });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
  const closed = (ws) => new Promise((resolve) => { ws.on('close', resolve); ws.close(); });
  for (let round = 0; round < 25; round++) {
    const opening = open();
    const [read, added] = await Promise.all([
      call('get_map', { map: id }),
      call('add_cards', { map: id, slice: 'Later', step: 'Return', cards: [{ name: `Round ${round}` }] }),
    ]);
    assert.match(read.text, /name: Library app\n/, `round ${round}: ${read.text.slice(0, 200)}`);
    assert.equal(added.isError, false, `round ${round}: ${added.text}`);
    assert.match(added.text, /- Round \d+ \| id: [a-z0-9]{8} \|/, `round ${round}: ${added.text}`);
    await closed(await opening);
  }
  assert.match(await ok('find_cards', { map: id, text: 'Round' }), /^25 cards/);
});

test('a locked story map is read but not changed, and no password is asked for', async () => {
  const id = await makeLibrary();
  await ok('create_backup', { map: id });
  const backupId = /- ([0-9a-f]+) \|/.exec(await ok('list_backups', { map: id }))[1];
  await lockMap(id);

  assert.match(await ok('get_map', { map: id }), /locked: true/);
  assert.match(await ok('get_info', { map: id }), /Locked: yes/);
  assert.match(await ok('find_cards', { map: id }), /^5 cards/);
  assert.match(await ok('list_backups', { map: id }), /^1 backup/);

  const advice = /^This story map is locked, so it can be read but not changed\. Passwords are never taken in a chat, so do not ask for it\. Tell the person to open \S+, choose Menu, then Unlock Map, and enter the password, then choose Menu, then Remove Lock\./;
  const version = versionOf(await ok('get_info', { map: id }));
  for (const [name, args] of [
    ['update_map', { yaml: LIBRARY, version }],
    ['rename_map', { name: 'New name' }],
    ['set_notes', { notes: 'New notes' }],
    ['add_cards', { slice: 'Later', step: 'Return', cards: [{ name: 'New' }] }],
    ['update_cards', { cards: [{ name: 'Search by title', set: { points: 1 } }] }],
    ['set_status', { cards: [{ name: 'Search by title' }], status: 'planned' }],
    ['move_cards', { cards: [{ name: 'Search by title' }], to_slice: 'Later' }],
    ['delete_cards', { cards: [{ name: 'Search by title' }] }],
    ['add_step', { name: 'Collect' }],
    ['add_slice', { name: 'Someday' }],
    ['delete_slice', { slice: 'Later' }],
    ['update_slice', { slice: 'Later', goal: 'A goal' }],
    ['set_slice_state', { slice: 'Later', state: 'closed' }],
    ['create_backup', {}],
    ['restore_backup', { backup: backupId }],
  ]) await refused(name, { map: id, ...args }, advice);
  assert.equal(versionOf(await ok('get_info', { map: id })), version);

  // The steps give the link the story map was named by: the plain link for an ID, and the project
  // link when it was named by one, so someone working in a project is sent back to it
  const said = async (map) => (await call('add_cards', { map, slice: 'Later', step: 'Return', cards: [{ name: 'New' }] })).text;
  assert.match(await said(id), new RegExp(`Tell the person to open \\S+/${id}, choose Menu`));
  assert.doesNotMatch(await said(id), /\/p\//);
  const project = /\/p\/([a-z0-9]{8})/.exec(await ok('create_project', { name: 'Shelf', maps: [id] }))[1];
  assert.match(await said(`https://storymaps.io/p/${project}/${id}`), new RegExp(`Tell the person to open \\S+/p/${project}/${id}, choose Menu`));
  // A project it is not in does not get named
  assert.doesNotMatch(await said(`https://storymaps.io/p/zzzzzzzz/${id}`), /\/p\//);

  // A copy of a locked story map is not locked
  const copyId = idIn(await ok('copy_map', { map: id }));
  assert.match(await ok('rename_map', { map: copyId, name: 'Free to change' }), /^Renamed/);
});

test('projects are started, read, added to, put in order, renamed and deleted', async () => {
  const [a, b, c] = [await makeLibrary('Map A'), await makeLibrary('Map B'), await makeLibrary('Map C')];
  const started = await ok('create_project', { maps: [a, `${server.base}/${b}`], name: 'Library project' });
  assert.match(started, /^Started the project\.\nLibrary project\nhttp:\S+\/p\/[a-z0-9]{8}\n2 of up to 20 story maps\n1\. Map A: \S+\n2\. Map B: \S+$/);
  const project = /\/p\/([a-z0-9]{8})\n/.exec(started)[1];

  assert.match(await ok('add_to_project', { project, map: c, after: a }), /^Added the story map to the project\.[\s\S]*1\. Map A: \S+\n2\. Map C: \S+\n3\. Map B: /);
  await refused('add_to_project', { project, map: c }, /already in this project/);
  await refused('add_to_project', { project, map: 'zzzzzzz9' }, /No story map was found/);

  assert.match(await ok('reorder_project', { project, maps: [b, c, a] }), /1\. Map B: \S+\n2\. Map C: \S+\n3\. Map A: /);
  await refused('reorder_project', { project, maps: [b, c] }, /Give every story map in the project once/);

  assert.match(await ok('rename_project', { project, name: 'City libraries' }), /^Renamed the project to "City libraries"\./);
  await refused('rename_project', { project, name: ' ' }, /Enter a project name/);

  // A new story map and a copy can go straight into the project
  const made = await ok('create_map', { name: 'Map D', project });
  assert.match(made, /\/p\/[a-z0-9]{8}\/[a-z0-9]{8}\nIt is in the project City libraries\./);
  const copied = await ok('copy_map', { map: c, project: `${server.base}/p/${project}` });
  const copyId = idIn(copied.split('\n')[1]);
  // A story map named by its project link gets project links back; named by its ID it gets the plain link
  const viaProject = `${server.base}/p/${project}/${c}`;
  const info = await ok('get_info', { map: viaProject });
  assert.ok(info.includes(`Link: ${viaProject}\n`));
  assert.ok(info.includes(`Download: ${viaProject}.yaml, ${viaProject}.json, ${viaProject}.csv`));
  assert.ok((await ok('find_cards', { map: viaProject })).includes(`${viaProject}#card-`));
  assert.ok((await ok('set_notes', { map: viaProject, notes: 'Through the project' })).includes(`${viaProject}#notes`));
  assert.ok((await ok('get_info', { map: c })).includes(`Link: ${server.base}/${c}\n`));
  assert.ok((await ok('get_info', { map: `${server.base}/p/notaproj/${c}` })).includes(`Link: ${server.base}/${c}\n`));
  const read = await ok('get_project', { project });
  assert.match(read, /^City libraries\n\S+\n5 of up to 20 story maps\n/);
  // The copy sits straight after the story map it was copied from
  assert.match(read, new RegExp(`2\\. Map C: \\S+/${c}\\n3\\. Map C \\(Copy\\): \\S+/${copyId}\\n`));

  assert.match(await ok('remove_from_project', { project, map: a }), /^Took the story map out of the project\. It is still at \S+\.\nCity libraries\n\S+\n4 of up to 20/);
  assert.match(await ok('get_info', { map: a }), /^Name: Map A/);
  await refused('remove_from_project', { project, map: a }, /not in this project/);

  assert.match(await ok('delete_project', { project }), /^Deleted the project "City libraries"\.\nIts story maps are still at:\n- Map B: /);
  await refused('get_project', { project }, /No project was found/);
  assert.match(await ok('get_info', { map: b }), /^Name: Map B/);
  await refused('create_project', { maps: ['zzzzzzz9'] }, /was not found/);
  await refused('create_project', { maps: ['not an id'] }, /Give each story map by its ID/);
});

test('a locked project is read but not changed, and no password is asked for', async () => {
  const [a, b] = [await makeLibrary('Map A'), await makeLibrary('Map B')];
  const project = /\/p\/([a-z0-9]{8})\n/.exec(await ok('create_project', { maps: [a], name: 'Locked project' }))[1];
  await lockMap(a);
  assert.equal((await post(`/api/projects/${project}/lock`, { passwordHash: hash('tea and biscuits') })).status, 200);

  assert.match(await ok('get_project', { project }), /^Locked project \(locked\)\n\S+\n1 of up to 20 story maps\n1\. Map A \(locked\): /);
  const advice = /^This project is locked, so it can be read but not changed\. Passwords are never taken in a chat, so do not ask for it\. Tell the person to open \S+\/p\/[a-z0-9]{8}, click the project name, then Unlock project/;
  await refused('add_to_project', { project, map: b }, advice);
  await refused('remove_from_project', { project, map: a }, advice);
  await refused('reorder_project', { project, maps: [a] }, advice);
  await refused('rename_project', { project, name: 'New name' }, advice);
  await refused('delete_project', { project }, advice);
  await refused('create_map', { name: 'Map C', project }, advice);
  await refused('copy_map', { map: b, project }, advice);
  assert.match(await ok('get_project', { project }), /1 of up to 20 story maps/);
});

test('a story map or project that is not there gets a clear answer from every tool', async () => {
  for (const name of ['get_map', 'get_info', 'get_progress', 'get_log', 'find_cards', 'list_backups', 'copy_map', 'create_backup']) {
    await refused(name, { map: 'zzzzzzz9' }, /No story map was found/);
    await refused(name, { map: 'not a map' }, /Give the ID of the story map/);
  }
  await refused('set_status', { map: 'zzzzzzz9', cards: [{ name: 'A' }], status: 'done' }, /No story map was found/);
  await refused('restore_backup', { map: 'zzzzzzz9', backup: 'abc' }, /No story map was found/);
  await refused('rename_project', { project: 'zzzzzzz9', name: 'A' }, /No project was found/);
  for (const name of ['get_project', 'delete_project']) await refused(name, { project: 'zzzzzzz9' }, /No project was found/);
});

test('a name longer than the app lets someone type is kept, and the chat is told so it can shorten it', async () => {
  const id = await makeLibrary();
  const long = 'Send a reminder by text message the day before a book is due back';
  const added = await ok('add_cards', { map: id, slice: 'Later', step: 'Search', cards: [{ name: long }, { name: 'Short one' }] });
  assert.match(added, /\n1 name is longer than 38 characters, the most the app lets someone type, so it is hard to read on the story map: "Send a reminder by text message the day before a book is due\.\.\."\. Shorten it with update_cards and put the rest in the details\.\n/);
  // It is kept as given
  assert.match(await ok('find_cards', { map: id, text: 'the day before' }), new RegExp(`^1 card\\n- ${long} `));
  // Shortening it, with the rest in the details, clears the note
  const fixed = await ok('update_cards', { map: id, cards: [{ name: long, set: { name: 'Text a reminder before the due date', details: long } }] });
  assert.doesNotMatch(fixed, /longer than 38/);
  // A whole story map is checked too, steps and all, and a new one from the template has none
  const made = await ok('create_map', { yaml: `name: Long names\nsteps:\n  - A step with a name that runs on past the limit\nslices:\n  - name: MVP\n    cards:\n      A step with a name that runs on past the limit:\n        - name: ${long}\n` });
  assert.match(made, /\n2 names are longer than 38 characters, the most the app lets someone type, so they are hard to read on the story map: "A step with a name that runs on past the limit", "Send a reminder/);
  assert.doesNotMatch(await ok('create_map', { yaml: NEW_MAP_TEMPLATE }), /longer than 38/);
  assert.doesNotMatch(await ok('set_status', { map: id, cards: [{ name: 'Short one' }], status: 'done' }), /longer than 38/);
});

test('an argument or a card field a tool does not have is refused by name, and nothing is done', async () => {
  // create_map with the story map under a name it does not take used to make a starter story map
  await refused('create_map', { name: 'Museum', json: '{"steps":[]}' }, /^create_map does not take "json"\. It takes: name, yaml, project\. Nothing was done\.$/);
  await refused('get_map', { map: 'zzzzzzz9', fromat: 'json' }, /^get_map does not take "fromat"\. It takes: map, format\. Nothing was done\.$/);
  const id = await makeLibrary();
  const before = versionOf(await ok('get_info', { map: id }));
  await refused('set_status', { map: id, cards: [{ name: 'Search by title' }], status: 'done', note: 'x', why: 'y' }, /^set_status does not take "note", "why"\./);
  await refused('add_cards', { map: id, slice: 'Later', step: 'Search', cards: [{ name: 'New one', description: 'More', title: 'x' }] }, /^A card does not take "description", "title"\. It takes: name, details, status, points, tags, url, legend, color\.$/);
  await refused('update_cards', { map: id, cards: [{ name: 'Search by title', set: { body: 'Old name for details' } }] }, /^A card does not take "body"\./);
  assert.equal(versionOf(await ok('get_info', { map: id })), before);
});
