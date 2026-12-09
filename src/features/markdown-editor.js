// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Markdown in a CodeMirror editor: the text shows formatted, and a formatted piece shows its
// Markdown symbols only while the cursor or the selection is on it. The details of a card
// (body-editor.js) and the notepad (notepad.js) both use this. Only what is drawn changes: the
// text stays the plain Markdown that was typed, so saving and syncing carry on as before.

import { isValidUrl, withScheme } from '/src/core/constants.js';
import { showPrompt, showAlert } from '/src/core/modals.js';
import { lineBlock, isFence, codeBlockAt, inlineMarks, markdownToHtml, balanceSelection, balancedCopy, formatState, linkAround, withLineStyle, bareLine, styledPieceAt, stepPastSymbols, deleteTarget } from '/src/core/markdown-marks.js';

const MAX_FORMATTED_DOC = 200_000;

const EDIT_ICON = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

// Everything CodeMirror needs to show Markdown formatted
// A mouse, where text is selected by dragging and a small bar can sit above it. Not a touch screen.
const FINE_POINTER = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
// The editors with the mouse button held down in them
const pointerDown = new WeakSet();
// With a mouse, formatted text shows its symbols only while they are being typed by hand: from a
// symbol being typed until the cursor leaves the piece. These are the editors where that is so
// now, and the states of the text they were last drawn from, for the code that only has a state.
const typingSymbols = new WeakSet();
const typingSymbolStates = new WeakSet();
const SYMBOL_TYPED = /[*_~`#>\-\[\]]/;

const buildPreview = (cm) => {
    const { Decoration, ViewPlugin, WidgetType } = cm;

    class Bullet extends WidgetType {
        eq() { return true; }
        toDOM() {
            const dot = document.createElement('span');
            dot.className = 'cm-md-bullet';
            dot.textContent = '•';
            return dot;
        }
    }

    // The pencil after a link: a click on the link opens it, so this is what puts the cursor in
    // it, to show its Markdown for editing
    // "end" is set for a web address written on its own. The pencil turns it into a link with no
    // words yet, [](address), and puts the cursor between the square brackets for them. Left
    // without words, it goes back to the address alone (tidyUnnamedLink).
    class EditLink extends WidgetType {
        constructor(pos, end = pos) { super(); this.pos = pos; this.end = end; }
        eq(other) { return other.pos === this.pos && other.end === this.end; }
        toDOM(view) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'cm-md-edit';
            button.title = 'Edit link';
            button.setAttribute('aria-label', 'Edit link');
            button.tabIndex = -1;
            button.innerHTML = EDIT_ICON;
            button.addEventListener('mousedown', (e) => e.preventDefault());
            button.addEventListener('click', (e) => {
                e.preventDefault();
                view.focus();
                if (this.end === this.pos) {
                    view.dispatch({ selection: { anchor: this.pos }, scrollIntoView: true });
                    return;
                }
                if (view.state.readOnly) return;
                const url = view.state.sliceDoc(this.pos, this.end);
                view.dispatch({ changes: { from: this.pos, to: this.end, insert: `[](${url})` }, selection: { anchor: this.pos + 1 }, userEvent: 'input', scrollIntoView: true });
                unnamed.set(view, { at: this.pos, url });
            });
            return button;
        }
        ignoreEvent() { return true; }
    }

    class TaskBox extends WidgetType {
        constructor(checked, pos, locked) { super(); this.checked = checked; this.pos = pos; this.locked = locked; }
        eq(other) { return other.checked === this.checked && other.pos === this.pos && other.locked === this.locked; }
        toDOM(view) {
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.className = 'cm-md-task';
            box.checked = this.checked;
            box.setAttribute('aria-label', this.checked ? 'Done' : 'Not done');
            box.tabIndex = -1;
            // On a story map that can't be changed the box looks the same and takes no clicks. A
            // disabled box would go grey, which reads as a different answer.
            if (this.locked) {
                box.classList.add('cm-md-task-locked');
                box.setAttribute('aria-disabled', 'true');
            }
            box.addEventListener('mousedown', (e) => e.preventDefault());
            box.addEventListener('click', (e) => {
                e.preventDefault();
                if (this.locked) return;
                view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' }, userEvent: 'input' });
            });
            return box;
        }
        ignoreEvent() { return true; }
    }

    const hide = Decoration.replace({});
    const symbol = Decoration.mark({ class: 'cm-md-symbol' });
    const STYLE = { bold: 'cm-md-bold', italic: 'cm-md-italic', strike: 'cm-md-strike', code: 'cm-md-code', link: 'cm-md-link', url: 'cm-md-link' };

    // Gives the decorations, and "touched": whether any piece is showing its symbols
    const decorate = (view, pointerDown = false, typingSymbols = false) => {
        const { state } = view;
        const typing = view.hasFocus && !state.readOnly;
        // With a mouse, clicked or selected text keeps its formatting and hides its symbols: the
        // formatting bar shows what is on and changes it. Symbols show only while they are being
        // typed by hand. A link still shows its Markdown with the cursor inside it, which is
        // where its pencil puts it. On a touch screen the cursor or a
        // selection shows the symbols of the piece it is on.
        const cursors = !typing || (FINE_POINTER && pointerDown) ? [] : state.selection.ranges.filter(r => r.empty || !FINE_POINTER);
        const ranges = FINE_POINTER && !typingSymbols ? [] : cursors;
        let touched = false;
        const touch = (yes) => { touched ||= yes; return yes; };
        // Is the cursor, or any part of the selection, on this range?
        const on = (from, to) => touch(ranges.some(r => r.from <= to && r.to >= from));
        // The same, but a cursor resting just after the range doesn't count
        const inside = (from, to) => touch(ranges.some(r => (r.empty ? r.from >= from && r.from < to : r.from < to && r.to > from)));
        // The same, but a cursor resting just before or just after the range doesn't count. For links.
        const within = (from, to) => cursors.some(r => (r.empty ? r.from > from && r.from < to : r.from < to && r.to > from));
        const out = [];
        // Details far longer than anyone writes show as plain text, so every keystroke in it stays quick
        if (state.doc.length > MAX_FORMATTED_DOC) return { set: Decoration.none, touched: false };
        const add = (from, to, deco) => { if (to > from) out.push(deco.range(from, to)); };
        // Blocks of code, each from its opening ``` line to its closing one, or to the end. Every
        // line is checked for this, which is quick. Formatting, which is not, is only worked out for
        // the lines on screen, so a note thousands of lines long types as fast as a short one.
        const blocks = [];
        let opened = null;
        let number = 0;
        for (const text of state.doc.iterLines()) {
            number++;
            if (!isFence(text)) continue;
            if (opened === null) opened = number;
            else { blocks.push({ first: opened, last: number, closed: true }); opened = null; }
        }
        if (opened !== null) blocks.push({ first: opened, last: state.doc.lines, closed: false });
        const blockAt = (n) => {
            let low = 0, high = blocks.length - 1;
            while (low <= high) {
                const mid = (low + high) >> 1;
                if (n < blocks[mid].first) high = mid - 1;
                else if (n > blocks[mid].last) low = mid + 1;
                else return blocks[mid];
            }
            return null;
        };

        let done = 0;
        for (const range of view.visibleRanges) {
        const lastLine = state.doc.lineAt(range.to).number;
        for (let n = Math.max(done + 1, state.doc.lineAt(range.from).number); n <= lastLine; n++) {
            done = n;
            const line = state.doc.line(n);
            const at = line.from;
            const lineClass = (name) => out.push(Decoration.line({ class: name }).range(at));

            const code = blockAt(n);
            if (code) {
                const opens = n === code.first;
                const closes = code.closed && n === code.last;
                const lastCode = code.closed ? code.last - 1 : code.last;
                // The ``` lines show while the cursor is anywhere in the block, and are a thin edge
                // otherwise. A block with nothing in it keeps them, or there would be nothing to see.
                if (code.shown === undefined) code.shown = lastCode <= code.first || cursors.some(r => r.from <= state.doc.line(code.last).to && r.to >= state.doc.line(code.first).from);
                if (!opens && !closes) {
                    lineClass(`cm-md-codeblock${n === code.first + 1 ? ' cm-md-code-first' : ''}${n === lastCode ? ' cm-md-code-last' : ''}${!code.closed && n === code.last ? ' cm-md-code-end' : ''}${code.shown ? '' : ' cm-md-code-closed'}`);
                    continue;
                }
                lineClass(`cm-md-fence ${opens ? 'cm-md-fence-open' : 'cm-md-fence-close'}${code.shown ? '' : ' cm-md-fence-hidden'}`);
                if (!code.shown) add(at, line.to, hide);
                continue;
            }

            const block = lineBlock(line.text);
            let start = 0;
            if (block) {
                start = block.marker;
                if (block.type === 'heading') {
                    lineClass(`cm-md-heading cm-md-h${Math.min(block.level, 3)}`);
                    add(at, at + block.marker, on(at, line.to) ? symbol : hide);
                } else if (block.type === 'quote') {
                    lineClass('cm-md-quote');
                    add(at, at + block.marker, on(at, line.to) ? symbol : hide);
                } else if (block.type === 'number') {
                    lineClass('cm-md-item');
                    add(at + block.markerFrom, at + block.marker, Decoration.mark({ class: 'cm-md-number' }));
                } else {
                    lineClass('cm-md-item');
                    const from = at + block.markerFrom;
                    // The "- " itself, up to the space after it
                    const to = at + block.marker;
                    // A tick box being typed, "- [" or "- [ ", keeps its dash while the cursor is on the
                    // line, so the dash doesn't turn into a bullet part way. A new item with nothing
                    // in it yet shows its bullet, as a new tick box item shows its box.
                    const starting = !block.box && /^\[([ xX]\]?)?$/.test(line.text.slice(block.marker)) && on(at, line.to);
                    // A task item shows its tick box and no bullet
                    if (inside(from, to) || starting) add(from, to, symbol);
                    else if (block.box) add(from, to, hide);
                    else add(from, to - 1, Decoration.replace({ widget: new Bullet() }));
                    if (block.box) {
                        start = block.box.end;
                        const boxFrom = at + block.box.from, boxTo = at + block.box.to;
                        if (inside(boxFrom, boxTo)) add(boxFrom, boxTo, symbol);
                        else add(boxFrom, boxTo, Decoration.replace({ widget: new TaskBox(block.checked, boxFrom, state.readOnly) }));
                    }
                }
            }

            for (const mark of inlineMarks(line.text, start)) {
                const from = at + mark.from, to = at + mark.to;
                // A link shows its Markdown only with the cursor inside it, which is where the
                // pencil puts it. A cursor resting before or after it, as after a click on the
                // end of the line, leaves it as a link.
                const shown = mark.type === 'link' ? within(from, to) : on(from, to);
                const url = mark.url && isValidUrl(mark.url) ? mark.url : null;
                if (mark.open) {
                    add(at + mark.open[0], at + mark.open[1], shown ? symbol : hide);
                    add(at + mark.close[0], at + mark.close[1], shown ? symbol : hide);
                    // A link opens on a click, unless its Markdown is showing for editing
                    // The address shows on hover, as the words of a link can say anything
                    const attributes = url && !shown ? { 'data-url': url, title: url } : undefined;
                    add(at + mark.open[1], at + mark.close[0], Decoration.mark({ class: STYLE[mark.type], attributes }));
                } else {
                    // A web address on its own has no symbols to edit, so it opens on a click even
                    // with the cursor on it, such as straight after typing it
                    add(from, to, Decoration.mark({ class: STYLE[mark.type], attributes: url ? { 'data-url': url, title: url } : undefined }));
                }
                // The address of a link with no words yet, [](address), is already being edited
                const unnamedLink = !mark.open && line.text.slice(0, mark.from).endsWith('[](');
                if (url && !shown && !state.readOnly && !unnamedLink) {
                    const pencil = mark.open ? new EditLink(at + mark.open[1]) : new EditLink(from, to);
                    out.push(Decoration.widget({ widget: pencil, side: 1 }).range(to));
                }
            }
        }
        }
        return { set: Decoration.set(out, true), touched };
    };

    return ViewPlugin.fromClass(class {
        constructor(view) { this.down = false; this.decorations = decorate(view).set; }
        update(update) {
            const view = update.view;
            const down = pointerDown.has(view);
            // A symbol typed by hand shows the symbols of its piece until the cursor leaves it.
            // A click ends that, as does leaving the editor.
            let typed = false;
            for (const tr of update.transactions) {
                if (!tr.docChanged || !tr.isUserEvent('input.type')) continue;
                tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => { if (SYMBOL_TYPED.test(inserted.toString())) typed = true; });
            }
            const was = typingSymbols.has(view);
            if (typed) typingSymbols.add(view);
            else if (down || !view.hasFocus) typingSymbols.delete(view);
            if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || update.startState.readOnly !== update.state.readOnly || down !== this.down || was !== typingSymbols.has(view)) {
                this.down = down;
                let drawn = decorate(view, down, typingSymbols.has(view));
                if (!typed && typingSymbols.has(view) && !drawn.touched) {
                    typingSymbols.delete(view);
                    drawn = decorate(view, down, false);
                }
                this.decorations = drawn.set;
            }
            if (typingSymbols.has(view)) typingSymbolStates.add(update.state);
        }
    }, { decorations: plugin => plugin.decorations });
};

