// Storymaps.io — AGPL-3.0 — see LICENCE for details
// What Enter does in a list, in the details of a card and in the notepad

const lineBounds = (text, at) => {
    const start = text.lastIndexOf('\n', at - 1) + 1;
    const end = text.indexOf('\n', at);
    return { start, end: end === -1 ? text.length : end };
};

// What Enter does at the cursor, or null to let it add a new line as usual. At the end of a line
// in a list ("- ", "* ", "+ ", "1. " or a "- [ ] " task list) it starts the next item, and on an
// empty item it ends the list.
export const enterAction = (text, start, end) => {
    if (start !== end) return null;
    const line = lineBounds(text, start);
    if (start !== line.end) return null;
    const current = text.slice(line.start, line.end);
    const bullet = /^([ \t]*)([-*+])[ \t]+(\[[ xX]\][ \t]+)?/.exec(current);
    const number = !bullet && /^([ \t]*)(\d{1,3})([.)])[ \t]+/.exec(current);
    const item = bullet || number;
    if (!item) {
        // A marker with nothing typed after it has no space to match on
        if (/^[ \t]*([-*+]|\d{1,3}[.)])[ \t]*(\[[ xX]\])?[ \t]*$/.test(current) && current.trim()) {
            return { from: line.start, to: line.end, insert: '', caret: line.start };
        }
        return null;
    }
    if (item[0].length === current.length) return { from: line.start, to: line.end, insert: '', caret: line.start };
    const next = bullet
        ? `${bullet[1]}${bullet[2]} ${bullet[3] ? '[ ] ' : ''}`
        : `${number[1]}${Number(number[2]) + 1}${number[3]} `;
    return { from: start, to: start, insert: `\n${next}`, caret: start + 1 + next.length };
};
