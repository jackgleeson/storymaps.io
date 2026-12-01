import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { enterAction } from '../../src/core/list-enter.js';

// Apply an edit to the text and mark the cursor with |, so each case reads as before and after
const apply = (text, edit) => {
  const out = edit.insert === undefined ? text : text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  return out.slice(0, edit.caret) + '|' + out.slice(edit.caret);
};
const enter = (marked) => {
  const at = marked.indexOf('|');
  const text = marked.replace('|', '');
  const edit = enterAction(text, at, at);
  return edit && apply(text, edit);
};

describe('enterAction', () => {
  test('adds a new line as usual on a plain line, whatever the next line holds', () => {
    assert.equal(enter('Ask the cook|\nThen the baristas'), null);
    assert.equal(enter('So that I eat well|'), null);
  });

  test('starts the next item in a list', () => {
    assert.equal(enter('## Done when\n- [ ] Shows matches|'), '## Done when\n- [ ] Shows matches\n- [ ] |');
  });

  test('ends the list on an empty item', () => {
    assert.equal(enter('## Done when\n- [ ] Shows matches\n- [ ] |'), '## Done when\n- [ ] Shows matches\n|');
  });

  test('leaves Enter alone mid-line, with a selection, or on a plain line', () => {
    assert.equal(enter('- Shows| matches'), null);
    assert.equal(enterAction('- Shows matches', 2, 7), null);
    assert.equal(enter('Some notes|'), null);
  });
});
