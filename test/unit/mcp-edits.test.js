import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  EditError, stepAt, sliceAt, cardsOf, placesOf, pickCard, findCards, applyFields, addCards, updateCards,
  setStatus, moveCards, deleteCards, addStep, addSlice, deleteSlice, updateSlice, setNotes, renameMap, setBackbone, updateBackbone, updateLegend,
} from '../../server/mcp/edits.js';

// A library app: three steps, two slices, and two cards with the same name
const library = () => ({
  name: 'Library app',
  steps: [{ name: 'Search' }, { name: 'Reserve' }, { name: 'Return' }],
  users: [[{ name: 'Reader' }], [], []],
  activities: [[{ name: 'Find a book' }], [], []],
  legend: [{ color: '#fef08a', label: 'Tasks' }, { color: '#bef264', label: 'Questions' }],
  slices: [
    { name: 'First release', cards: [[{ name: 'Search by title', status: 'done', points: 3 }], [{ name: 'Reserve a book', status: 'planned', tags: ['design'] }, { name: 'Send a reminder' }], []] },
    { name: 'Later', cards: [[{ name: 'Send a reminder', details: 'By text message' }], [{ name: 'How long is a book held?', color: '#bef264' }], []] },
  ],
});
// IDs in the shape readIds gives them
const ids = { cards: [[['c1'], ['c2', 'c3'], []], [['c4'], ['c5'], []]] };
const names = (map, si, ci) => map.slices[si].cards[ci].map(card => card.name);
const says = (fn, pattern) => assert.throws(fn, (err) => err instanceof EditError && pattern.test(err.message));

describe('finding steps, slices and cards', () => {
  test('a step and a slice are found by name, whatever the capitals', () => {
    const map = library();
    assert.equal(stepAt(map, 'reserve'), 1);
    assert.equal(sliceAt(map, ' LATER '), 1);
    says(() => stepAt(map, 'Pay'), /No step is named "Pay". The steps are: "Search", "Reserve", "Return"\./);
    says(() => sliceAt(map, 'MVP'), /No slice is named "MVP"/);
  });

  test('a story map with one slice needs no slice name, and one with more does', () => {
    const map = library();
    says(() => sliceAt(map, undefined), /Say which slice/);
    map.slices.pop();
    assert.equal(sliceAt(map, undefined), 0);
  });

  test('two steps with one name are not guessed between', () => {
    const map = library();
    map.steps[2].name = 'Search';
    says(() => stepAt(map, 'Search'), /2 steps are named "Search"/);
  });

  test('a column that shows a partial is not a step cards can go under', () => {
    const map = library();
    map.steps.splice(1, 0, { partialMapId: 'p1' });
    assert.equal(stepAt(map, 'Reserve'), 2);
  });

  test('every card is listed with where it is and its ID', () => {
    const cards = cardsOf(library(), ids);
    assert.deepEqual(cards.map(place => place.id), ['c1', 'c2', 'c3', 'c4', 'c5']);
    assert.deepEqual({ slice: cards[3].slice, step: cards[3].step, si: cards[3].si, ci: cards[3].ci, k: cards[3].k }, { slice: 'Later', step: 'Search', si: 1, ci: 0, k: 0 });
  });

  test('a card is picked by its ID, or by a name only one card has', () => {
    const map = library();
    const cards = cardsOf(map, ids);
    assert.equal(pickCard(map, cards, { id: 'c2' }).card.name, 'Reserve a book');
    assert.equal(pickCard(map, cards, { name: 'search by title' }).id, 'c1');
    says(() => pickCard(map, cards, { id: 'nope' }), /No card has the id "nope"/);
    says(() => pickCard(map, cards, { name: 'Pay by card' }), /No card is named "Pay by card"/);
    says(() => pickCard(map, cards, {}), /by its id, or by its name/);
  });

  test('a name two cards share is refused with both listed, and the slice or step settles it', () => {
    const map = library();
    const cards = cardsOf(map, ids);
    says(() => pickCard(map, cards, { name: 'Send a reminder' }), /2 cards are named "Send a reminder":\n- \[c3\] "Send a reminder" in slice "First release", step "Reserve"\n- \[c4\] "Send a reminder" in slice "Later", step "Search"\nSay which one by its id\./);
    assert.equal(pickCard(map, cards, { name: 'Send a reminder', slice: 'Later' }).id, 'c4');
    assert.equal(pickCard(map, cards, { name: 'Send a reminder', step: 'Reserve' }).id, 'c3');
    says(() => pickCard(map, cards, { name: 'Send a reminder', slice: 'Later', step: 'Reserve' }), /is in that slice and step/);
  });

  test('cards are found by text, status, tag, slice, step and legend entry', () => {
    const map = library();
    const cards = cardsOf(map, ids);
    const found = (filter) => findCards(map, cards, filter).map(place => place.id);
    assert.deepEqual(found({}), ['c1', 'c2', 'c3', 'c4', 'c5']);
    assert.deepEqual(found({ text: 'text message' }), ['c4']);
    assert.deepEqual(found({ text: 'REMINDER' }), ['c3', 'c4']);
    assert.deepEqual(found({ status: 'done' }), ['c1']);
    assert.deepEqual(found({ status: 'none' }), ['c3', 'c4', 'c5']);
    assert.deepEqual(found({ tag: 'Design' }), ['c2']);
    assert.deepEqual(found({ slice: 'Later', step: 'Reserve' }), ['c5']);
    assert.deepEqual(found({ legend: 'Questions' }), ['c5']);
    assert.deepEqual(found({ legend: 'Tasks' }), ['c1', 'c2', 'c3', 'c4']);
    says(() => found({ legend: 'Risks' }), /The legend has no entry named "Risks". It has: "Tasks", "Questions"\./);
    says(() => found({ status: 'finished' }), /The status is one of/);
  });
});

