import { describe, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { lineBlock, isFence, codeBlockAt, inlineMarks, markdownToHtml, formatState, linkAround, withLineStyle, styledPieceAt, stepPastSymbols, deleteTarget, balanceSelection, balancedCopy } from '../../src/core/markdown-marks.js';
import { enterAction } from '../../src/core/list-enter.js';

const types = (line, start) => inlineMarks(line, start).map(m => `${m.type}:${line.slice(m.from, m.to)}`);

describe('Markdown in a card description', () => {
    test('headings, lists, tasks and quotes are told apart by how the line starts', () => {
        assert.deepEqual(lineBlock('## Problem'), { type: 'heading', level: 2, marker: 3 });
        assert.equal(lineBlock('#hashtag'), null);
        assert.deepEqual(lineBlock('- item'), { type: 'bullet', markerFrom: 0, marker: 2 });
        assert.deepEqual(lineBlock('  * item'), { type: 'bullet', markerFrom: 2, marker: 4 });
        assert.equal(lineBlock('- [x] done').checked, true);
        assert.deepEqual(lineBlock('- [ ] todo').box, { from: 2, to: 5, end: 6 });
        assert.equal(lineBlock('2. second').type, 'number');
        assert.equal(lineBlock('> said').type, 'quote');
        assert.equal(lineBlock('**bold** start'), null);
        assert.equal(lineBlock('*italic* start'), null);
        assert.equal(lineBlock('---'), null);
        assert.equal(isFence('```js'), true);
        assert.equal(isFence('~~~'), true);
        // An empty struck out pair, as the bar leaves it before the words are typed
        assert.equal(isFence('~~~~'), false);
        assert.equal(isFence('~~~~~'), true);
        assert.equal(isFence('~~~~ js'), true);
        assert.equal(isFence('```points``` in a sentence'), false);
    });

    test('bold, italic, strike, code and links are found with their symbols', () => {
        assert.deepEqual(types('a **b** c *d* ~~e~~ `f`'), ['bold:**b**', 'italic:*d*', 'strike:~~e~~', 'code:`f`']);
        const [bold] = inlineMarks('x **yes** z');
        assert.deepEqual([bold.open, bold.close], [[2, 4], [7, 9]]);
        const [link] = inlineMarks('see [COF-120](https://example.com/a_b_c) now');
        assert.equal(link.url, 'https://example.com/a_b_c');
        assert.deepEqual([link.open, link.close], [[4, 5], [12, 40]]);
    });

    test('symbols inside code, link addresses and words are left alone', () => {
        assert.deepEqual(types('`a **b** c`'), ['code:`a **b** c`']);
        // Two or three backticks each side work in a sentence too, and can hold a single one
        assert.deepEqual(types('about 8 more ```points```.'), ['code:```points```']);
        assert.deepEqual(types('run ``a `b` c`` now'), ['code:``a `b` c``']);
        assert.deepEqual(inlineMarks('x ```y``` z')[0].open, [2, 5]);
        assert.deepEqual(types('snake_case_name and 2 * 3 * 4'), []);
        assert.deepEqual(types('go to https://example.com/x_y_z.'), ['url:https://example.com/x_y_z']);
        assert.deepEqual(types('* item with *stress*', 2), ['italic:*stress*']);
        assert.deepEqual(types('![alt](https://example.com/p.png)'), ['url:https://example.com/p.png']);
        // A strike or bold around a web address or a link takes in the whole of it
        assert.deepEqual(types('~~see https://x.io/a~~'), ['strike:~~see https://x.io/a~~', 'url:https://x.io/a']);
        assert.deepEqual(types('~~pay by [card](https://x.io/c)~~'), ['strike:~~pay by [card](https://x.io/c)~~', 'link:[card](https://x.io/c)']);
    });

    test('copied Markdown has a formatted copy for apps that take formatting', () => {
        assert.equal(markdownToHtml('## Problem\nNo **quick** way, see [COF-1](https://example.com/1).'),
            '<h2>Problem</h2><p>No <strong>quick</strong> way, see <a href="https://example.com/1">COF-1</a>.</p>');
        assert.equal(markdownToHtml('- one\n- [x] *two*\n\n1. three'), '<ul><li>one</li><li>\u2611 <em>two</em></li></ul><ol><li>three</li></ol>');
        assert.equal(markdownToHtml('a\nb\n\n> c'), '<p>a<br>b</p><blockquote>c</blockquote>');
        assert.equal(markdownToHtml('```\n<b> & **x**\n```'), '<pre><code>&lt;b&gt; &amp; **x**</code></pre>');
        // Text is escaped, and only http and https addresses become links
        assert.equal(markdownToHtml('<script> [x](javascript:alert)'), '<p>&lt;script&gt; <a>x</a></p>');
    });

    test('Enter carries on a list of any kind and ends it on an empty item', () => {
        const at = (text) => enterAction(text, text.length, text.length);
        assert.equal(at('- one').insert, '\n- ');
        assert.equal(at('* one').insert, '\n* ');
        assert.equal(at('  + one').insert, '\n  + ');
        assert.equal(at('- [x] one').insert, '\n- [ ] ');
        assert.equal(at('9. nine').insert, '\n10. ');
        assert.deepEqual(at('one\n* '), { from: 4, to: 6, insert: '', caret: 4 });
        assert.deepEqual(at('- [ ] '), { from: 0, to: 6, insert: '', caret: 0 });
        assert.equal(at('plain'), null);
        assert.equal(at('**bold**'), null);
    });
});

describe('formatState', () => {
  const on = (line, from, to) => Object.entries(formatState(line, from, to)).filter(([, value]) => value).map(([key]) => key);

  test('a style is on when one piece of it holds the whole selection', () => {
    assert.deepEqual(on('x **word** y', 4, 8), ['bold']);
    assert.deepEqual(on('x **word** y', 2, 10), ['bold']);
    assert.deepEqual(on('x **word** y', 0, 8), []);
    assert.deepEqual(on('see [docs](https://example.com) and `code`', 5, 9), ['link']);
    assert.deepEqual(on('see [docs](https://example.com) and `code`', 37, 41), ['code']);
  });

  test('the line styles describe the line', () => {
    assert.deepEqual(on('## Plan', 3, 7), ['heading']);
    assert.deepEqual(on('- item', 2, 6), ['bullet']);
    assert.deepEqual(on('- [x] item', 6, 10), ['task']);
    assert.deepEqual(on('2. item', 3, 7), ['number']);
    assert.deepEqual(on('> said', 2, 6), ['quote']);
  });

  test('linkAround gives the link that holds the selection', () => {
    assert.equal(linkAround('see [docs](https://example.com) now', 5, 9).url, 'https://example.com');
    assert.equal(linkAround('see [docs](https://example.com) now', 0, 3), null);
  });
});

describe('withLineStyle', () => {
  test('gives lines a style, numbering a numbered list and leaving empty lines alone', () => {
    assert.deepEqual(withLineStyle(['one', '', 'two'], 'number'), ['1. one', '', '2. two']);
    assert.deepEqual(withLineStyle(['one', 'two'], 'bullet'), ['- one', '- two']);
    assert.deepEqual(withLineStyle(['one'], 'task'), ['- [ ] one']);
    assert.deepEqual(withLineStyle(['one'], 'quote'), ['> one']);
    assert.deepEqual(withLineStyle([''], 'heading'), ['## ']);
  });

  test('takes the style off when every line already has it', () => {
    assert.deepEqual(withLineStyle(['1. one', '2. two'], 'number'), ['one', 'two']);
    assert.deepEqual(withLineStyle(['## Plan'], 'heading'), ['Plan']);
    assert.deepEqual(withLineStyle(['- [x] done'], 'task'), ['done']);
  });

  test('swaps one style for another and keeps the indent of a list', () => {
    assert.deepEqual(withLineStyle(['- one', 'two'], 'bullet'), ['- one', '- two']);
    assert.deepEqual(withLineStyle(['  - one'], 'task'), ['  - [ ] one']);
    assert.deepEqual(withLineStyle(['- one'], 'heading'), ['## one']);
    assert.deepEqual(withLineStyle(['- [ ] one'], 'bullet'), ['- one']);
  });
});

describe('hidden symbols and the cursor', () => {
  // ** at 4 to 6, the words at 6 to 18, ** at 18 to 20
  const line = 'the **product plan**, Asana';

  test('an arrow key steps over the symbols with the letter beside them', () => {
    assert.equal(stepPastSymbols(line, 5, 1), 7);
    assert.equal(stepPastSymbols(line, 6, -1), 4);
    assert.equal(stepPastSymbols(line, 18, 1), 20);
    assert.equal(stepPastSymbols(line, 19, -1), 17);
    assert.equal(stepPastSymbols(line, 10, 1), 10);
  });

  test('a click just inside a piece lands just outside it', () => {
    assert.equal(stepPastSymbols(line, 18, 0), 20);
    assert.equal(stepPastSymbols(line, 6, 0), 4);
    assert.equal(stepPastSymbols('a **b** c', 5, 1), 7);
  });

  test('Backspace and Delete take the letter on the far side of the symbols', () => {
    assert.deepEqual(deleteTarget(line, 20, -1), { from: 17, to: 18 });
    assert.deepEqual(deleteTarget(line, 4, 1), { from: 6, to: 7 });
    assert.equal(deleteTarget(line, 10, -1), null);
    assert.equal(deleteTarget(line, 22, -1), null);
  });

  test('the last letter of a piece takes its symbols with it', () => {
    assert.deepEqual(deleteTarget('a **b** c', 7, -1), { from: 2, to: 7 });
    assert.deepEqual(deleteTarget('**b**', 0, 1), { from: 0, to: 5 });
  });

  test('a cursor is in a piece when it is among its words, not at their edge', () => {
    assert.equal(styledPieceAt(line, 10).type, 'bold');
    assert.equal(styledPieceAt(line, 6), null);
    assert.equal(styledPieceAt(line, 18), null);
    assert.equal(styledPieceAt(line, 10, 'italic'), null);
  });

  test('with edges, a cursor at either end of a piece is in it, as the bar shows it', () => {
    const text = '**Arun:** Stripe';
    for (const at of [0, 2, 5, 7, 9]) assert.equal(styledPieceAt(text, at, 'bold', true).type, 'bold');
    assert.equal(styledPieceAt(text, 10, 'bold', true), null);
    assert.equal(styledPieceAt(text, 0, 'italic', true), null);
    // The bar shows Bold as on at each of those places
    for (const at of [0, 2, 5, 7, 9]) assert.equal(formatState(text, at, at).bold, true);
  });
});

describe('a selection that takes one end of a link and misses the other', () => {
  const line = '- [QA Tracker](https://x.io/a) and **bold words** end';
  // What is left of the line after the selection is deleted with the pieces kept whole
  const cut = (from, to) => {
    const { also, back } = balanceSelection(line, from, to);
    const gone = (i) => (i >= from && i < to) || also.some(([a, b]) => i >= a && i < b);
    let left = '';
    for (let i = 0; i <= line.length; i++) {
      for (const item of back) if (item.at === i) left += item.text;
      if (i < line.length && !gone(i)) left += line[i];
    }
    return left;
  };

  test('from the start of the line to the end of the words takes the whole link', () => {
    assert.equal(cut(0, 13), ' and **bold words** end');
    assert.equal(balancedCopy(line, 0, 13), '- [QA Tracker](https://x.io/a)');
  });

  test('stopping part way through the words leaves a link on the words that are left', () => {
    assert.equal(cut(0, 6), '[Tracker](https://x.io/a) and **bold words** end');
    assert.equal(balancedCopy(line, 0, 6), '- [QA](https://x.io/a) ');
  });

  test('stopping just past the hidden opening bracket leaves the link as it was', () => {
    assert.equal(cut(0, 3), '[QA Tracker](https://x.io/a) and **bold words** end');
    assert.equal(balancedCopy(line, 0, 3), '- ');
  });

  test('starting part way through the words and running past the link works the same from the other end', () => {
    assert.equal(cut(6, 34), '- [QA](https://x.io/a)  **bold words** end');
    assert.equal(balancedCopy(line, 6, 34), '[Tracker](https://x.io/a) and');
    assert.equal(cut(13, 34), '- [QA Tracker](https://x.io/a) **bold words** end');
    assert.equal(cut(3, 34), '-  **bold words** end');
  });

  test('bold breaks and mends the same way', () => {
    assert.equal(cut(31, 41), '- [QA Tracker](https://x.io/a)  **words** end');
    assert.equal(balancedCopy(line, 31, 41), 'and **bold**');
    assert.equal(balancedCopy(line, 31, 42), 'and **bold** ');
    assert.equal(cut(31, 39), '- [QA Tracker](https://x.io/a) **ld words** end');
  });

  test('a selection inside the words, or of the whole piece, is left alone', () => {
    assert.deepEqual(balanceSelection(line, 3, 13), { also: [], back: [] });
    assert.deepEqual(balanceSelection(line, 4, 8), { also: [], back: [] });
    assert.deepEqual(balanceSelection(line, 2, 30), { also: [], back: [] });
    assert.deepEqual(balanceSelection(line, 5, 5), { also: [], back: [] });
  });

  test('lines are in a block of code when they sit between its two fence lines, or on them', () => {
    // Fences on lines 2 and 5, and an open one on line 8 that runs to the end
    assert.deepEqual(codeBlockAt([2, 5, 8], 3, 4), { open: 2, close: 5 });
    assert.deepEqual(codeBlockAt([2, 5, 8], 2, 5), { open: 2, close: 5 });
    assert.deepEqual(codeBlockAt([2, 5, 8], 9, 12), { open: 8, close: null });
    // Before the block, after it, and a selection that starts outside it
    assert.equal(codeBlockAt([2, 5, 8], 1, 1), null);
    assert.equal(codeBlockAt([2, 5, 8], 6, 7), null);
    assert.equal(codeBlockAt([2, 5, 8], 1, 4), null);
    assert.equal(codeBlockAt([2, 5, 8], 4, 6), null);
    assert.equal(codeBlockAt([], 1, 3), null);
  });
});