// Where the words of a line start, after the symbols that make it a heading, a list item or a
// quote. A style for words goes round the words, never round those symbols.
const wordsStart = (line) => {
    const block = lineBlock(line.text);
    return line.from + (block ? (block.box ? block.box.end : block.marker) : 0);
};

const STYLE_OF = { '**': 'bold', '*': 'italic', '~~': 'strike', '`': 'code' };

// Ctrl+B and friends: wrap the selection in a Markdown symbol, or take the symbol off again.
// A selection that ends part way through a link or another formatted piece grows to take in
// all of it, so the symbols never land in the middle of a link's address.
const wrapSelection = (v, sym) => {
    if (v.state.readOnly) return false;
    let { from, to } = v.state.selection.main;
    const line = v.state.doc.lineAt(from);
    if (to > line.to) return false;
    if (from === to) {
        // A cursor in a piece that has this style, or right at its edge, takes the style off the piece
        const piece = styledPieceAt(line.text, from - line.from, STYLE_OF[sym], true);
        if (!piece) {
            v.dispatch({ changes: { from, insert: sym + sym }, selection: { anchor: from + sym.length }, userEvent: 'input' });
            return true;
        }
        from = line.from + piece.open[1];
        to = line.from + piece.close[0];
    }
    if (to > wordsStart(line)) from = Math.max(from, wordsStart(line));
    for (const mark of inlineMarks(line.text)) {
        const a = line.from + mark.from, b = line.from + mark.to;
        if (a < to && b > from) { from = Math.min(from, a); to = Math.max(to, b); }
    }
    const text = v.state.sliceDoc(from, to);
    const n = sym.length;
    // Bold's ** also ends with italic's *, so a longer run of the same symbol isn't this one
    const wrapped = text.length >= n * 2 && text.startsWith(sym) && text.endsWith(sym) && (n > 1 || !text.startsWith(sym + sym));
    const insert = wrapped ? text.slice(n, -n) : sym + text + sym;
    v.dispatch({ changes: { from, to, insert }, selection: { anchor: from, head: from + insert.length }, userEvent: 'input' });
    return true;
};