describe('the fields of a card', () => {
  test('only the fields given change, and an empty value clears one', () => {
    const map = library();
    const card = { name: 'Reserve a book', details: 'Old', status: 'planned', points: 2, tags: ['a'], url: 'https://example.com', color: '#bef264' };
    applyFields(map, card, { details: 'New', points: 5 });
    assert.deepEqual(card, { name: 'Reserve a book', details: 'New', status: 'planned', points: 5, tags: ['a'], url: 'https://example.com', color: '#bef264' });
    applyFields(map, card, { details: '', status: 'none', points: null, tags: [], url: '', legend: '' });
    assert.deepEqual(card, { name: 'Reserve a book' });
  });

  test('a legend entry sets the colour, and a link with no scheme gets https', () => {
    const card = applyFields(library(), { name: 'A' }, { legend: 'questions', url: 'example.com/page', tags: [' one ', 'one', 'two'] });
    assert.deepEqual(card, { name: 'A', color: '#bef264', url: 'https://example.com/page', tags: ['one', 'two'] });
  });

  test('values of the wrong kind are refused with what is allowed', () => {
    const map = library();
    says(() => applyFields(map, { name: 'A' }, { name: '  ' }), /A card needs a name/);
    says(() => applyFields(map, { name: 'A' }, { status: 'finished' }), /done, in-progress, planned, blocked/);
    says(() => applyFields(map, { name: 'A' }, { points: 'many' }), /Points are a number/);
    says(() => applyFields(map, { name: 'A' }, { points: -1 }), /Points are a number/);
    says(() => applyFields(map, { name: 'A' }, { tags: 'design' }), /Tags are a list/);
    says(() => applyFields(map, { name: 'A' }, { url: 'javascript:alert(1)' }), /web address/);
    says(() => applyFields(map, { name: 'A' }, { color: 'green' }), /six hex digits/);
    says(() => applyFields(map, { name: 'A' }, { color: '#bef264', legend: 'Tasks' }), /not both/);
    says(() => applyFields(map, { name: 'A' }, { name: 'x'.repeat(501) }), /up to 500 characters/);
  });
});

