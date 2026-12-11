import { createHash } from 'node:crypto';
import { test, expect, openMap } from './fixtures.js';

const notes = (page) => page.locator('#notesEditor .cm-content');
const openNotes = async (page) => {
  await page.locator('#notesToggle').click();
  await expect(notes(page)).toBeVisible();
};
const shown = (page) => notes(page).evaluate(el => el.innerText);

test('the notepad shows Markdown formatted, and a click leaves it formatted', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('## Plan\nShip the **MVP** first, see https://example.com/plan\n- [ ] Book the retro');
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');

  await expect(notes(page).locator('.cm-md-bold')).toHaveText('MVP');
  await expect(notes(page).locator('.cm-md-task')).toHaveCount(1);
  await expect(notes(page).locator('.cm-md-link')).toHaveAttribute('data-url', 'https://example.com/plan');
  const text = await shown(page);
  expect(text).not.toContain('##');
  expect(text).not.toContain('**');

  // A heading stays the size of the text around it, so every line sits on its rule
  const sizes = await notes(page).evaluate(el => [el.querySelector('.cm-md-heading'), el.querySelector('.cm-line:not(.cm-md-heading)')].map(line => getComputedStyle(line).fontSize));
  expect(sizes[0]).toBe(sizes[1]);

  // Ticking the box saves the note as Markdown
  await notes(page).locator('.cm-md-task').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('## Plan\nShip the **MVP** first, see https://example.com/plan\n- [x] Book the retro');

  // A click on bold text leaves it bold, with the formatting bar saying so
  await notes(page).locator('.cm-md-bold').click();
  expect(await shown(page)).not.toContain('**');
  await expect(page.locator('#notesBar [aria-pressed="true"]')).toHaveAttribute('data-format', 'bold');
});