// The Link button and Ctrl+K: ask for the address, in the same window a card uses for its link.
// Selected words become a link to it. With nothing selected, the link arrives with no words yet
// and the cursor where they go. On a link, the window holds its address to change, and an empty
// address takes the link off and keeps the words.
const URL_PROMPT = 'Enter URL (https:// or http://):';
const toggleLink = (v) => {
    if (v.state.readOnly) return false;
    const { from, to } = v.state.selection.main;
    const line = v.state.doc.lineAt(from);
    if (to > line.to) return false;
    const link = linkAround(line.text, from - line.from, to - line.from);
    const start = link ? line.from + link.from : (to > wordsStart(line) ? Math.max(from, wordsStart(line)) : from);
    const end = link ? line.from + link.to : to;
    const before = v.state.sliceDoc(start, end);
    const words = link ? line.text.slice(link.open[1], link.close[0]) : before;
    (async () => {
        const url = await showPrompt(URL_PROMPT, link ? link.url : '');
        v.focus();
        // Cancelled, or someone else changed these words while the window was open
        if (url === null || v.state.readOnly || v.state.sliceDoc(start, end) !== before) return;
        const address = withScheme(url);
        if (address && (!isValidUrl(address) || /[\s()]/.test(address))) {
            await showAlert('Invalid URL. Please enter a valid http:// or https:// URL.');
            v.focus();
            return;
        }
        if (!address) {
            if (link) v.dispatch({ changes: { from: start, to: end, insert: words }, selection: { anchor: start, head: start + words.length }, userEvent: 'input' });
            return;
        }
        const insert = `[${words}](${address})`;
        if (words) {
            v.dispatch({ changes: { from: start, to: end, insert }, selection: { anchor: start + insert.length }, userEvent: 'input' });
        } else {
            v.dispatch({ changes: { from: start, to: end, insert }, selection: { anchor: start + 1 }, userEvent: 'input' });
            unnamed.set(v, { at: start, url: address });
        }
    })();
    return true;
};