describe('changing cards', () => {
  test('cards are added at the end of a step, or at the start', () => {
    const map = library();
    const made = addCards(map, { slice: 'First release', step: 'Reserve', cards: [{ name: 'Join a waiting list', points: 8 }, { name: 'Cancel', status: 'planned' }] });
    assert.deepEqual(names(map, 0, 1), ['Reserve a book', 'Send a reminder', 'Join a waiting list', 'Cancel']);
    assert.deepEqual(made[0], { name: 'Join a waiting list', points: 8 });
    addCards(map, { slice: 'Later', step: 'Return', cards: [{ name: 'First' }], at: 'start' });
    addCards(map, { slice: 'Later', step: 'Return', cards: [{ name: 'Zero' }], at: 'start' });
    assert.deepEqual(names(map, 1, 2), ['Zero', 'First']);
    assert.deepEqual(placesOf(map, made).map(place => [place.si, place.ci, place.k]), [[0, 1, 2], [0, 1, 3]]);
  });

  test('a card with no name, or a step that is not there, adds nothing', () => {
    const map = library();
    says(() => addCards(map, { slice: 'Later', step: 'Reserve', cards: [{ name: 'Fine' }, { details: 'No name' }] }), /Each card needs a name/);
    says(() => addCards(map, { slice: 'Later', step: 'Pay', cards: [{ name: 'Fine' }] }), /No step is named "Pay"/);
    says(() => addCards(map, { slice: 'Later', step: 'Reserve', cards: [] }), /at least one card/);
    assert.deepEqual(map, library());
  });

  test('fields change on the cards named, and a problem with one leaves all alone', () => {
    const map = library();
    updateCards(map, cardsOf(map, ids), [{ id: 'c1', set: { name: 'Search by title or author' } }, { name: 'Reserve a book', set: { status: 'in-progress', points: 5 } }]);
    assert.deepEqual(map.slices[0].cards[0][0], { name: 'Search by title or author', status: 'done', points: 3 });
    assert.deepEqual(map.slices[0].cards[1][0], { name: 'Reserve a book', status: 'in-progress', tags: ['design'], points: 5 });
    const before = structuredClone(map);
    says(() => updateCards(map, cardsOf(map, ids), [{ id: 'c1', set: { name: 'Changed' } }, { id: 'c2', set: { status: 'finished' } }]), /The status is one of/);
    assert.deepEqual(map, before);
    says(() => updateCards(map, cardsOf(map, ids), [{ id: 'c1', set: { points: 1 } }, { id: 'c1', set: { points: 2 } }]), /named twice/);
  });

  test('a status is set on many cards at once, and none clears it', () => {
    const map = library();
    setStatus(map, cardsOf(map, ids), [{ id: 'c2' }, { id: 'c5' }], 'done');
    assert.equal(map.slices[0].cards[1][0].status, 'done');
    assert.equal(map.slices[1].cards[1][0].status, 'done');
    setStatus(map, cardsOf(map, ids), [{ id: 'c1' }], 'none');
    assert.equal('status' in map.slices[0].cards[0][0], false);
    says(() => setStatus(map, cardsOf(map, ids), [{ id: 'c1' }], 'finished'), /The status is one of/);
  });

  test('cards move to another slice, another step or both, and land at the end', () => {
    const map = library();
    moveCards(map, cardsOf(map, ids), [{ id: 'c2' }], { slice: 'Later' });
    assert.deepEqual(names(map, 0, 1), ['Send a reminder']);
    assert.deepEqual(names(map, 1, 1), ['How long is a book held?', 'Reserve a book']);
    moveCards(map, cardsOf(map, ids), [{ id: 'c1' }, { id: 'c4' }], { slice: 'First release', step: 'Return' });
    assert.deepEqual(names(map, 0, 2), ['Search by title', 'Send a reminder']);
    assert.deepEqual(names(map, 0, 0), []);
    says(() => moveCards(map, cardsOf(map, ids), [{ id: 'c1' }], {}), /Say which slice or step/);
  });

  test('cards are deleted, and nothing goes when one of them is not found', () => {
    const map = library();
    says(() => deleteCards(map, cardsOf(map, ids), [{ id: 'c1' }, { id: 'nope' }]), /No card has the id/);
    assert.deepEqual(map, library());
    const gone = deleteCards(map, cardsOf(map, ids), [{ id: 'c3' }, { id: 'c4' }]);
    assert.deepEqual(gone.map(place => place.slice), ['First release', 'Later']);
    assert.deepEqual(names(map, 0, 1), ['Reserve a book']);
    assert.deepEqual(names(map, 1, 0), []);
  });
});

