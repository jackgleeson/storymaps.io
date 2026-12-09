// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Finds the Markdown in one line of a card description: what kind of line it is, and the bold,
// italic, code and links inside it. The details editor uses the positions to show each piece
// formatted and hide its symbols. Positions are offsets into the line.

// What kind of line this is, or null for a plain one. "marker" is where the symbols that make it
// that kind of line end, and for a list "markerFrom" is where they start, after any indent. A task
// item also has "box": the range of its [ ] or [x], and "checked".
export const lineBlock = (line) => {
    let m;
    if ((m = /^(#{1,6})[ \t]+(?=\S)/.exec(line))) return { type: 'heading', level: m[1].length, marker: m[0].length };
    if ((m = /^([ \t]*)[-*+][ \t]+/.exec(line))) {
        const block = { type: 'bullet', markerFrom: m[1].length, marker: m[0].length };
        const task = /^\[([ xX])\][ \t]+/.exec(line.slice(block.marker));
        if (task) {
            block.box = { from: block.marker, to: block.marker + 3, end: block.marker + task[0].length };
            block.checked = task[1] !== ' ';
        }
        return block;
    }
    if ((m = /^([ \t]*)\d{1,3}[.)][ \t]+/.exec(line))) return { type: 'number', markerFrom: m[1].length, marker: m[0].length };
    if ((m = /^>[ \t]?/.exec(line))) return { type: 'quote', marker: m[0].length };
    return null;
};

// A line that opens or closes a block of code
// Backticks later on the line mean code inside a sentence that happens to start the line
// Four tildes and nothing else is what the Struck out button leaves on an empty line, with the
// cursor between the pairs for the words to come, so that is not a block of code
export const isFence = (line) => /^[ \t]*(```+[^`]*|~~~+.*)$/.test(line) && !/^[ \t]*~~~~[ \t]*$/.test(line);

// The block of code that holds lines "first" to "last", counted from 1. "fences" are the numbers
// of the lines that open or close a block, in order: the first opens one, the next closes it, and
// so on. Gives the lines that open and close the block, with close null for one that runs to the
// end of the text. null when the lines aren't all in one block.
export const codeBlockAt = (fences, first, last) => {
    for (let i = 0; i < fences.length; i += 2) {
        const open = fences[i], close = fences[i + 1] ?? null;
        if (open <= first && (close === null || last <= close)) return { open, close };
    }
    return null;
};

// The formatted pieces of a line, from the offset "start" on (past a list or heading marker).
// Each has its whole range (from, to), the symbols at each end (open, close) where it has any, a
// type, and for a link its url.
// A line is only searched for formatting while it's a size that real writing reaches. A line built
// to be slow to search, tens of thousands of symbols long, is shown as plain text instead, so
// nobody can freeze a browser or tie up the server with a card description.
export const MAX_FORMATTED_LINE = 5000;
const MAX_SYMBOLS = 300;
export const searchable = (line) => {
    if (line.length > MAX_FORMATTED_LINE) return false;
    let symbols = 0;
    for (let i = 0; i < line.length; i++) {
        const c = line.charCodeAt(i);
        // * _ ~ ` [ { / # ! -
        if ((c === 42 || c === 95 || c === 126 || c === 96 || c === 91 || c === 123 || c === 47 || c === 35 || c === 33 || c === 45) && ++symbols > MAX_SYMBOLS) return false;
    }
    return true;
};

export const inlineMarks = (line, start = 0) => {
    const marks = [];
    if (!searchable(line)) return marks;
    // Characters already inside code or a link address, which bold and italic leave alone
    const chars = [...line].map((c, i) => (i < start ? '\u0000' : c));
    const take = (from, to) => { for (let i = from; i < to; i++) chars[i] = '\u0000'; };
    const scan = (re, each) => { for (const m of chars.join('').matchAll(re)) each(m, m.index, m.index + m[0].length); };

    // Code in a sentence: one backtick each side, or more, as long as both sides have the same number
    scan(/(?<!`)(`+)(?!`)([^\u0000]*?[^`\u0000])\1(?!`)/g, (m, from, to) => {
        const n = m[1].length;
        marks.push({ type: 'code', from, to, open: [from, from + n], close: [to - n, to] });
        take(from, to);
    });
    scan(/\[([^\]\u0000]+)\]\(([^)\s\u0000]+)\)/g, (m, from, to) => {
        if (line[from - 1] === '!') return;
        const textEnd = from + 1 + m[1].length;
        marks.push({ type: 'link', from, to, open: [from, from + 1], close: [textEnd, to], url: m[2] });
        take(textEnd, to);
        take(from, from + 1);
    });
    // A web address stops before the punctuation and the Markdown symbols that end a sentence or a piece
    scan(/https?:\/\/[^\s<>\u0000]*[^\s<>\u0000.,;:!?)\]'"~*_]/g, (m, from, to) => {
        marks.push({ type: 'url', from, to, url: m[0] });
        take(from, to);
    });
    const pair = (type, re, width) => scan(re, (m, from, to) => {
        marks.push({ type, from, to, open: [from, from + width], close: [to - width, to] });
    });
    pair('bold', /\*\*(?=\S)(?:.+?)(?<=\S)\*\*/g, 2);
    pair('bold', /(?<![\w_])__(?=\S)(?:.+?)(?<=\S)__(?![\w_])/g, 2);
    pair('strike', /~~(?=\S)(?:.+?)(?<=\S)~~/g, 2);
    pair('italic', /(?<![*\\])\*(?=[^\s*])(?:[^*]+?)(?<=\S)\*(?!\*)/g, 1);
    pair('italic', /(?<![\w_\\])_(?=[^\s_])(?:[^_]+?)(?<=\S)_(?![\w_])/g, 1);
    return marks.sort((a, b) => a.from - b.from || b.to - a.to);
};

// A selection from offset "from" to "to" in one line can take the symbols at one end of a link
// or another formatted piece and miss the hidden ones at the other end. Cutting, deleting or
// copying that would leave half a piece behind, such as "](address)". Gives what to do so each
// piece stays whole or goes whole:
//   also: ranges to take as well, when no words of the piece are left
//   back: symbols to put back at offset "at", when words of the piece are left. Each has "skip",
//         the range to leave out of a copy, or "add", the symbols a copy needs to be whole, and
//         "addAt", where in the copy they go
// A selection that starts and ends inside a piece is left alone: that is how its words are edited.
export const balanceSelection = (line, from, to) => {
    const also = [];
    const back = [];
    if (from >= to) return { also, back };
    const gone = [[from, to]];
    const wordsLeft = (a, b) => {
        for (let i = a; i < b; i++) if (!gone.some(([x, y]) => i >= x && i < y)) return true;
        return false;
    };
    const take = (a, b) => { if (a < b) { also.push([a, b]); gone.push([a, b]); } };
    // Bold and the like only show when their symbols sit against a letter, so symbols that are put
    // back go past any spaces to the nearest word: forwards (1) up to "limit", or backwards (-1)
    const pastSpaces = (at, limit, direction) => {
        let i = at;
        if (direction > 0) while (i < limit - 1 && line[i] === ' ') i++;
        else while (i > limit + 1 && line[i - 1] === ' ') i--;
        return i;
    };
    // The pieces inside others first, so an outer piece knows which of its words are left
    const pieces = inlineMarks(line).filter(mark => mark.open).sort((a, b) => (a.to - a.from) - (b.to - b.from));
    for (const mark of pieces) {
        const [mf, o1] = mark.open;
        const [c0, mt] = mark.close;
        if (from <= mf && to > mf && to < mt) {
            // In from the left: the opening symbols went, the closing ones did not
            if (to <= o1) back.push({ at: to, text: line.slice(mf, to), skip: [mf, to] });
            else if (to < c0 && wordsLeft(to, c0)) back.push({ at: pastSpaces(to, c0, 1), text: line.slice(mf, o1), add: line.slice(c0, mt), addAt: pastSpaces(to, o1, -1) });
            else take(to, mt);
        } else if (to >= mt && from < mt && from > mf) {
            // Out to the right: the closing symbols went, the opening ones did not
            if (from >= c0) back.push({ at: from, text: line.slice(from, mt), skip: [from, mt] });
            else if (from > o1 && wordsLeft(o1, from)) back.push({ at: pastSpaces(from, o1, -1), text: line.slice(c0, mt), add: line.slice(mf, o1), addAt: pastSpaces(from, c0, 1) });
            else take(mf, from);
        }
    }
    return { also, back };
};

// What a copy of a selection in one line holds, with each piece whole
export const balancedCopy = (line, from, to) => {
    const { also, back } = balanceSelection(line, from, to);
    const start = Math.min(from, ...also.map(([a]) => a));
    const end = Math.max(to, ...also.map(([, b]) => b));
    let text = '';
    for (let i = start; i <= end; i++) {
        for (const item of back) if (item.add && (item.addAt ?? item.at) === i) text += item.add;
        if (i < end && !back.some(item => item.skip && i >= item.skip[0] && i < item.skip[1])) text += line[i];
    }
    return text;
};

// Which formatting is on for a selection in one line, from offset "from" to "to": what the
// formatting bar shows as pressed. An inline style is on when one piece of it holds the whole
// selection. The line styles describe the line itself.
export const formatState = (line, from, to) => {
    const marks = inlineMarks(line);
    const within = (type) => marks.some(mark => mark.type === type && mark.from <= from && to <= mark.to);
    const block = lineBlock(line);
    return {
        bold: within('bold'), italic: within('italic'), strike: within('strike'), code: within('code'), link: within('link'),
        heading: block?.type === 'heading', bullet: block?.type === 'bullet' && !block.box, task: !!block?.box,
        number: block?.type === 'number', quote: block?.type === 'quote',
    };
};

// The link that holds a selection in one line, if there is one
export const linkAround = (line, from, to) => inlineMarks(line).find(mark => mark.type === 'link' && mark.from <= from && to <= mark.to) || null;

// A line with its heading, list or quote symbols taken off: the indent, and the words after it
export const bareLine = (line) => {
    const block = lineBlock(line);
    if (!block) return { indent: /^[ \t]*/.exec(line)[0], words: line.replace(/^[ \t]+/, '') };
    return { indent: line.slice(0, block.markerFrom || 0), words: line.slice(block.box ? block.box.end : block.marker) };
};

// Lines given a line style, or with it taken off when every one of them already has it.
// "kind" is heading, bullet, number, task or quote. Empty lines among others are left alone.
export const withLineStyle = (lines, kind) => {
    const styled = lines.map(line => (line.trim() || lines.length === 1 ? line : null));
    const allOn = styled.every(line => line === null || formatState(line, 0, 0)[kind]);
    let n = 0;
    return lines.map((line, i) => {
        if (styled[i] === null) return line;
        const { indent, words } = bareLine(line);
        if (allOn) return indent + words;
        const symbols = { heading: '## ', bullet: '- ', number: `${++n}. `, task: '- [ ] ', quote: '> ' }[kind];
        return (kind === 'heading' || kind === 'quote' ? '' : indent) + symbols + words;
    });
};

// The styles whose symbols sit either side of words: the pieces a cursor can be inside
const WORD_STYLES = new Set(['bold', 'italic', 'strike', 'code']);
const styledPieces = (line) => inlineMarks(line).filter(mark => WORD_STYLES.has(mark.type) && mark.open);

// The bold, italic, struck out or code piece with offset "at" among its words, not at their edge.
// The innermost one, or the one of the given type. With "edges", a cursor right at either end of
// the piece counts too, inside or outside its symbols: the formatting bar shows the style as on
// there, so turning it off there has to find the piece.
export const styledPieceAt = (line, at, type, edges = false) => styledPieces(line)
    .filter(mark => (!type || mark.type === type) && (edges ? at >= mark.from && at <= mark.to : at > mark.open[1] && at < mark.close[0]))
    .sort((a, b) => (a.to - a.from) - (b.to - b.from))[0] || null;

// Where a cursor at offset "at" goes so that it isn't among hidden symbols or just inside them,
// where it would look the same as just outside. "step" is 1 or -1 when it got there by one press of
// an arrow key: it carries on that way, past the symbols and the letter beside them. Otherwise it
// goes to the outside of the piece.
export const stepPastSymbols = (line, at, step = 0) => {
    const pieces = styledPieces(line);
    for (let i = 0; i < 8; i++) {
        const opening = pieces.find(mark => at > mark.open[0] && at <= mark.open[1]);
        const closing = !opening && pieces.find(mark => at >= mark.close[0] && at < mark.close[1]);
        if (opening) at = step > 0 ? Math.min(opening.open[1] + 1, opening.close[0]) : opening.open[0];
        else if (closing) at = step < 0 ? Math.max(closing.close[0] - 1, closing.open[1]) : closing.close[1];
        else break;
    }
    return at;
};

// What Backspace (direction -1) or Delete (1) removes at offset "at" when hidden symbols are in the
// way: the range of the letter on the far side of them, or of the whole piece when that is its
// last letter. null when no symbols are in the way, for the usual delete.
export const deleteTarget = (line, at, direction) => {
    const pieces = styledPieces(line);
    let t = direction < 0 ? at - 1 : at;
    const first = t;
    for (let i = 0; i < 8; i++) {
        const symbols = pieces.map(mark => [mark.open, mark.close]).flat().find(([from, to]) => t >= from && t < to);
        if (!symbols) break;
        t = direction < 0 ? symbols[0] - 1 : symbols[1];
    }
    const only = pieces.find(mark => mark.open[1] === t && mark.close[0] === t + 1);
    if (only) return { from: only.from, to: only.to };
    if (t === first || t < 0 || t >= line.length) return null;
    return { from: t, to: t + 1 };
};

const escapeHtml = (text) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TAGS = { bold: 'strong', italic: 'em', strike: 's', code: 'code' };

// One line of Markdown as HTML, from the offset "start" on
const inlineHtml = (line, start = 0) => {
    // Each symbol becomes a tag; the text between them is kept
    const swaps = [];
    for (const mark of inlineMarks(line, start)) {
        const href = /^https?:\/\//i.test(mark.url || '') ? ` href="${escapeHtml(mark.url)}"` : '';
        if (mark.type === 'url') {
            swaps.push({ from: mark.from, to: mark.from, html: `<a${href}>` }, { from: mark.to, to: mark.to, html: '</a>', closes: true });
            continue;
        }
        const tag = mark.type === 'link' ? 'a' : TAGS[mark.type];
        swaps.push({ from: mark.open[0], to: mark.open[1], html: mark.type === 'link' ? `<a${href}>` : `<${tag}>` });
        swaps.push({ from: mark.close[0], to: mark.close[1], html: `</${tag}>`, closes: true });
    }
    swaps.sort((a, b) => a.from - b.from || (b.closes ? 1 : 0) - (a.closes ? 1 : 0));
    let html = '';
    let at = start;
    for (const swap of swaps) {
        if (swap.from < at) continue;
        html += escapeHtml(line.slice(at, swap.from)) + swap.html;
        at = swap.to;
    }
    return html + escapeHtml(line.slice(at));
};

// The details of a card, or part of them, as HTML: what goes on the clipboard beside the Markdown, so that
// an email or a document pasted into gets real headings, bold and links
export const markdownToHtml = (text) => {
    const out = [];
    let list = null;
    let para = [];
    let code = null;
    const endPara = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
    const endList = () => { if (list) out.push(`</${list}>`); list = null; };
    for (const line of String(text || '').slice(0, 500_000).split('\n')) {
        if (isFence(line)) {
            endPara(); endList();
            if (code) { out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`); code = null; }
            else code = [];
            continue;
        }
        if (code) { code.push(line); continue; }
        const block = lineBlock(line);
        if (block?.type === 'bullet' || block?.type === 'number') {
            endPara();
            const kind = block.type === 'bullet' ? 'ul' : 'ol';
            if (list !== kind) { endList(); out.push(`<${kind}>`); list = kind; }
            const box = block.box ? (block.checked ? '☑ ' : '☐ ') : '';
            out.push(`<li>${box}${inlineHtml(line, block.box ? block.box.end : block.marker)}</li>`);
            continue;
        }
        endList();
        if (!line.trim()) { endPara(); continue; }
        if (block?.type === 'heading') { endPara(); out.push(`<h${block.level}>${inlineHtml(line, block.marker)}</h${block.level}>`); continue; }
        if (block?.type === 'quote') { endPara(); out.push(`<blockquote>${inlineHtml(line, block.marker)}</blockquote>`); continue; }
        para.push(inlineHtml(line));
    }
    if (code) out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    endPara(); endList();
    return out.join('');
};