// Make the lines of the selection a heading, a list, tick boxes or a quote, or plain lines again
const setLineStyle = (v, kind) => {
    if (v.state.readOnly) return false;
    const { from, to } = v.state.selection.main;
    const first = v.state.doc.lineAt(from).number, last = v.state.doc.lineAt(to).number;
    const lines = [];
    for (let n = first; n <= last; n++) lines.push(v.state.doc.line(n));
    const styled = withLineStyle(lines.map(line => line.text), kind);
    const changes = lines.map((line, i) => ({ from: line.from, to: line.to, insert: styled[i] })).filter((change, i) => change.insert !== lines[i].text);
    if (!changes.length) return true;
    // A cursor stays where it was in the words, after the symbols. Left to itself, a cursor at the
    // start of a line, as on an empty one, would end up before the new symbols, and what is typed
    // next would land in front of them.
    let selection;
    if (from === to) {
        const line = lines[0];
        // The words are the same before and after, so the symbols are whatever comes before them.
        // Not read back from the new line: symbols with no words yet are not a heading or a list.
        const words = bareLine(line.text).words.length;
        const inWords = Math.max(0, from - line.from - (line.text.length - words));
        selection = { anchor: line.from + Math.min(styled[0].length - words + inWords, styled[0].length) };
    }
    v.dispatch({ changes, ...(selection && { selection }), userEvent: 'input' });
    return true;
};

const INLINE_SYMBOLS = { bold: '**', italic: '*', strike: '~~', code: '`' };
const LINK_ICON = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';
const LIST_ICON = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>';
const TICK_ICON = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></svg>';
// Cmd on a Mac, Ctrl elsewhere: the key the shortcuts use, for the hint on each button
const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Cmd' : 'Ctrl';
// The buttons of the formatting bar: what each does, its name, what it shows, and the key of its
// shortcut where it has one. null is a divider.
const BAR_BUTTONS = [
    ['bold', 'Bold', 'B', 'B'], ['italic', 'Italic', 'I', 'I'], ['strike', 'Struck out', 'S', 'Shift+X'], ['code', 'Code', '&lt;/&gt;', 'E'], ['link', 'Link', LINK_ICON, 'K'],
    null,
    ['heading', 'Heading', 'H'], ['bullet', 'Bullet list', LIST_ICON], ['number', 'Numbered list', '1.'], ['task', 'Tick box', TICK_ICON], ['quote', 'Quote', '&rdquo;'],
];

// The numbers of the lines that open or close a block of code, worked out once for each text
const fenceCache = new WeakMap();
const fenceLines = (doc) => {
    let fences = fenceCache.get(doc);
    if (!fences) {
        fences = [];
        let number = 0;
        for (const text of doc.iterLines()) { number++; if (isFence(text)) fences.push(number); }
        fenceCache.set(doc, fences);
    }
    return fences;
};
// The last line of a selection. One that ends at the very start of a line stops at the line before.
const lastLineOf = (doc, from, to) => {
    const line = doc.lineAt(to);
    return to > from && to === line.from && line.number > 1 ? doc.line(line.number - 1) : line;
};
// The block of code the whole selection is in, if it is in one
const codeBlockOf = (state, from, to) => codeBlockAt(fenceLines(state.doc), state.doc.lineAt(from).number, lastLineOf(state.doc, from, to).number);