describe('steps, slices, notes and the name', () => {
  test('a step is added at the end or after another, with an empty place in every row', () => {
    const map = library();
    assert.equal(addStep(map, { name: 'Renew' }), 3);
    assert.equal(addStep(map, { name: 'Collect', after: 'Reserve' }), 2);
    assert.deepEqual(map.steps.map(step => step.name), ['Search', 'Reserve', 'Collect', 'Return', 'Renew']);
    assert.equal(map.users.length, 5);
    assert.equal(map.activities.length, 5);
    assert.deepEqual(map.slices.map(slice => slice.cards.length), [5, 5]);
    // The cards that were under Return are still under Return
    assert.deepEqual(names(map, 0, 1), ['Reserve a book', 'Send a reminder']);
    assert.deepEqual(names(map, 0, 2), []);
    says(() => addStep(map, { name: 'search' }), /already a step named "search"/);
    says(() => addStep(map, { name: '' }), /A step needs a name/);
  });

  test('a slice is added at the bottom or after another, and each partial gets a row for it', () => {
    const map = library();
    map.partialMaps = [{ id: 'p1', name: 'Sign in', steps: [{ name: 'Enter email' }], cards: [[[{ name: 'In first' }]], [[{ name: 'In later' }]]] }];
    assert.equal(addSlice(map, { name: 'Second release', after: 'First release' }), 1);
    assert.equal(addSlice(map, { name: 'Someday' }), 3);
    assert.deepEqual(map.slices.map(slice => slice.name), ['First release', 'Second release', 'Later', 'Someday']);
    assert.deepEqual(map.slices[1].cards, [[], [], []]);
    assert.deepEqual(map.partialMaps[0].cards, [[[{ name: 'In first' }]], [[]], [[{ name: 'In later' }]], [[]]]);
    says(() => addSlice(map, { name: 'later' }), /already a slice named "later"/);
  });

  test('only an empty slice is deleted, each partial loses its row for it, and the last slice stays', () => {
    const map = library();
    // As an import leaves it: an empty slice with no name on top
    map.slices.unshift({ name: '', cards: [[], [], []] });
    map.partialMaps = [{ id: 'p1', name: 'Sign in', steps: [{ name: 'Enter email' }], cards: [[[]], [[{ name: 'In first' }]], [[{ name: 'In later' }]]] }];
    says(() => deleteSlice(map, {}), /Say which slice to delete/);
    says(() => deleteSlice(map, { slice: 'First release' }), /The slice "First release" has \d+ cards in it, and only an empty slice is deleted/);
    assert.deepEqual(deleteSlice(map, { slice: '' }), { at: 0, name: '' });
    assert.deepEqual(map.slices.map(slice => slice.name), ['First release', 'Later']);
    assert.deepEqual(map.partialMaps[0].cards, [[[{ name: 'In first' }]], [[{ name: 'In later' }]]]);

    // A slice that is empty on the story map but has cards in a partial is not empty
    addSlice(map, { name: 'Someday' });
    map.partialMaps[0].cards[2] = [[{ name: 'In someday' }]];
    says(() => deleteSlice(map, { slice: 'Someday' }), /has 1 card in it/);
    map.partialMaps[0].cards[2] = [[]];
    assert.deepEqual(deleteSlice(map, { slice: 'someday' }), { at: 2, name: 'Someday' });
    says(() => deleteSlice(map, { slice: 'Nope' }), /No slice is named "Nope"/);

    const one = { steps: [{ name: 'A' }], slices: [{ name: 'Only', cards: [[]] }] };
    says(() => deleteSlice(one, { slice: 'Only' }), /keeps at least one slice/);
  });

  test('a slice takes a goal and a target date when it is added, and both are checked', () => {
    const map = library();
    addSlice(map, { name: 'Someday', goal: ' Lend e-books too ', date: '2027-03-31' });
    assert.deepEqual(map.slices.at(-1), { name: 'Someday', cards: [[], [], []], goal: 'Lend e-books too', targetDate: '2027-03-31' });
    addSlice(map, { name: 'Plain' });
    assert.deepEqual(Object.keys(map.slices.at(-1)), ['name', 'cards']);
    says(() => addSlice(map, { name: 'Bad date', date: 'next March' }), /Give the date as YYYY-MM-DD/);
    says(() => addSlice(map, { name: 'Long goal', goal: 'x'.repeat(201) }), /A goal takes up to 200 characters/);
    assert.equal(map.slices.some(slice => slice.name === 'Bad date' || slice.name === 'Long goal'), false);
  });

  test('a slice is renamed and its goal and date are set, changed and cleared', () => {
    const map = library();
    assert.deepEqual(updateSlice(map, { slice: 'later', goal: 'Return a book without queuing', date: '2027-06-30' }), { at: 1, changed: ['goal', 'date'] });
    assert.equal(map.slices[1].goal, 'Return a book without queuing');
    assert.equal(map.slices[1].targetDate, '2027-06-30');
    assert.deepEqual(updateSlice(map, { slice: 'Later', date: '2027-06-30' }), { at: 1, changed: [] });
    assert.deepEqual(updateSlice(map, { slice: 'Later', name: 'Second release', goal: '' }), { at: 1, changed: ['name', 'goal'] });
    assert.equal(map.slices[1].name, 'Second release');
    assert.equal('goal' in map.slices[1], false);
    assert.equal(map.slices[1].targetDate, '2027-06-30');
    assert.deepEqual(updateSlice(map, { slice: 'Second release', date: '' }), { at: 1, changed: ['date'] });
    assert.equal('targetDate' in map.slices[1], false);
    says(() => updateSlice(map, { slice: 'Second release', name: 'first release' }), /already a slice named "first release"/);
    says(() => updateSlice(map, { slice: 'Second release' }), /Say what to change: name, goal or date/);
    says(() => updateSlice(map, { slice: 'Second release', date: '31/03/2027' }), /Give the date as YYYY-MM-DD/);
    says(() => updateSlice(map, { slice: 'Second release', date: '2027-02-31', name: 'Renamed' }), /Give the date as YYYY-MM-DD/);
    assert.equal(map.slices[1].name, 'Second release');
    says(() => updateSlice(map, { slice: 'Nope', goal: 'x' }), /No slice is named "Nope"/);
  });

  test('notes are replaced, added to and cleared', () => {
    const map = library();
    assert.equal(setNotes(map, { notes: '# Plan' }), '# Plan');
    assert.equal(setNotes(map, { notes: 'Ask the librarians.', mode: 'append' }), '# Plan\n\nAsk the librarians.');
    assert.equal(setNotes(map, { notes: '' }), '');
    assert.equal(setNotes(map, { notes: 'First', mode: 'append' }), 'First');
    says(() => setNotes(map, { notes: 'x'.repeat(100_001) }), /up to 100000 characters/);
    says(() => setNotes(map, { notes: 5 }), /The notes are text/);
  });

  test('a story map is renamed, and needs a name', () => {
    const map = library();
    assert.equal(renameMap(map, '  City library  '), 'City library');
    says(() => renameMap(map, ' '), /needs a name/);
  });
});

