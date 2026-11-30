// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Files and saved story maps from before "stories" became "cards" and "body" became "details"
import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { currentKeys, OldKeyClash, STORED_CARDS, STORED_DETAILS, storedToCurrent, currentToStored } from '../../src/core/constants.js';
import { exportToYaml, importFromYaml, validateYaml, loadYaml } from '../../src/transfer/yaml.js';
import { serializeDoc, writeDocFromJson } from '../../server/serialization.js';

const OLD_YAML = `name: Shop
steps:
  - Browse
  - partial: checkout
partials:
  checkout:
    name: Checkout
    steps:
      - Pay
    stories:
      Pay:
        - name: Card form
          body: Number, date and code
slices:
  - name: MVP
    stories:
      Browse:
        - name: List drinks
          body: Hot and cold
`;

describe('YAML written with the old key', () => {
  test('opens, with its cards in the slices and in the partial', () => {
    const json = importFromYaml(OLD_YAML);
    assert.deepEqual(json.slices[0].cards[0][0], { name: 'List drinks', details: 'Hot and cold' });
    assert.equal(json.partialMaps[0].cards[0][0][0].details, 'Number, date and code');
    assert.ok(!('stories' in json.slices[0]));
  });

  test('is written back with the new key only', () => {
    const yaml = exportToYaml(importFromYaml(OLD_YAML));
    assert.match(yaml, /\n {4}cards:\n {6}Browse:\n/);
    assert.match(yaml, /\n {10}details: Hot and cold\n/);
    assert.doesNotMatch(yaml, /stories|body/);
    assert.deepEqual(importFromYaml(yaml).slices[0].cards, importFromYaml(OLD_YAML).slices[0].cards);
  });

  test('a step that happens to be named body or stories keeps its name', () => {
    const json = importFromYaml('name: Odd\nsteps:\n  - body\n  - stories\nslices:\n  - name: MVP\n    cards:\n      body:\n        - name: One\n      stories:\n        - name: Two\n');
    assert.deepEqual(json.steps.map(step => step.name), ['body', 'stories']);
    assert.deepEqual(json.slices[0].cards.map(cards => cards[0].name), ['One', 'Two']);
  });

  test('a card with both body and details is refused', () => {
    const result = validateYaml(loadYaml(OLD_YAML.replace('          body: Hot and cold', '          body: Hot and cold\n          details: Iced too')));
    assert.ok(result.errors.includes('slices[0].cards.Browse[0] has both "details" and "body". Keep "details" and remove "body"'));
  });

  test('is refused when a slice or a partial has both keys', () => {
    const both = OLD_YAML.replace('    stories:\n      Browse:', '    cards:\n      Browse:\n        - name: Other\n    stories:\n      Browse:');
    const result = validateYaml(loadYaml(both));
    assert.equal(result.valid, false);
    assert.ok(result.errors.includes('slices[0] has both "cards" and "stories". Keep "cards" and remove "stories"'));
    assert.throws(() => importFromYaml(both), /has both "cards" and "stories"/);
  });
});

describe('JSON written with the old key', () => {
  const old = () => ({
    app: 'storymap', v: 1, name: 'Shop',
    steps: [{ name: 'Browse' }], users: [[]], activities: [[]],
    slices: [{ name: 'MVP', stories: [[{ name: 'List drinks', body: 'Hot and cold' }]] }],
    partialMaps: [{ id: 'pm000001', name: 'Checkout', users: [[]], activities: [[]], steps: [{ name: 'Pay', body: 'At the till' }], stories: [[[{ name: 'Card form' }]]] }],
  });

  test('is read with the new key, in slices and partials, and the file given is not changed', () => {
    const given = old();
    const now = currentKeys(given);
    assert.deepEqual(now.slices[0].cards[0][0], { name: 'List drinks', details: 'Hot and cold' });
    assert.equal(now.partialMaps[0].steps[0].details, 'At the till');
    assert.equal(now.partialMaps[0].cards[0][0][0].name, 'Card form');
    assert.ok(!('stories' in now.slices[0]) && !('stories' in now.partialMaps[0]));
    assert.ok('stories' in given.slices[0]);
  });

  test('is refused when one place has both keys', () => {
    const both = old();
    both.slices[0].cards = [[]];
    assert.throws(() => currentKeys(both), OldKeyClash);
    assert.throws(() => currentKeys(both), /slices\[0\] has both "cards" and "stories"/);
    const card = old();
    card.slices[0].stories[0][0].details = 'Iced too';
    assert.throws(() => currentKeys(card), /slices\[0\]\.stories\[0\]\[0\] has both "details" and "body"/);
  });

  test('a story map with today\'s key comes back as it was', () => {
    const data = { name: 'Shop', notes: 'body and stories in the notes stay as typed', legend: [{ color: '#fef08a', label: 'Tasks' }], slices: [{ name: 'MVP', cards: [[{ name: 'One', details: 'Two' }]] }] };
    assert.deepEqual(currentKeys(data), data);
  });
});

describe('the name the cards are saved under', () => {
  const data = () => ({
    app: 'storymap', v: 1, name: 'Shop',
    steps: [{ name: 'Browse' }, { partialMapId: 'pm000001', partialMapOrigin: true }], users: [[], []], activities: [[], []],
    slices: [{ name: 'MVP', cards: [[{ name: 'List drinks', details: 'Hot and cold' }], []] }],
    partialMaps: [{ id: 'pm000001', name: 'Checkout', users: [[]], activities: [[]], steps: [{ name: 'Pay' }], cards: [[[{ name: 'Card form', details: 'Number, date and code' }]]] }],
  });

  test('a saved story map still holds its cards under the stored name, so tabs on older code read them', () => {
    const doc = new Y.Doc();
    writeDocFromJson(doc, data(), Y);
    const saved = doc.getMap('storymap').toJSON();
    assert.equal(STORED_CARDS, 'stories');
    assert.ok(STORED_CARDS in saved.slices[0] && !('cards' in saved.slices[0]));
    const partial = JSON.parse(saved.partialMaps)[0];
    assert.ok(STORED_CARDS in partial && !('cards' in partial));
    // And the details of a card under theirs
    assert.equal(STORED_DETAILS, 'body');
    const card = Object.values(saved.slices[0][STORED_CARDS])[0][0];
    assert.equal(card[STORED_DETAILS], 'Hot and cold');
    assert.ok(!('details' in card));
    assert.doesNotMatch(saved.partialMaps, /"details"|"cards"/);
  });

  test('what is read back out of it uses the new key', () => {
    const doc = new Y.Doc();
    writeDocFromJson(doc, data(), Y);
    const out = serializeDoc(doc);
    assert.equal(out.slices[0].cards[0][0].name, 'List drinks');
    assert.equal(out.slices[0].cards[0][0].details, 'Hot and cold');
    assert.equal(out.partialMaps[0].cards[0][0][0].details, 'Number, date and code');
    assert.doesNotMatch(JSON.stringify(out), /stories|"body"/);
  });

  test('the key keeps its place when a partial is saved, so the saved text is the same as before', () => {
    const stored = [{ id: 'a', name: 'P', stories: { s1: { c1: [{ id: 'x', name: 'One', body: 'Two', color: null }] } }, columns: [] }];
    assert.deepEqual(Object.keys(storedToCurrent(stored)[0]), ['id', 'name', 'cards', 'columns']);
    assert.deepEqual(Object.keys(storedToCurrent(stored)[0].cards.s1.c1[0]), ['id', 'name', 'details', 'color']);
    assert.equal(JSON.stringify(currentToStored(storedToCurrent(stored))), JSON.stringify(stored));
  });
});