// Code for more than one line: the selected lines become a block of code, with a ``` line above
// and below. In a block already, the two ``` lines come off and the lines stay.
const toggleCodeBlock = (v) => {
    if (v.state.readOnly) return false;
    const { doc } = v.state;
    const { from, to } = v.state.selection.main;
    const block = codeBlockOf(v.state, from, to);
    if (block) {
        const open = doc.line(block.open);
        const close = block.close ? doc.line(block.close) : null;
        // Each ``` line goes with the line break after it, or the one before it at the end of the text
        const changes = [open.to < doc.length ? { from: open.from, to: open.to + 1 } : { from: Math.max(open.from - 1, 0), to: open.to }];
        if (close) changes.push(close.to < doc.length ? { from: close.from, to: close.to + 1 } : { from: close.from - 1 > open.to ? close.from - 1 : close.from, to: close.to });
        const change = v.state.changes(changes);
        v.dispatch({ changes: change, selection: v.state.selection.map(change), userEvent: 'input' });
        return true;
    }
    const first = doc.lineAt(from);
    const last = lastLineOf(doc, from, to);
    // Lines that hold part of another block can't go inside a new one
    if (fenceLines(doc).some(number => number >= first.number && number <= last.number)) return true;
    v.dispatch({
        changes: [{ from: first.from, insert: '```\n' }, { from: last.to, insert: '\n```' }],
        selection: { anchor: first.from + 4, head: last.to + 4 },
        userEvent: 'input',
    });
    return true;
};

// The Code button and its shortcut: code inside a sentence for words on one line, and a block of
// code for a selection of several lines or for anything already in a block
const toggleCode = (v) => {
    const { from, to } = v.state.selection.main;
    const severalLines = lastLineOf(v.state.doc, from, to).number > v.state.doc.lineAt(from).number;
    return severalLines || codeBlockOf(v.state, from, to) ? toggleCodeBlock(v) : wrapSelection(v, '`');
};

export const applyFormat = (v, kind) => {
    if (kind === 'code') return toggleCode(v);
    if (INLINE_SYMBOLS[kind]) return wrapSelection(v, INLINE_SYMBOLS[kind]);
    return kind === 'link' ? toggleLink(v) : setLineStyle(v, kind);
};

// The formatting bar: a row of buttons that stays beside the text, in the element the editor is
// given for it. Each button turns a style on or off for the selection, or for the line or the
// piece the cursor is in, and shows as pressed while it is on. In text that can't be changed the
// bar is marked md-bar-locked and its buttons do nothing.
const formatBar = (cm, bar) => cm.ViewPlugin.fromClass(class {
    constructor(view) {
        this.view = view;
        bar.classList.add('md-bar');
        bar.setAttribute('role', 'toolbar');
        bar.setAttribute('aria-label', 'Formatting');
        // Two groups, styles for words then styles for lines, so a narrow bar wraps between them
        const group = (buttons) => `<span class="md-bar-group">${buttons.map(button =>
            `<button type="button" class="md-bar-button md-bar-${button[0]}" data-format="${button[0]}" title="${button[1]}${button[3] ? ` (${MOD_KEY}+${button[3]})` : ''}" aria-label="${button[1]}" aria-pressed="false" tabindex="-1">${button[2]}</button>`).join('')}</span>`;
        const split = BAR_BUTTONS.indexOf(null);
        bar.innerHTML = `${group(BAR_BUTTONS.slice(0, split))}<span class="md-bar-divider" aria-hidden="true"></span>${group(BAR_BUTTONS.slice(split + 1))}`;
        // A press on the bar must not take the cursor out of the text
        this.onDown = (e) => e.preventDefault();
        this.onClick = (e) => {
            const kind = e.target.closest('[data-format]')?.dataset.format;
            if (!kind || e.target.closest('[disabled]') || this.view.state.readOnly) return;
            // With a cursor and nothing selected, a style for words is for the piece the cursor is in
            const { main } = this.view.state.selection;
            if (main.empty && (kind in INLINE_SYMBOLS || kind === 'link') && !codeBlockOf(this.view.state, main.head, main.head)) {
                const line = this.view.state.doc.lineAt(main.head);
                const piece = styledPieceAt(line.text, main.head - line.from);
                if (piece) this.view.dispatch({ selection: { anchor: line.from + piece.open[1], head: line.from + piece.close[0] } });
            }
            applyFormat(this.view, kind);
            this.view.focus();
        };
        bar.addEventListener('mousedown', this.onDown);
        bar.addEventListener('click', this.onClick);
        this.onUp = () => {
            if (!pointerDown.delete(this.view)) return;
            // Nothing changes in the text, but the formatting and the bar are drawn again
            this.view.dispatch({});
        };
        window.addEventListener('mouseup', this.onUp);
        this.show();
    }

    update() { this.show(); }

    show() {
        const { state } = this.view;
        const { from, to } = state.selection.main;
        const first = state.doc.lineAt(from);
        const oneLine = to <= first.to;
        // Nothing is pressed while the cursor is somewhere else on the page
        const on = !this.view.hasFocus ? {} : oneLine ? formatState(first.text, from - first.from, to - first.from) : formatState(first.text, 0, 0);
        // Code is also on anywhere in a block of code
        if (this.view.hasFocus && codeBlockOf(state, from, to)) on.code = true;
        bar.classList.toggle('md-bar-locked', state.readOnly);
        bar.querySelectorAll('[data-format]').forEach(button => {
            const kind = button.dataset.format;
            const inline = kind in INLINE_SYMBOLS || kind === 'link';
            // The styles for words work within one line. Code makes a block of several lines.
            button.disabled = state.readOnly || (inline && !oneLine && kind !== 'code');
            button.setAttribute('aria-pressed', String(!!on[kind] && !button.disabled));
        });
    }

    destroy() {
        bar.removeEventListener('mousedown', this.onDown);
        bar.removeEventListener('click', this.onClick);
        window.removeEventListener('mouseup', this.onUp);
    }
}, {
    eventHandlers: {
        mousedown(e, view) {
            if (e.button === 0) pointerDown.add(view);
        },
    },
});