// A story map straight after an import: four steps with no names, and the cards dealt across them
const imported = () => ({
  name: 'Import',
  steps: [{ name: '' }, { name: '' }, { name: '' }, { name: '' }],
  users: [[{ name: '' }], [], [], []],
  activities: [[{ name: '' }], [], [], []],
  slices: [{ name: 'Imported', cards: [[{ name: 'One' }, { name: 'Five' }], [{ name: 'Two' }], [{ name: 'Three' }], [{ name: 'Four' }]] }],
});
const stepNames = (map) => map.steps.map(step => step.name);

describe('setting the backbone', () => {
  test('steps with no name take the names in order, and the ones left over go with their cards moved to the first step', () => {
    const map = imported();
    const done = setBackbone(map, { steps: ['Browse', 'Pay'] });
    assert.deepEqual(stepNames(map), ['Browse', 'Pay']);
    assert.deepEqual(done.steps, { steps: 2, renamed: 2, added: 0, removed: 2 });
    assert.deepEqual(names(map, 0, 0), ['One', 'Five', 'Three', 'Four']);
    assert.deepEqual(names(map, 0, 1), ['Two']);
    assert.equal(map.users.length, 2);
    assert.equal(map.activities.length, 2);
  });

  test('more names than steps adds steps at the end, with a place in every row', () => {
    const map = imported();
    const done = setBackbone(map, { steps: ['A', 'B', 'C', 'D', 'E', 'F'] });
    assert.deepEqual(stepNames(map), ['A', 'B', 'C', 'D', 'E', 'F']);
    assert.deepEqual(done.steps, { steps: 6, renamed: 4, added: 2, removed: 0 });
    assert.deepEqual(map.slices[0].cards.map(cell => cell.length), [2, 1, 1, 1, 0, 0]);
    assert.equal(map.users.length, 6);
  });

  test('a step that is there keeps its cards, wherever it lands in the new order', () => {
    const map = library();
    setBackbone(map, { steps: ['Join', 'Reserve', 'Search', 'Return'] });
    assert.deepEqual(stepNames(map), ['Join', 'Reserve', 'Search', 'Return']);
    assert.deepEqual(names(map, 0, 1), ['Reserve a book', 'Send a reminder']);
    assert.deepEqual(names(map, 0, 2), ['Search by title']);
    assert.deepEqual(names(map, 0, 0), []);
    // The user and the activity stay over their step
    assert.deepEqual(map.users.map(cell => cell.map(card => card.name)), [[], [], ['Reader'], []]);
  });

  test('a named step left out of the list is refused, and nothing changes', () => {
    const map = library();
    says(() => setBackbone(map, { steps: ['Search', 'Return'] }), /^The step "Reserve" is on the story map and not in the list\. Give every step to keep, in order\./);
    assert.deepEqual(map, library());
    says(() => setBackbone(map, { steps: ['Search', 'search', 'Reserve', 'Return'] }), /The step "search" is in the list twice/);
    says(() => setBackbone(map, { steps: [] }), /Give the steps as a list of names/);
    says(() => setBackbone(map, {}), /Give the steps, the users or the activities to set/);
  });

  test('users and activities replace their row, each over its step, and one already there keeps its details', () => {
    const map = library();
    map.users[0][0].details = 'Borrows two books a month';
    const done = setBackbone(map, { users: [{ name: 'Librarian', step: 'Return' }, { name: 'reader', step: 'Search' }], activities: [{ name: 'Borrow', step: 'Search' }, { name: 'Give back', step: 'Return' }] });
    assert.deepEqual(done, { users: 2, activities: 2 });
    assert.deepEqual(map.users, [[{ name: 'reader', details: 'Borrows two books a month' }], [], [{ name: 'Librarian' }]]);
    assert.deepEqual(map.activities.map(cell => cell.map(card => card.name)), [['Borrow'], [], ['Give back']]);
    says(() => setBackbone(map, { users: [{ name: 'Guest', step: 'Pay' }] }), /No step is named "Pay"/);
    says(() => setBackbone(map, { users: [{ name: 'Guest' }] }), /Say which step "Guest" is over/);
  });

  test('the steps, users and activities can be set together, the users over the new steps', () => {
    const map = imported();
    setBackbone(map, { steps: ['Browse', 'Pay', 'Collect'], users: [{ name: 'Customer', step: 'Browse' }], activities: [{ name: 'Order', step: 'Browse' }, { name: 'Pick up', step: 'Collect' }] });
    assert.deepEqual(stepNames(map), ['Browse', 'Pay', 'Collect']);
    assert.deepEqual(map.users, [[{ name: 'Customer' }], [], []]);
    assert.deepEqual(map.activities, [[{ name: 'Order' }], [], [{ name: 'Pick up' }]]);
  });

  test('a spacer column and a partial stay after the step they followed', () => {
    const map = library();
    map.steps.splice(1, 0, { name: '', hidden: true });
    map.steps.push({ name: 'Checkout', partialMapId: 'p1' });
    [map.users, map.activities, ...map.slices.map(slice => slice.cards)].forEach((row) => { row.splice(1, 0, []); row.push([]); });
    setBackbone(map, { steps: ['Welcome', 'Search', 'Reserve', 'Return'] });
    assert.deepEqual(map.steps.map(step => step.hidden ? '(spacer)' : step.partialMapId ? '(partial)' : step.name), ['Welcome', 'Search', '(spacer)', 'Reserve', 'Return', '(partial)']);
    assert.deepEqual(names(map, 0, 1), ['Search by title']);
    assert.deepEqual(names(map, 0, 3), ['Reserve a book', 'Send a reminder']);
  });
});

