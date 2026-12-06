// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Constants and pure utility functions

// Generate cryptographically secure 8-char ID
// 6 random bytes → BigInt → base36 string (0-9, a-z) → last 8 chars
const _crypto = globalThis.crypto ?? (await import('node:crypto')).webcrypto;
export const generateId = () => {
    const bytes = new Uint8Array(6);
    _crypto.getRandomValues(bytes);
    const num = Array.from(bytes).reduce((acc, b) => acc * 256n + BigInt(b), 0n);
    return num.toString(36).slice(-8).padStart(8, '0');
};

// Every map ID is 8 lowercase letters and digits, and the server takes no other shape. A link
// with anything else after the slash, such as /abc12345link, can't be a map.
export const isMapId = (id) => typeof id === 'string' && /^[a-z0-9]{8}$/.test(id);

// An address as typed into the URL window, with https:// put in front when it has no scheme:
// example.com/page becomes https://example.com/page. Anything that already says how to reach it
// (http://, https://, mailto: and the like) is left as it is.
export const withScheme = (url) => {
    const typed = String(url || '').trim();
    // A colon followed by a number is a port, as in localhost:3000, not a scheme
    return typed && !/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(typed) ? `https://${typed}` : typed;
};

export const isValidUrl = (url) => {
    if (!url) return false;
    try {
        const parsed = new URL(url);
        return ['http:', 'https:'].includes(parsed.protocol);
    } catch {
        return false;
    }
};

// Slice goal and target date are optional. The date is stored as YYYY-MM-DD; YAML can parse an
// unquoted date as a Date, so accept that too. Anything else is dropped.
export const SLICE_GOAL_MAX_LENGTH = 200;

export const normalizeSliceGoal = (value) =>
    typeof value === 'string' ? value.trim().slice(0, SLICE_GOAL_MAX_LENGTH) : '';

export const normalizeSliceDate = (value) => {
    if (value instanceof Date && !isNaN(value)) return value.toISOString().slice(0, 10);
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
    return isNaN(new Date(`${value}T00:00:00Z`)) ? '' : value;
};

// Story points are a number or nothing. Numeric text ("5") becomes a number; anything else is dropped.
export const normalizePoints = (value) => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

// Copies a slice's goal and target date from one object to another, leaving out empty values
export const copySliceDetails = (from, to) => {
    const goal = normalizeSliceGoal(from.goal);
    const targetDate = normalizeSliceDate(from.targetDate);
    if (goal) to.goal = goal;
    if (targetDate) to.targetDate = targetDate;
    return to;
};

// Move a map's slice target dates so the earliest falls on startDate (YYYY-MM-DD), keeping the
// gaps between them. Sample maps use this so their dates always read as upcoming.
const DAY_MS = 86_400_000;
const toDayNumber = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS;
export const shiftSliceDates = (data, startDate) => {
    const dates = (data.slices || []).map(s => normalizeSliceDate(s.targetDate)).filter(Boolean);
    if (dates.length === 0) return data;
    const offset = toDayNumber(startDate) - Math.min(...dates.map(toDayNumber));
    for (const slice of data.slices) {
        const date = normalizeSliceDate(slice.targetDate);
        if (date) slice.targetDate = new Date((toDayNumber(date) + offset) * DAY_MS).toISOString().slice(0, 10);
    }
    return data;
};

export const CARD_COLORS = {
    red: '#fca5a5',
    rose: '#fecdd3',
    orange: '#fdba74',
    amber: '#fcd34d',
    yellow: '#fef08a',
    lime: '#bef264',
    green: '#86efac',
    teal: '#5eead4',
    cyan: '#a5f3fc',
    blue: '#93c5fd',
    indigo: '#a5b4fc',
    purple: '#d8b4fe',
    fuchsia: '#f0abfc',
    pink: '#f9a8d4'
};

// Default colors for card types (references CARD_COLORS values)
// The legend a new story map starts with
export const DEFAULT_LEGEND = [
    { color: CARD_COLORS.yellow, label: 'Tasks' },
    { color: CARD_COLORS.cyan, label: 'Notes' },
    { color: CARD_COLORS.lime, label: 'Questions' },
    { color: CARD_COLORS.rose, label: 'Edge cases' },
];

export const DEFAULT_CARD_COLORS = {
    Users: '#fca5a5',       // red
    Activities: '#93c5fd',  // blue
    Steps: '#86efac',       // green
    story: '#fef08a'        // yellow
};

// Users, activities and steps take the colour of their row. A card in one of those rows holds a
// colour of its own only when it was given a different one, so nothing stores the row colour:
// not the map as the app holds it, the saved map, or any export.
export const ROW_COLORS = { users: DEFAULT_CARD_COLORS.Users, activities: DEFAULT_CARD_COLORS.Activities, step: DEFAULT_CARD_COLORS.Steps };