test('two people type in the notepad at once, each seeing it formatted', async ({ page, createMap, openSecondTab, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  const other = await openSecondTab();
  await openMap(other, id);
  await openNotes(page);
  await openNotes(other);

  await notes(page).click();
  await page.keyboard.type('**From A**');
  await expect(notes(other).locator('.cm-md-bold')).toHaveText('From A');

  // The second person adds a line while the first still has the cursor in theirs
  await notes(other).click();
  await other.keyboard.press('Control+End');
  await other.keyboard.press('Enter');
  await other.keyboard.type('*From B*');
  await expect(notes(page).locator('.cm-md-italic')).toHaveText('From B');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('**From A**\n*From B*');
  // The name beside the other cursor keeps to its label on a list item, which is indented
  await other.keyboard.press('Enter');
  await other.keyboard.type('- an item');
  const label = notes(page).locator('.cm-md-item .cm-ySelectionInfo');
  await expect(label).toBeVisible();
  expect(await label.evaluate(el => getComputedStyle(el).textIndent)).toBe('0px');
  // Each sees symbols only where their own cursor is
  expect(await shown(page)).toContain('**From A**');
  expect(await shown(other)).not.toContain('**From A**');
});

test('a web address typed in the notepad opens on a click straight away, and its pencil starts a link for it', async ({ page, createMap, context, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  // The cursor is still right after the address
  await page.keyboard.type('see https://example.com/now');
  const link = notes(page).locator('.cm-md-link');
  const [opened] = await Promise.all([context.waitForEvent('page'), link.click()]);
  expect(opened.url()).toBe('https://example.com/now');
  await opened.close();

  // With the cursor elsewhere the pencil shows. It makes a link with no words yet, cursor in the square brackets
  await page.keyboard.press('Home');
  await notes(page).locator('.cm-md-edit').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('see [](https://example.com/now)');
  await expect(notes(page).locator('.cm-md-edit')).toHaveCount(0);
  // Left without words, it goes back to the address alone
  await page.keyboard.press('Home');
  await expect.poll(async () => (await shown(page)).trim()).toBe('see https://example.com/now');

  // With words typed, it stays a link
  await notes(page).locator('.cm-md-edit').click();
  await page.keyboard.type('the plan');
  await page.keyboard.press('Home');
  expect((await shown(page)).trim()).toBe('see the plan');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('see [the plan](https://example.com/now)');
});

test('on a locked story map the notepad shows formatted and nothing in it can be changed', async ({ page, createMap, pullMap, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('- [ ] task with [a link](https://example.com/a)');
  await page.keyboard.press('Home');
  const saved = '- [ ] task with [a link](https://example.com/a)';
  await expect.poll(async () => (await pullMap(id)).notes).toBe(saved);

  const passwordHash = createHash('sha256').update('secret').digest('hex');
  expect((await request.post(`/api/lock/${id}`, { data: { passwordHash } })).status()).toBe(200);
  await page.reload();
  await expect(page.locator('.step')).toHaveCount(3);
  await openNotes(page);
  await expect(notes(page).locator('.cm-md-task')).toHaveCount(1);
  await expect(notes(page).locator('.cm-md-edit')).toHaveCount(0);

  // Ticking, typing, the shortcuts, cutting and pasting all leave the note as it was
  await notes(page).locator('.cm-md-task').click({ force: true });
  await notes(page).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+x');
  await page.evaluate(() => navigator.clipboard.writeText('https://example.com/evil'));
  await page.keyboard.press('Control+v');
  await page.keyboard.type('~~');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  expect((await pullMap(id)).notes).toBe(saved);
  expect(await notes(page).locator('.cm-md-task').isChecked()).toBe(false);
});

test('a block of code in the notepad takes no extra lines, and a long note formats only what is on screen', async ({ page, createMap }) => {
  await openMap(page, await createMap());
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('before\n```\ncode\n```\nafter');
  const lineHeights = () => notes(page).evaluate(el => [...el.querySelectorAll('.cm-line')].map(line => Math.round(line.getBoundingClientRect().height)));
  expect(await lineHeights()).toEqual([25, 0, 25, 0, 25]);
  // With the cursor in the block its backtick lines are whole lines again
  await notes(page).locator('.cm-md-codeblock').click();
  expect(await lineHeights()).toEqual([25, 25, 25, 25, 25]);

  // 2,000 formatted lines: only the ones near the window are worked out
  await notes(page).evaluate((el) => { el.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, '**bold** line\n'.repeat(2000)); });
  await page.keyboard.press('Control+Home');
  await expect(notes(page).locator('.cm-md-bold').first()).toBeVisible();
  expect(await notes(page).locator('.cm-md-bold').count()).toBeLessThan(300);
});

test('a link keeps its Markdown hidden with the cursor resting beside it', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('see [the plan](https://example.com/p)');
  // The cursor is just after the link, as after a click on the end of the line
  expect((await shown(page)).trim()).toBe('see the plan');
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  expect((await shown(page)).trim()).toBe('see the plan');
  // Typing carries on after the link
  await page.keyboard.type(' today');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('see [the plan](https://example.com/p) today');

  // Backspace against the link shows its Markdown first, and takes nothing
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  expect(await shown(page)).toContain('[the plan](https://example.com/p');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('see [the plan](https://example.com/p)');
  // The arrow keys show it too, once the cursor is inside
  await page.keyboard.press('End');
  expect((await shown(page)).trim()).toBe('see the plan');
  await page.keyboard.press('ArrowLeft');
  expect(await shown(page)).toContain('[the plan]');
});

test('a link ending in #notes opens the story map with the notepad showing', async ({ page, createMap, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = await createMap();
  await page.goto(`/${id}#notes`);
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(notes(page)).toBeVisible();
  await expect(page.locator('.panel-tab[data-section="notepad"]')).toHaveClass(/active/);

  // Closed by hand it stays closed, and the same link typed again on the open story map opens it
  await page.locator('#notesToggle').click();
  await expect(notes(page)).toBeHidden();
  await page.evaluate(() => { location.hash = ''; });
  await page.evaluate(() => { location.hash = '#notes'; });
  await expect(notes(page)).toBeVisible();

  // The button at the top of the notepad copies that link
  await page.locator('#notesCopyLink').click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(`${new URL(page.url()).origin}/${id}#notes`);

  // A plain link leaves the notepad shut
  await page.goto('about:blank');
  await page.goto(`/${id}`);
  await expect(page.locator('.step')).toHaveCount(3);
  await expect(notes(page)).toBeHidden();
});

test('selected text keeps its formatting, and the formatting bar shows and changes it', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('Ship the **card payment** flow first\nAsk the baristas');
  // The bar is along the bottom of the notepad, under the notes, with nothing pressed on plain words
  const bar = page.locator('#notesBar');
  const pressed = () => bar.locator('[aria-pressed="true"]').evaluateAll(buttons => buttons.map(button => button.dataset.format));
  await expect(bar).toBeVisible();
  const editorBox = await page.locator('#notesEditor').boundingBox();
  expect((await bar.boundingBox()).y).toBeGreaterThanOrEqual(editorBox.y + editorBox.height - 1);
  expect(await pressed()).toEqual([]);

  // A selected bold word stays bold, with no symbols showing, and the bar says it is bold
  await notes(page).locator('.cm-md-bold').dblclick();
  await expect(bar).toBeVisible();
  await expect(notes(page).locator('.cm-md-symbol')).toHaveCount(0);
  expect((await shown(page)).split('\n')[0]).toBe('Ship the card payment flow first');
  expect(await pressed()).toEqual(['bold']);
  // Hovering a button names it and gives its shortcut
  await expect(bar.locator('[data-format="bold"]')).toHaveAttribute('title', 'Bold (Ctrl+B)');
  await expect(bar.locator('[data-format="link"]')).toHaveAttribute('title', 'Link (Ctrl+K)');
  await expect(bar.locator('[data-format="quote"]')).toHaveAttribute('title', 'Quote');

  // Bold comes off, symbols and all, and the words stay selected
  await bar.locator('[data-format="bold"]').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('Ship the card payment flow first\nAsk the baristas');
  expect(await pressed()).toEqual([]);
  await bar.locator('[data-format="italic"]').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('Ship the *card payment* flow first\nAsk the baristas');
  expect(await pressed()).toEqual(['italic']);

  // A line style for the line the selection is on, and a link with the cursor where its address goes
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Shift+Home');
  await bar.locator('[data-format="task"]').click();
  await expect(notes(page).locator('.cm-md-task')).toHaveCount(1);
  expect(await pressed()).toEqual(['task']);
  // The Link button asks for the address in the window a card uses for its link
  await bar.locator('[data-format="link"]').click();
  await expect(page.locator('.dialog-message')).toHaveText('Enter URL (https:// or http://):');
  // An address typed without https:// gets it
  await page.locator('.dialog-input').fill('example.com/baristas');
  await page.locator('.dialog-btn-ok').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('Ship the *card payment* flow first\n- [ ] [Ask the baristas](https://example.com/baristas)');

  // With the cursor on plain words nothing is pressed
  await page.keyboard.press('Control+Home');
  await expect.poll(pressed).toEqual([]);
});

test('Bold comes off a piece with the cursor at its edge, where the bar shows it on', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('**Arun:** payouts need testing\nFlow for **card payment**');
  const bar = page.locator('#notesBar');
  const bold = bar.locator('[data-format="bold"]');

  // At the start of the line, before the bold words
  await page.keyboard.press('Control+Home');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await bold.click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('Arun: payouts need testing\nFlow for **card payment**');
  await expect(bold).toHaveAttribute('aria-pressed', 'false');

  // At the end of the line, after the bold words, with the shortcut
  await page.keyboard.press('Control+End');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+b');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('Arun: payouts need testing\nFlow for card payment');
});