// A selection can take the hidden symbols at one end of a link, or of bold and the like, and miss
// those at the other end. This works out, for the lines the selection starts and ends on, what
// keeps each piece whole: ranges to take as well (also), symbols to put back (back), both as
// places in the document, and the text a copy should hold.
const wholePieces = (state, from, to) => {
    const first = state.doc.lineAt(from);
    const last = state.doc.lineAt(to);
    const also = [];
    const back = [];
    const parts = [];
    for (let n = first.number; n <= last.number; n++) {
        const line = n === first.number ? first : n === last.number ? last : state.doc.line(n);
        const a = Math.max(from, line.from) - line.from;
        const b = Math.min(to, line.to) - line.from;
        if (n !== first.number && n !== last.number) { parts.push(line.text); continue; }
        const found = balanceSelection(line.text, a, b);
        found.also.forEach(([x, y]) => also.push([line.from + x, line.from + y]));
        found.back.forEach(item => back.push({ at: line.from + item.at, text: item.text }));
        parts.push(balancedCopy(line.text, a, b));
    }
    return { also, back, copy: parts.join('\n') };
};

// Cutting, deleting or typing over such a selection takes each piece whole, or leaves it whole
// around the words that are left, so half a link is never left behind as "](address)". Only with
// a mouse, where a selection never shows the symbols; on a touch screen it does, and what is
// selected is what goes.
const keepPiecesWhole = (cm) => cm.EditorState.transactionFilter.of((tr) => {
    if (!FINE_POINTER || !tr.docChanged) return tr;
    if (!(tr.isUserEvent('delete') || tr.isUserEvent('input.type') || tr.isUserEvent('input.paste'))) return tr;
    const selected = tr.startState.selection.ranges.filter(r => !r.empty);
    if (!selected.length) return tr;
    const changes = [];
    tr.changes.iterChanges((fromA, toA) => {
        if (!selected.some(r => r.from === fromA && r.to === toA)) return;
        const { also, back } = wholePieces(tr.startState, fromA, toA);
        // Places are in the document as it was; what was typed or pasted sits between the two ends
        for (const [a, b] of also) {
            const side = a >= toA ? 1 : -1;
            changes.push({ from: tr.changes.mapPos(a, side), to: tr.changes.mapPos(b, side) });
        }
        for (const item of back) changes.push({ from: tr.changes.mapPos(item.at, item.at >= toA ? 1 : -1), insert: item.text });
    });
    return changes.length ? [tr, { changes, sequential: true }] : tr;
});

// Dragging such a selection to move it takes the whole piece along: the selection grows to the
// hidden symbols it missed, or lets go of the ones it took without their words
const wholeSelectionForDrag = (v) => {
    const { main } = v.state.selection;
    if (!FINE_POINTER || main.empty || v.state.readOnly) return false;
    let { from, to } = main;
    const first = v.state.doc.lineAt(from);
    const last = v.state.doc.lineAt(to);
    for (const line of first.number === last.number ? [first] : [first, last]) {
        const a = Math.max(main.from, line.from) - line.from;
        const b = Math.min(main.to, line.to) - line.from;
        const found = balanceSelection(line.text, a, b);
        for (const [x, y] of found.also) { from = Math.min(from, line.from + x); to = Math.max(to, line.from + y); }
        for (const item of found.back) {
            if (!item.skip) continue;
            if (line.from + item.skip[1] === main.to) to = Math.min(to, line.from + item.skip[0]);
            if (line.from + item.skip[0] === main.from) from = Math.max(from, line.from + item.skip[1]);
        }
    }
    if (from !== main.from || to !== main.to) v.dispatch({ selection: { anchor: from, head: to } });
    return false;
};