// The colour a card in this row ('users', 'activities', 'step', anything else is a task) is drawn in
export const rowColor = (row) => ROW_COLORS[row] || DEFAULT_CARD_COLORS.story;
export const shownColor = (card, row) => card?.color || rowColor(row);

// The colour to store for a card in this row: nothing when it is the row colour
export const ownColor = (color, row) => {
    if (!color) return null;
    return ROW_COLORS[row] && String(color).toLowerCase() === ROW_COLORS[row] ? null : color;
};

export const STATUS_OPTIONS = {
    done: { label: 'Done', color: '#22c55e' },
    'in-progress': { label: 'In Progress', color: '#eab308' },
    planned: { label: 'Planned', color: '#3b82f6' },
    blocked: { label: 'Blocked', color: '#ef4444' }
};

export const TITLE_MAX_LENGTH = 38;

export const ZOOM_LEVELS = [1, 0.75, 0.5, 0.25, 0.1];

export const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const el = (tag, className, attrs = {}) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    Object.entries(attrs).forEach(([key, value]) => {
        if (value == null) return; // Skip null/undefined for all attributes
        if (key === 'text') element.textContent = value;
        else if (key === 'html') element.innerHTML = value;
        else if (key.startsWith('data-')) {
            // kebab-case: data-column-id -> columnId
            const dataKey = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            element.dataset[dataKey] = value;
        }
        else if (key.startsWith('data') && key.length > 4) {
            // camelCase: dataColumnId -> columnId
            element.dataset[key.charAt(4).toLowerCase() + key.slice(5)] = value;
        }
        else if (key.startsWith('aria')) {
            // Special cases for ARIA attributes that don't follow simple lowercase
            const ariaMap = { ariaHasPopup: 'aria-haspopup' };
            const ariaKey = ariaMap[key] || 'aria-' + key.slice(4).toLowerCase();
            element.setAttribute(ariaKey, String(value));
        }
        else element[key] = value;
    });
    return element;
};

// Inside a saved story map, the cards of a slice and of a partial sit under an older name. The
// format, the app and the server all call them cards; this name is only ever used where a saved
// story map is read or written, so it never shows in a file or anywhere else in the code.
// Renaming it in storage would mean rewriting every saved story map while tabs on older code
// are still open and writing the old name.
export const STORED_CARDS = 'stories';
const renamedKey = (item, from, to) => (item && typeof item === 'object' && from in item
    ? Object.fromEntries(Object.entries(item).map(([key, value]) => [key === from ? to : key, value]))
    : item);
// The details of a card are saved under an older name too
export const STORED_DETAILS = 'body';
const STORED_NAMES = [[STORED_CARDS, 'cards'], [STORED_DETAILS, 'details']];
const renamedDeep = (value, pairs) => {
    if (Array.isArray(value)) return value.map(v => renamedDeep(v, pairs));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [pairs.get(key) ?? key, renamedDeep(v, pairs)]));
};
const TO_CURRENT = new Map(STORED_NAMES);
const TO_STORED = new Map(STORED_NAMES.map(([stored, current]) => [current, stored]));
// Anything read out of a saved story map (steps, rows, slices, partials), with every key under the
// name the code uses. Inside one, cards sit under the IDs of steps and slices, which are never
// one of these names, so every level can be renamed.
export const storedToCurrent = (value) => renamedDeep(value, TO_CURRENT);
// And back, for the partials, which are saved whole as text
export const currentToStored = (value) => renamedDeep(value, TO_STORED);

// Slices as they are saved, with their cards under the name the code uses. The cards themselves
// are left as saved: the browser reads their fields one by one (cardFromYjs)
export const fromStored = (items) => (Array.isArray(items) ? items.map(item => renamedKey(item, STORED_CARDS, 'cards')) : items);
// A story map as JSON written before two keys were renamed still opens: "stories" is read as
// "cards" and "body" as "details", wherever they are. Gives the story map with today's keys. One
// that has both the old key and the new one in the same place is refused, as it is not clear
// which was meant. The JSON holds its steps, rows and cards in lists, never under names someone
// typed, so every level can be checked.
export class OldKeyClash extends Error {}
const currentAt = (value, where) => {
    if (Array.isArray(value)) return value.map((v, i) => currentAt(v, `${where}[${i}]`));
    if (!value || typeof value !== 'object') return value;
    for (const [old, current] of STORED_NAMES) {
        if (old in value && current in value) throw new OldKeyClash(`${where || 'The story map'} has both "${current}" and "${old}". Keep "${current}" and remove "${old}".`);
    }
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [TO_CURRENT.get(key) ?? key, currentAt(v, where ? `${where}.${key}` : key)]));
};
export const currentKeys = (data) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
    const { notes, legend, ...rest } = data;
    const out = currentAt(rest, '');
    if ('legend' in data) out.legend = legend;
    if ('notes' in data) out.notes = notes;
    return out;
};