test('Code on several lines makes a block of code, and takes it off again', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('The call\nPOST /orders/42/pay\nAccept: **json**\nThen wait');
  const code = page.locator('#notesBar [data-format="code"]');
  const saved = async () => (await pullMap(id)).notes;

  // Two whole lines selected: Code stays enabled, where the other styles for words do not
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await expect(code).toBeEnabled();
  await expect(page.locator('#notesBar [data-format="bold"]')).toBeDisabled();
  await code.click();
  await expect.poll(saved).toBe('The call\n```\nPOST /orders/42/pay\nAccept: **json**\n```\nThen wait');
  // Inside the block the symbols stay as typed, and Code shows as on
  await expect(notes(page).locator('.cm-md-bold')).toHaveCount(0);
  await expect(code).toHaveAttribute('aria-pressed', 'true');

  // A second click takes the block off and keeps the lines
  await code.click();
  await expect.poll(saved).toBe('The call\nPOST /orders/42/pay\nAccept: **json**\nThen wait');
  await expect(code).toHaveAttribute('aria-pressed', 'false');

  // The shortcut does the same, and with only a cursor in a block it takes the block off
  await page.keyboard.press('Control+e');
  await expect.poll(saved).toBe('The call\n```\nPOST /orders/42/pay\nAccept: **json**\n```\nThen wait');
  await page.keyboard.press('ArrowLeft');
  await expect(code).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+e');
  await expect.poll(saved).toBe('The call\nPOST /orders/42/pay\nAccept: **json**\nThen wait');

  // On one line, Code is still code inside a sentence
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await code.click();
  await expect.poll(saved).toBe('`The call`\nPOST /orders/42/pay\nAccept: **json**\nThen wait');
});