// Copy puts the text on the clipboard twice: as Markdown, for a plain text box or another card,
// and formatted, for an email, a chat or a document
const copySelection = (e, v, cut) => {
    const ranges = v.state.selection.ranges.filter(r => !r.empty);
    if (!ranges.length || !e.clipboardData) return false;
    // With a mouse the symbols are hidden, so a selection that takes one end of a link and misses
    // the other is copied with the link whole
    const text = ranges.map(r => (FINE_POINTER ? wholePieces(v.state, r.from, r.to).copy : v.state.sliceDoc(r.from, r.to))).join('\n');
    e.clipboardData.setData('text/plain', text);
    e.clipboardData.setData('text/html', markdownToHtml(text));
    e.preventDefault();
    if (cut && !v.state.readOnly) v.dispatch({ changes: ranges.map(r => ({ from: r.from, to: r.to })), userEvent: 'delete.cut', scrollIntoView: true });
    return true;
};

// Is this position in ordinary text: not in a block of code, in code in a sentence, or in the
// address of a link that is being typed?
const plainTextAt = (state, pos) => {
    const line = state.doc.lineAt(pos);
    let inCode = false;
    for (let n = 1; n < line.number; n++) if (isFence(state.doc.line(n).text)) inCode = !inCode;
    if (inCode || isFence(line.text)) return false;
    const before = line.text.slice(0, pos - line.from);
    if (before.endsWith('](') || before.endsWith('<')) return false;
    return !inlineMarks(line.text).some(mark => line.from + mark.from < pos && pos < line.from + mark.to && (mark.type === 'code' || mark.type === 'link' || mark.type === 'url'));
};

// A link pasted with no words yet, per editor: where it is and its address. If the cursor leaves
// it still unnamed, it becomes the bare address, which shows as a link by itself. Only the editor
// that pasted it tidies it, so someone else's notepad never changes a link as it is being named.
const unnamed = new WeakMap();
const tidyUnnamedLink = (cm) => cm.EditorView.updateListener.of((update) => {
    const view = update.view;
    const link = unnamed.get(view);
    if (!link) return;
    if (update.docChanged) link.at = update.changes.mapPos(link.at, 1);
    const empty = `[](${link.url})`;
    const stillEmpty = update.state.sliceDoc(link.at, link.at + empty.length) === empty;
    const { head } = update.state.selection.main;
    const inside = head >= link.at && head <= link.at + empty.length;
    if (stillEmpty && inside && view.hasFocus) return;
    unnamed.delete(view);
    if (!stillEmpty || update.state.readOnly) return;
    // Not during this update: an editor can't be changed while it is being redrawn
    queueMicrotask(() => {
        if (view.state.sliceDoc(link.at, link.at + empty.length) !== empty) return;
        view.dispatch({ changes: { from: link.at, to: link.at + empty.length, insert: link.url }, userEvent: 'input' });
    });
});

// With the cursor resting against a link, move it one place into the link. direction: -1 for a
// link that ends at the cursor, 1 for one that starts there.
const stepIntoLink = (view, direction) => {
    const { main } = view.state.selection;
    if (view.state.readOnly || !main.empty || view.state.selection.ranges.length > 1) return false;
    const line = view.state.doc.lineAt(main.head);
    const at = main.head - line.from;
    if (!inlineMarks(line.text).some(mark => mark.type === 'link' && (direction < 0 ? mark.to : mark.from) === at)) return false;
    view.dispatch({ selection: { anchor: main.head + direction }, scrollIntoView: true });
    return true;
};

// A click on the end of a line, or the End key, can leave the cursor just inside the last link,
// between its words and the hidden address, which looks the same as just after the link. That
// would show its Markdown. The cursor goes outside the link instead. A step of one place with
// the arrow keys is left alone, as that is how to walk into a link.
const keepOutOfLinks = (cm) => cm.EditorState.transactionFilter.of((tr) => {
    if (tr.docChanged || !tr.selection || !tr.isUserEvent('select')) return tr;
    const { main } = tr.newSelection;
    if (!main.empty || tr.newSelection.ranges.length > 1) return tr;
    const was = tr.startState.selection.main.head;
    if (Math.abs(main.head - was) === 1) return tr;
    const line = tr.newDoc.lineAt(main.head);
    const at = main.head - line.from;
    for (const mark of inlineMarks(line.text)) {
        if (mark.type !== 'link' || !mark.open) continue;
        // Already in this link, with its Markdown showing
        if (was > line.from + mark.from && was < line.from + mark.to) continue;
        const to = at === mark.close[0] ? mark.to : at === mark.open[1] ? mark.from : null;
        if (to !== null) return [tr, { selection: { anchor: line.from + to }, sequential: true }];
    }
    return tr;
});

// With a mouse the symbols of bold, italic, struck out text and code stay hidden, so the cursor
// never rests among them: it steps over them with the letter beside them, and a click lands just
// outside the piece. Text typed at either edge of a piece is plain.
const keepOutOfSymbols = (cm) => cm.EditorState.transactionFilter.of((tr) => {
    if (!FINE_POINTER || tr.docChanged || !tr.selection || !tr.isUserEvent('select') || typingSymbolStates.has(tr.startState)) return tr;
    const { main } = tr.newSelection;
    if (!main.empty || tr.newSelection.ranges.length > 1) return tr;
    const line = tr.newDoc.lineAt(main.head);
    const step = main.head - tr.startState.selection.main.head;
    const at = stepPastSymbols(line.text, main.head - line.from, Math.abs(step) === 1 ? step : 0);
    return at === main.head - line.from ? tr : [tr, { selection: { anchor: line.from + at }, sequential: true }];
});