describe('changing the backbone', () => {
  test('a step is renamed and keeps its cards, and nothing else moves', () => {
    const map = library();
    const done = updateBackbone(map, { steps: [{ name: 'reserve', set: { name: 'Hold a book' } }] });
    assert.equal(done.renamed, 1);
    assert.deepEqual(map.steps.map(step => step.name), ['Search', 'Hold a book', 'Return']);
    assert.deepEqual(names(map, 0, 1), ['Reserve a book', 'Send a reminder']);
    says(() => updateBackbone(map, { steps: [{ name: 'Search', set: { name: 'Return' } }] }), /There is already a step named "Return"/);
    says(() => updateBackbone(map, { steps: [{ name: 'Pay', set: { name: 'Checkout' } }] }), /No step is named "Pay"/);
    says(() => updateBackbone(map, { steps: [{ name: 'Search', set: {} }] }), /Give the new name of the step "Search"/);
  });

  test('a user or activity added over a step fills a blank one there, as an import leaves', () => {
    const map = library();
    map.users = [[{ name: '', color: '#fca5a5' }], [], []];
    map.activities = [[{ name: '' }], [], []];
    const done = updateBackbone(map, {
      add_users: [{ name: 'Reader', step: 'Search' }, { name: 'Librarian', step: 'Search' }],
      add_activities: [{ name: 'Find a book', step: 'Search' }],
    });
    assert.equal(done.usersAdded, 2);
    // The first takes the blank and keeps its colour, the second goes beside it
    assert.deepEqual(map.users[0], [{ name: 'Reader', color: '#fca5a5' }, { name: 'Librarian' }]);
    assert.deepEqual(map.activities[0], [{ name: 'Find a book' }]);
  });

  test('two steps can swap names in one call', () => {
    const map = library();
    updateBackbone(map, { steps: [{ name: 'Search', set: { name: 'Return' } }, { name: 'Return', set: { name: 'Search' } }] });
    assert.deepEqual(map.steps.map(step => step.name), ['Return', 'Reserve', 'Search']);
  });

  test('a user is renamed, moved and given details, and one is added and one removed', () => {
    const map = library();
    const done = updateBackbone(map, {
      users: [{ name: 'Reader', set: { name: 'Member', step: 'Reserve', details: 'Has a card' } }],
      add_users: [{ name: 'Librarian', step: 'Return' }],
      add_activities: [{ name: 'Give it back', step: 'Return', details: 'At the desk' }],
      remove_activities: ['Find a book'],
    });
    assert.deepEqual(map.users, [[], [{ name: 'Member', details: 'Has a card' }], [{ name: 'Librarian' }]]);
    assert.deepEqual(map.activities, [[], [], [{ name: 'Give it back', details: 'At the desk' }]]);
    assert.deepEqual([done.usersChanged, done.usersAdded, done.usersRemoved, done.activitiesAdded, done.activitiesRemoved, done.renamed], [1, 1, 0, 1, 1, 0]);
    // The cards are untouched
    assert.deepEqual(names(map, 0, 0), ['Search by title']);
  });

  test('names in a call are the names before it, so a user can go over a step renamed in the same call', () => {
    const map = library();
    updateBackbone(map, { steps: [{ name: 'Return', set: { name: 'Give back' } }], add_users: [{ name: 'Librarian', step: 'Return' }] });
    assert.deepEqual(map.steps.map(step => step.name), ['Search', 'Reserve', 'Give back']);
    assert.deepEqual(map.users[2], [{ name: 'Librarian' }]);
  });

  test('what is not there, or not clear, is refused with what the story map has', () => {
    const map = library();
    says(() => updateBackbone(map, { users: [{ name: 'Guest', set: { name: 'Visitor' } }] }), /There is no user named "Guest"\. The story map has: "Reader"\./);
    says(() => updateBackbone(map, { users: [{ name: 'Reader', set: { colour: 'red' } }] }), /Give what to change on the user/);
    says(() => updateBackbone(map, { add_users: [{ name: 'Guest' }] }), /Say which step "Guest" is over/);
    says(() => updateBackbone(map, {}), /Give a change to make/);
    map.users[2].push({ name: 'Reader' });
    says(() => updateBackbone(map, { remove_users: ['Reader'] }), /2 are named "Reader"\. Say which one by the step it is over\./);
    updateBackbone(map, { users: [{ name: 'Reader', step: 'Return', set: { name: 'Returner' } }] });
    assert.deepEqual(map.users.map(cell => cell.map(card => card.name)), [['Reader'], [], ['Returner']]);
  });
});