test('with hidden symbols, the arrow keys and Backspace act on the letters, and typing beside bold text is plain', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.keyboard.type('the **plan** works');
  // Back to before "works": one press for the space, then one for each side of the hidden symbols
  for (let i = 0; i < ' works'.length; i++) await page.keyboard.press('ArrowLeft');
  await expect(notes(page).locator('.cm-md-symbol')).toHaveCount(0);
  // Typing at the end of the bold word is plain
  await page.keyboard.type('!');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('the **plan**! works');
  await page.keyboard.press('Backspace');
  // Backspace now takes the last bold letter, never a symbol
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('the **pla** works');
  // One press of the arrow moves one letter, into the bold word
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('i');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('the **plia** works');
  await expect(notes(page).locator('.cm-md-bold')).toHaveText('plia');
  // Ctrl+B with the cursor in the bold word takes the bold off
  await page.keyboard.press('Control+b');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('the plia works');
});

test('a selection that takes one end of a link and misses its hidden address cuts, deletes and copies the whole link', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  const LINK = '[the plan](https://example.com/p)';
  const write = async (text) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await page.keyboard.type(text);
    await expect.poll(async () => (await pullMap(id)).notes).toBe(text);
  };
  // From the start of the line, the way a drag from the left margin selects
  const selectFromStart = async (letters) => {
    await page.keyboard.press('Home');
    for (let i = 0; i < letters; i++) await page.keyboard.press('Shift+ArrowRight');
  };

  // "ab [the plan" is 12 places: the selection ends after the words, before the hidden address
  await write(`ab ${LINK} end`);
  await selectFromStart(12);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await pullMap(id)).notes).toBe(' end');

  // Cut takes the whole link, and it pastes back whole
  await write(`ab ${LINK} end`);
  await selectFromStart(12);
  await page.keyboard.press('Control+x');
  await expect.poll(async () => (await pullMap(id)).notes).toBe(' end');
  await page.keyboard.press('End');
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await pullMap(id)).notes).toBe(` endab ${LINK}`);

  // Stopping part way through the words leaves a link on the words that are left
  await write(`ab ${LINK} end`);
  await selectFromStart(8);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('[plan](https://example.com/p) end');

  // Typing over the selection replaces the link with what is typed
  await write(`ab ${LINK} end`);
  await selectFromStart(12);
  await page.keyboard.type('x');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('x end');
});

test('a line style pressed on an empty line leaves the cursor after its symbols', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  const bar = page.locator('#notesBar');
  await notes(page).click();
  // Each button is pressed first, on an empty line, and the words are typed after
  await bar.locator('[data-format="heading"]').click();
  await page.keyboard.type('Title');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await bar.locator('[data-format="task"]').click();
  await page.keyboard.type('paris');
  // Enter carries the list on, and Enter on the empty item ends it
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await bar.locator('[data-format="number"]').click();
  await page.keyboard.type('first');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('## Title\n\n- [ ] paris\n1. first');
  // A cursor part way through the words keeps its place in them
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await bar.locator('[data-format="number"]').click();
  await page.keyboard.type('X');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('## Title\n\n- [ ] paris\nfirXst');
});

test('Struck out pressed on an empty line is not drawn as a block of code', async ({ page, createMap, pullMap }) => {
  const id = await createMap();
  await openMap(page, id);
  await openNotes(page);
  await notes(page).click();
  await page.locator('#notesBar [data-format="strike"]').click();
  await expect.poll(async () => (await pullMap(id)).notes).toBe('~~~~');
  await expect(notes(page).locator('.cm-md-code-block, .cm-md-fence, .cm-md-codeblock')).toHaveCount(0);
  await page.keyboard.type('gone');
  await expect.poll(async () => (await pullMap(id)).notes).toBe('~~gone~~');
  await expect(notes(page).locator('.cm-md-strike')).toHaveText('gone');
});

test('a link to the notes waits for the editor, so the notepad never opens empty', async ({ page, createMap }) => {
  const id = await createMap('name: Notes link\nnotes: |-\n  ## Plan\n  Ship the **MVP** first\nsteps:\n  - Search\nslices:\n  - name: MVP\n    cards:\n      Search:\n        - name: Search the menu\n');
  // A slow editor, and a watch for the notepad showing before its text is in place
  await page.route('**/vendor/codemirror.bundle.js', async (route) => {
    await new Promise(resolve => setTimeout(resolve, 1200));
    await route.continue();
  });
  await page.addInitScript(() => {
    const watch = () => {
      const open = document.querySelector('.panel-section[data-section="notepad"].open');
      const loading = document.getElementById('loadingIndicator')?.classList.contains('visible');
      if (open && !loading && !document.querySelector('#notesEditor .cm-content')?.textContent.includes('Plan')) window.__emptyShown = true;
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  await page.goto(`/${id}#notes`);
  await expect(notes(page).locator('.cm-md-bold')).toHaveText('MVP');
  expect(await page.evaluate(() => !!window.__emptyShown)).toBe(false);
});