// Backspace and Delete beside hidden symbols take the letter on the far side of them, never a
// symbol. The last letter of a piece takes its symbols with it.
const deleteBesideSymbols = (view, direction) => {
    const { main } = view.state.selection;
    if (!FINE_POINTER || view.state.readOnly || !main.empty || view.state.selection.ranges.length > 1 || typingSymbols.has(view)) return false;
    const line = view.state.doc.lineAt(main.head);
    const target = deleteTarget(line.text, main.head - line.from, direction);
    if (!target) return false;
    view.dispatch({ changes: { from: line.from + target.from, to: line.from + target.to }, userEvent: direction < 0 ? 'delete.backward' : 'delete.forward', scrollIntoView: true });
    return true;
};

// cm: the CodeMirror bundle. enterAction(text, from, to): what Enter does at the cursor, such as
// starting the next item of a list, or null for a plain new line. bar: the element that holds
// the formatting bar.
export const markdownExtensions = (cm, { enterAction, bar } = {}) => [
    cm.Prec.highest(cm.keymap.of([{
        key: 'Enter',
        run: (v) => {
            if (v.state.readOnly || !enterAction) return false;
            const { from, to } = v.state.selection.main;
            const action = enterAction(v.state.doc.toString(), from, to);
            if (!action) return false;
            if (action.insert === undefined) v.dispatch({ selection: { anchor: action.caret }, scrollIntoView: true });
            else v.dispatch({ changes: { from: action.from, to: action.to, insert: action.insert || '' }, selection: { anchor: action.caret }, userEvent: 'input', scrollIntoView: true });
            return true;
        }
    }])),
    cm.keymap.of([
        // Backspace just after a link, or Delete just before it, would take a symbol that isn't
        // showing and break the link. The first press shows its Markdown, with the cursor inside.
        { key: 'Backspace', run: (v) => deleteBesideSymbols(v, -1) || stepIntoLink(v, -1) },
        { key: 'Delete', run: (v) => deleteBesideSymbols(v, 1) || stepIntoLink(v, 1) },
        { key: 'Mod-b', run: (v) => wrapSelection(v, '**') },
        { key: 'Mod-i', run: (v) => wrapSelection(v, '*') },
        { key: 'Mod-Shift-x', run: (v) => wrapSelection(v, '~~') },
        { key: 'Mod-e', run: toggleCode },
        { key: 'Mod-k', run: (v) => toggleLink(v) },
    ]),
    buildPreview(cm),
    ...(bar ? [formatBar(cm, bar)] : []),
    keepOutOfLinks(cm),
    keepOutOfSymbols(cm),
    keepPiecesWhole(cm),
    tidyUnnamedLink(cm),
    // A symbol typed between a link's text and its address, as in [text]~~(address), would
    // break the link in two. Someone putting ~~ or ** round the words means the whole link,
    // so the symbol goes after the address.
    cm.EditorView.inputHandler.of((v, from, to, text) => {
        if (v.state.readOnly || from !== to || !/^[*~_`]+$/.test(text) || v.state.sliceDoc(from - 1, from) !== ']') return false;
        const line = v.state.doc.lineAt(from);
        const address = /^\((?:https?:|mailto:)[^)\s]+\)/.exec(line.text.slice(from - line.from));
        if (!address || !line.text.slice(0, from - line.from).includes('[')) return false;
        const at = from + address[0].length;
        v.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
        return true;
    }),
    cm.EditorView.domEventHandlers({
        copy: (e, v) => copySelection(e, v, false),
        cut: (e, v) => copySelection(e, v, true),
        dragstart: (e, v) => wholeSelectionForDrag(v),
        // A web address pasted over selected words makes them a link to it. Pasted on its own it
        // arrives as an empty link, [](address), with the cursor between the square brackets,
        // ready for the words to show. Typed over a link, into code or after "](", it pastes as it is.
        paste: (e, v) => {
            const pasted = e.clipboardData?.getData('text/plain').trim();
            const { from, to, empty } = v.state.selection.main;
            if (v.state.readOnly || !isValidUrl(pasted) || /\s/.test(pasted)) return false;
            const words = v.state.sliceDoc(from, to);
            if (!empty) {
                if (words.includes('\n') || isValidUrl(words)) return false;
                e.preventDefault();
                const insert = `[${words}](${pasted})`;
                v.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.paste' });
                return true;
            }
            if (!plainTextAt(v.state, from)) return false;
            e.preventDefault();
            v.dispatch({ changes: { from, insert: `[](${pasted})` }, selection: { anchor: from + 1 }, userEvent: 'input.paste' });
            unnamed.set(v, { at: from, url: pasted });
            return true;
        },
        // A click on a link opens it and leaves the cursor where it was. The pencil beside
        // the link, or the arrow keys, put the cursor in it to edit its Markdown.
        mousedown: (e) => {
            if (e.button !== 0 || e.shiftKey || !e.target.closest?.('[data-url]')) return false;
            e.preventDefault();
            return true;
        },
        click: (e) => {
            const url = e.target.closest?.('[data-url]')?.dataset.url;
            if (e.button !== 0 || e.shiftKey || !url) return false;
            window.open(url, '_blank', 'noopener');
            return true;
        }
    })
];