describe('changing the legend', () => {
  test('an entry is added with a color by name or by its hex digits', () => {
    const map = library();
    const done = updateLegend(map, { add: [{ label: ' Risks ', color: 'Rose' }, { label: 'Notes', color: '#A5F3FC' }] });
    assert.equal(done.added, 2);
    assert.deepEqual(map.legend.slice(2), [{ label: 'Risks', color: '#fecdd3' }, { label: 'Notes', color: '#a5f3fc' }]);
    says(() => updateLegend(map, { add: [{ label: 'Ideas', color: 'beige' }] }), /A legend color is one of: red, rose, /);
    says(() => updateLegend(map, { add: [{ label: 'Ideas' }] }), /Give the color of the entry "Ideas"/);
    says(() => updateLegend(map, { add: [{ label: '', color: 'red' }] }), /A legend entry needs a label/);
    says(() => updateLegend(map, { add: [{ label: 'questions', color: 'red' }] }), /There is already a legend entry named "questions"/);
    says(() => updateLegend(map, { add: [{ label: 'Ideas', color: 'lime' }] }), /The color lime is taken by the entry "Questions".*Free colors: red, orange/);
    says(() => updateLegend(map, { add: [{ label: 'Ideas', color: 'red', icon: 'x' }] }), /does not take "icon"/);
  });

  test('an entry is renamed, and its cards stay with it', () => {
    const map = library();
    const done = updateLegend(map, { entries: [{ label: 'questions', set: { label: 'Open questions' } }] });
    assert.deepEqual([done.renamed, done.recolored, done.cards], [1, 0, 0]);
    assert.deepEqual(map.legend[1], { color: '#bef264', label: 'Open questions' });
    assert.equal(map.slices[1].cards[1][0].color, '#bef264');
    says(() => updateLegend(map, { entries: [{ label: 'Risks', set: { label: 'x' } }] }), /The legend has no entry named "Risks"\. It has: "Tasks", "Open questions"\./);
    says(() => updateLegend(map, { entries: [{ label: 'Tasks', set: {} }] }), /Give the new label or color of the entry "Tasks"/);
    says(() => updateLegend(map, { entries: [{ label: 'Tasks', set: { label: 'Open questions' } }] }), /already a legend entry named "Open questions"/);
  });

  test('the cards of an entry change color with it', () => {
    const map = library();
    const done = updateLegend(map, { entries: [{ label: 'Questions', set: { color: 'purple' } }] });
    assert.deepEqual([done.recolored, done.cards, done.plainLeft], [1, 1, 0]);
    assert.equal(map.legend[1].color, '#d8b4fe');
    assert.equal(map.slices[1].cards[1][0].color, '#d8b4fe');
    assert.equal(map.slices[0].cards[0][0].color, undefined);
  });

  test('two entries can swap colors, and their cards swap too', () => {
    const map = library();
    map.slices[0].cards[0][0].color = '#fef08a';
    updateLegend(map, { entries: [{ label: 'Tasks', set: { color: 'lime' } }, { label: 'Questions', set: { color: 'yellow' } }] });
    assert.deepEqual(map.legend.map(entry => entry.color), ['#bef264', '#fef08a']);
    assert.equal(map.slices[0].cards[0][0].color, '#bef264');
    assert.equal(map.slices[1].cards[1][0].color, '#fef08a');
  });

  test('cards with no color of their own stay as they are when the task color moves', () => {
    const map = library();
    const done = updateLegend(map, { entries: [{ label: 'Tasks', set: { color: 'green' } }] });
    assert.deepEqual([done.cards, done.plainLeft], [0, 4]);
    assert.equal(map.slices[0].cards[0][0].color, undefined);
  });

  test('a removed entry leaves its cards their color', () => {
    const map = library();
    const done = updateLegend(map, { remove: ['Questions'] });
    assert.equal(done.removed, 1);
    assert.deepEqual(done.left, [{ label: 'Questions', color: '#bef264', cards: 1 }]);
    assert.deepEqual(map.legend, [{ color: '#fef08a', label: 'Tasks' }]);
    assert.equal(map.slices[1].cards[1][0].color, '#bef264');
  });

  test('a call that fails changes nothing, and a color freed in the call can be taken in it', () => {
    const map = library();
    const before = JSON.stringify(map);
    says(() => updateLegend(map, { entries: [{ label: 'Questions', set: { color: 'red' } }], add: [{ label: 'Risks', color: 'beige' }] }), /A legend color is one of/);
    says(() => updateLegend(map, { entries: [{ label: 'Questions', set: { color: 'red' } }], remove: ['Questions'] }), /The same legend entry is named twice/);
    says(() => updateLegend(map, {}), /Give a change to make/);
    assert.equal(JSON.stringify(map), before);
    updateLegend(map, { remove: ['Questions'], add: [{ label: 'Risks', color: 'lime' }] });
    assert.deepEqual(map.legend.map(entry => entry.label), ['Tasks', 'Risks']);
  });

  test('a legend takes one entry for each color', () => {
    const map = library();
    map.legend = [];
    const colors = ['red', 'rose', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'purple', 'fuchsia', 'pink'];
    updateLegend(map, { add: colors.map(color => ({ label: color, color })) });
    assert.equal(map.legend.length, 14);
    says(() => updateLegend(map, { add: [{ label: 'One more', color: 'red' }] }), /A legend takes up to 14 entries/);
  });
});
