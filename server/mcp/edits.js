// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Small changes to a story map for the MCP tools: find cards, add, change, move and delete them,
// add a step or a slice, and set the notes. Each works on the JSON of a map (steps in order, and
// cards[slice][step] in the same order) and changes it in place. Nothing here reads or stores
// anything, so it is all tested on plain objects.
//
// A problem the chat can act on is thrown as an EditError. Its message goes back to the chat, so
// it says what to do next.

import { STATUS_OPTIONS, normalizePoints, isValidUrl, withScheme, shownColor, normalizeSliceDate, SLICE_GOAL_MAX_LENGTH } from '../../src/core/constants.js';

export class EditError extends Error {}

const STATUSES = Object.keys(STATUS_OPTIONS);
const MAX_NAME = 500;
const MAX_DETAILS = 20_000;
const MAX_TAGS = 20;
const MAX_TAG = 50;
export const MAX_NOTES = 100_000;

const clean = (value) => String(value ?? '').trim();
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
const quote = (name) => `"${name}"`;
const sliceLabel = (slice) => slice?.name || '(no name)';

// The steps a card can sit under: every step with a name. A column that shows a partial has none.
const namedSteps = (map) => (map.steps || []).map((step, at) => ({ step, at })).filter(({ step }) => !step.partialMapId);

// Where a step is, by name
export const stepAt = (map, name) => {
  const steps = namedSteps(map);
  const hits = steps.filter(({ step }) => same(step.name, name));
  if (hits.length === 1) return hits[0].at;
  if (hits.length > 1) throw new EditError(`${hits.length} steps are named ${quote(clean(name))}, so it is not clear which one. Rename one of them in the app, or make the change with update_map.`);
  throw new EditError(`No step is named ${quote(clean(name))}. The steps are: ${steps.map(({ step }) => quote(step.name || '')).join(', ')}.`);
};

// Where a slice is, by name. A story map with one slice needs no name.
export const sliceAt = (map, name) => {
  const slices = map.slices || [];
  if (!clean(name)) {
    if (slices.length === 1) return 0;
    const unnamed = slices.map((slice, at) => ({ slice, at })).filter(({ slice }) => !clean(slice.name));
    if (unnamed.length === 1 && name !== undefined && name !== null) return unnamed[0].at;
    throw new EditError(`Say which slice. The slices are: ${slices.map(slice => quote(sliceLabel(slice))).join(', ')}.`);
  }
  const hits = slices.map((slice, at) => ({ slice, at })).filter(({ slice }) => same(slice.name, name));
  if (hits.length === 1) return hits[0].at;
  if (hits.length > 1) throw new EditError(`${hits.length} slices are named ${quote(clean(name))}, so it is not clear which one. Rename one of them in the app, or make the change with update_map.`);
  throw new EditError(`No slice is named ${quote(clean(name))}. The slices are: ${slices.map(slice => quote(sliceLabel(slice))).join(', ')}.`);
};

// Every card in the slices, in reading order, with where it is and its ID. ids comes from
// readIds; without it the cards have no IDs.
export const cardsOf = (map, ids = null) => (map.slices || []).flatMap((slice, si) =>
  (slice.cards || []).flatMap((cards, ci) => (cards || []).map((card, k) => ({
    card, si, ci, k,
    id: ids?.cards?.[si]?.[ci]?.[k] || null,
    slice: sliceLabel(slice),
    step: map.steps?.[ci]?.name || '',
  }))));

// Where each of these cards is now, after a change moved things about
export const placesOf = (map, cards) => {
  const wanted = new Set(cards);
  return cardsOf(map).filter(place => wanted.has(place.card));
};

const legendColor = (map, label) => {
  const entry = (map.legend || []).find(e => same(e.label, label));
  if (!entry) {
    const labels = (map.legend || []).map(e => quote(e.label || '')).join(', ');
    throw new EditError(`The legend has no entry named ${quote(clean(label))}. ${labels ? `It has: ${labels}.` : 'This story map has no legend.'}`);
  }
  return entry.color;
};

const describe = (place) => `${place.id ? `[${place.id}] ` : ''}${quote(place.card.name || '')} in slice ${quote(place.slice)}, step ${quote(place.step)}`;

// The one card a reference names: { id }, or { name } with a slice and a step when the name
// alone is not enough
export const pickCard = (map, cards, ref) => {
  if (!ref || typeof ref !== 'object' || (!clean(ref.id) && !clean(ref.name))) {
    throw new EditError('Name each card by its id, or by its name. Use find_cards to get the ids.');
  }
  if (clean(ref.id)) {
    const hit = cards.find(place => place.id === clean(ref.id));
    if (!hit) throw new EditError(`No card has the id ${quote(clean(ref.id))}. Use find_cards to get the ids as they are now.`);
    return hit;
  }
  let hits = cards.filter(place => same(place.card.name, ref.name));
  if (!hits.length) throw new EditError(`No card is named ${quote(clean(ref.name))}. Use find_cards to search for it.`);
  if (clean(ref.slice)) hits = hits.filter(place => place.si === sliceAt(map, ref.slice));
  if (clean(ref.step)) hits = hits.filter(place => place.ci === stepAt(map, ref.step));
  if (!hits.length) throw new EditError(`No card named ${quote(clean(ref.name))} is in that slice and step. Use find_cards to see where it is.`);
  if (hits.length > 1) {
    throw new EditError(`${hits.length} cards are named ${quote(clean(ref.name))}:\n${hits.map(place => `- ${describe(place)}`).join('\n')}\nSay which one by its id${hits.every(place => place.id) ? '' : ', or by its slice and step'}.`);
  }
  return hits[0];
};

const pickCards = (map, cards, refs) => {
  if (!Array.isArray(refs) || !refs.length) throw new EditError('Give at least one card.');
  if (refs.length > 100) throw new EditError('Give up to 100 cards at a time.');
  const picked = refs.map(ref => pickCard(map, cards, ref));
  if (new Set(picked.map(place => place.card)).size !== picked.length) throw new EditError('The same card is named twice.');
  return picked;
};

// Cards that match every filter given
export const findCards = (map, cards, { text, status, tag, slice, step, legend } = {}) => {
  const si = clean(slice) ? sliceAt(map, slice) : null;
  const ci = clean(step) ? stepAt(map, step) : null;
  const color = clean(legend) ? legendColor(map, legend) : null;
  const needle = clean(text).toLowerCase();
  if (clean(status) && status !== 'none' && !STATUSES.includes(status)) throw new EditError(`The status is one of: ${STATUSES.join(', ')}, or none for cards with no status.`);
  return cards.filter(({ card, si: s, ci: c }) => {
    if (si !== null && s !== si) return false;
    if (ci !== null && c !== ci) return false;
    if (clean(status) && (status === 'none' ? !!card.status : card.status !== status)) return false;
    if (clean(tag) && !(card.tags || []).some(t => same(t, tag))) return false;
    // A card with no colour of its own shows in the colour for tasks
    if (color && !same(shownColor(card), color)) return false;
    if (needle && !`${card.name || ''}\n${card.details || ''}`.toLowerCase().includes(needle)) return false;
    return true;
  });
};

// The fields a card can be given
export const CARD_FIELD_NAMES = ['name', 'details', 'status', 'points', 'tags', 'url', 'legend', 'color'];

// Puts the fields given onto a card. Only the fields that are there change; an empty value clears
// one. The card name can't be cleared.
export const applyFields = (map, card, fields) => {
  if (!fields || typeof fields !== 'object') throw new EditError('Give the fields to set.');
  // A field a card does not have would be ignored, and the chat would think it had been set
  const unknown = Object.keys(fields).filter(key => !CARD_FIELD_NAMES.includes(key));
  if (unknown.length) throw new EditError(`A card does not take ${unknown.map(key => `"${key}"`).join(', ')}. It takes: ${CARD_FIELD_NAMES.join(', ')}.`);
  const has = (key) => fields[key] !== undefined;
  if (has('name')) {
    if (typeof fields.name !== 'string' || !clean(fields.name)) throw new EditError('A card needs a name.');
    if (fields.name.length > MAX_NAME) throw new EditError(`A card name takes up to ${MAX_NAME} characters. Put the rest in the details.`);
    card.name = clean(fields.name);
  }
  if (has('details')) {
    if (fields.details !== null && typeof fields.details !== 'string') throw new EditError('The details are text.');
    if ((fields.details || '').length > MAX_DETAILS) throw new EditError(`The details take up to ${MAX_DETAILS} characters.`);
    if (fields.details) card.details = fields.details; else delete card.details;
  }
  if (has('status')) {
    if (!fields.status || fields.status === 'none') delete card.status;
    else if (!STATUSES.includes(fields.status)) throw new EditError(`The status is one of: ${STATUSES.join(', ')}, or none to clear it.`);
    else card.status = fields.status;
  }
  if (has('points')) {
    if (fields.points === null || fields.points === '') delete card.points;
    else {
      const points = normalizePoints(fields.points);
      if (points == null || points < 0) throw new EditError('Points are a number, zero or more.');
      card.points = points;
    }
  }
  if (has('tags')) {
    const tags = fields.tags === null ? [] : fields.tags;
    if (!Array.isArray(tags) || tags.some(t => typeof t !== 'string')) throw new EditError('Tags are a list of text.');
    const kept = [...new Set(tags.map(clean).filter(Boolean))];
    if (kept.length > MAX_TAGS || kept.some(t => t.length > MAX_TAG)) throw new EditError(`A card takes up to ${MAX_TAGS} tags of up to ${MAX_TAG} characters.`);
    if (kept.length) card.tags = kept; else delete card.tags;
  }
  if (has('url')) {
    if (!fields.url) delete card.url;
    else {
      const url = withScheme(clean(fields.url));
      if (!isValidUrl(url)) throw new EditError('The link has to be a web address, such as https://example.com.');
      card.url = url;
    }
  }
  if (has('legend') && has('color')) throw new EditError('Give the legend entry or the color, not both.');
  if (has('legend')) {
    if (!fields.legend) delete card.color; else card.color = legendColor(map, fields.legend);
  }
  if (has('color')) {
    if (!fields.color) delete card.color;
    else if (typeof fields.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(fields.color)) throw new EditError('A color is six hex digits, such as #a5f3fc. Or name a legend entry with legend.');
    else card.color = fields.color.toLowerCase();
  }
  return card;
};

// Adds cards under a step in a slice, at the end or at the start
export const addCards = (map, { slice, step, cards, at = 'end' } = {}) => {
  if (!Array.isArray(cards) || !cards.length) throw new EditError('Give at least one card to add.');
  if (cards.length > 100) throw new EditError('Add up to 100 cards at a time.');
  const si = sliceAt(map, slice);
  const ci = stepAt(map, step);
  const made = cards.map((fields) => {
    if (!fields || typeof fields !== 'object' || fields.name === undefined) throw new EditError('Each card needs a name.');
    return applyFields(map, { name: '' }, fields);
  });
  const columns = map.slices[si].cards;
  while (columns.length <= ci) columns.push([]);
  if (at === 'start') columns[ci].unshift(...made); else columns[ci].push(...made);
  return made;
};

// Changes fields on the cards named. Each change is a card reference with the fields to set.
export const updateCards = (map, cards, changes) => {
  if (!Array.isArray(changes) || !changes.length) throw new EditError('Give at least one card to change.');
  const picked = pickCards(map, cards, changes);
  // Work out every change before making any, so a problem with one leaves all of them alone
  const next = picked.map((place, i) => applyFields(map, { ...place.card }, changes[i].set));
  picked.forEach((place, i) => {
    for (const key of Object.keys(place.card)) delete place.card[key];
    Object.assign(place.card, next[i]);
  });
  return picked.map(place => place.card);
};

export const setStatus = (map, cards, refs, status) => {
  if (status !== 'none' && !STATUSES.includes(status)) throw new EditError(`The status is one of: ${STATUSES.join(', ')}, or none to clear it.`);
  const picked = pickCards(map, cards, refs);
  picked.forEach(({ card }) => applyFields(map, card, { status }));
  return picked.map(place => place.card);
};

// Moves the cards named to another slice, another step or both. They go at the end, in the order given.
export const moveCards = (map, cards, refs, { slice, step } = {}) => {
  if (!clean(slice) && !clean(step)) throw new EditError('Say which slice or step to move the cards to.');
  const picked = pickCards(map, cards, refs);
  const toSlice = clean(slice) ? sliceAt(map, slice) : null;
  const toStep = clean(step) ? stepAt(map, step) : null;
  for (const place of picked) {
    const from = map.slices[place.si].cards[place.ci];
    from.splice(from.indexOf(place.card), 1);
    const columns = map.slices[toSlice ?? place.si].cards;
    const ci = toStep ?? place.ci;
    while (columns.length <= ci) columns.push([]);
    columns[ci].push(place.card);
  }
  return picked.map(place => place.card);
};

export const deleteCards = (map, cards, refs) => {
  const picked = pickCards(map, cards, refs);
  for (const place of picked) {
    const from = map.slices[place.si].cards[place.ci];
    from.splice(from.indexOf(place.card), 1);
  }
  return picked;
};

// Adds a step, at the end or straight after another step. Every row gets an empty place for it.
export const addStep = (map, { name, after } = {}) => {
  if (typeof name !== 'string' || !clean(name)) throw new EditError('A step needs a name.');
  if (clean(name).length > MAX_NAME) throw new EditError(`A step name takes up to ${MAX_NAME} characters.`);
  if (namedSteps(map).some(({ step }) => same(step.name, name))) throw new EditError(`There is already a step named ${quote(clean(name))}.`);
  const at = clean(after) ? stepAt(map, after) + 1 : (map.steps || []).length;
  const insert = (row) => {
    if (!Array.isArray(row)) return;
    while (row.length < at) row.push([]);
    row.splice(at, 0, []);
  };
  map.steps = map.steps || [];
  map.steps.splice(at, 0, { name: clean(name) });
  map.users = map.users || [];
  map.activities = map.activities || [];
  insert(map.users);
  insert(map.activities);
  (map.slices || []).forEach(slice => { slice.cards = slice.cards || []; insert(slice.cards); });
  return at;
};

// A date as YYYY-MM-DD that is a day in the calendar, so not 31 February
const realDate = (value) => normalizeSliceDate(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

// The goal and the target date of a slice, as the app keeps them. Each is checked only when it is
// given. An empty one clears it.
const sliceDetails = ({ goal, date } = {}) => {
  const details = {};
  if (goal != null) {
    if (typeof goal !== 'string') throw new EditError('The goal is text.');
    if (clean(goal).length > SLICE_GOAL_MAX_LENGTH) throw new EditError(`A goal takes up to ${SLICE_GOAL_MAX_LENGTH} characters. Keep it to one short sentence.`);
    details.goal = clean(goal);
  }
  if (date != null) {
    if (clean(date) && !realDate(clean(date))) throw new EditError('Give the date as YYYY-MM-DD, such as 2027-03-31.');
    details.targetDate = clean(date);
  }
  return details;
};
const setSliceDetails = (slice, details) => {
  for (const [key, value] of Object.entries(details)) {
    if (value) slice[key] = value;
    else delete slice[key];
  }
};

// Adds a slice, at the end or straight after another slice, with a goal and a target date when
// they are given. A partial keeps a row of cards for each slice, so each partial gets an empty
// row in the same place.
export const addSlice = (map, { name, after, goal, date } = {}) => {
  if (typeof name !== 'string' || !clean(name)) throw new EditError('A slice needs a name.');
  if (clean(name).length > MAX_NAME) throw new EditError(`A slice name takes up to ${MAX_NAME} characters.`);
  const details = sliceDetails({ goal, date });
  map.slices = map.slices || [];
  if (map.slices.some(slice => same(slice.name, name))) throw new EditError(`There is already a slice named ${quote(clean(name))}.`);
  const at = clean(after) ? sliceAt(map, after) + 1 : map.slices.length;
  const added = { name: clean(name), cards: (map.steps || []).map(() => []) };
  setSliceDetails(added, details);
  map.slices.splice(at, 0, added);
  (map.partialMaps || []).forEach((partial) => {
    if (!Array.isArray(partial.cards)) return;
    while (partial.cards.length < at) partial.cards.push((partial.steps || []).map(() => []));
    partial.cards.splice(at, 0, (partial.steps || []).map(() => []));
  });
  return at;
};

// Renames a slice, or sets its goal or its target date. Only what is given changes, and an empty
// goal or date clears it. Gives back where the slice is and what changed.
export const updateSlice = (map, { slice, name, goal, date } = {}) => {
  if (name == null && goal == null && date == null) throw new EditError('Say what to change: name, goal or date.');
  const at = sliceAt(map, slice);
  const target = map.slices[at];
  const changed = [];
  if (name != null) {
    if (typeof name !== 'string' || !clean(name)) throw new EditError('A slice needs a name.');
    if (clean(name).length > MAX_NAME) throw new EditError(`A slice name takes up to ${MAX_NAME} characters.`);
    if (map.slices.some((other, i) => i !== at && same(other.name, name))) throw new EditError(`There is already a slice named ${quote(clean(name))}.`);
  }
  const details = sliceDetails({ goal, date });
  if (name != null && clean(name) !== (target.name || '')) { target.name = clean(name); changed.push('name'); }
  if ('goal' in details && details.goal !== (target.goal || '')) changed.push('goal');
  if ('targetDate' in details && details.targetDate !== (target.targetDate || '')) changed.push('date');
  setSliceDetails(target, details);
  return { at, changed };
};

// Complete or closed for a slice that has been closed in the app, open for one that has not
export const sliceState = (slice) => (slice?.collapsed ? (slice.closedReason === 'closed' ? 'closed' : 'complete') : 'open');

// Cards with a status other than done. Cards with no status are left alone, as the app leaves
// them, since some teams don't track status.
const isUnfinished = (card) => STATUSES.includes(card?.status) && card.status !== 'done';

// Marks a slice complete, closed or open, the way the slice menu in the app does. Completing a
// slice with cards that are not done needs a choice first, as the app asks for one: move them to
// the top of the next open slice (or a new slice after it when there is none), or keep them where
// they are. Gives back the state, how many cards moved and the slice they went to.
export const setSliceState = (map, { slice, state, unfinished } = {}) => {
  if (!['complete', 'closed', 'open'].includes(state)) throw new EditError('The state is one of: complete, closed, open.');
  if (unfinished != null && !['move', 'keep'].includes(unfinished)) throw new EditError('unfinished is one of: move, keep.');
  const at = sliceAt(map, slice);
  const target = map.slices[at];
  const label = quote(sliceLabel(target));
  if (state === 'open') {
    delete target.collapsed;
    delete target.closedReason;
    return { at, state, moved: 0, to: null };
  }
  let moved = 0;
  let to = null;
  if (state === 'complete') {
    const lists = [
      ...(target.cards || []).map(cards => ({ cards: cards || [] })),
      ...(map.partialMaps || []).flatMap(partial => (partial.cards?.[at] || []).map(cards => ({ cards: cards || [] }))),
    ];
    const count = lists.reduce((n, list) => n + list.cards.filter(isUnfinished).length, 0);
    if (count && !unfinished) {
      const next = map.slices.slice(at + 1).find(other => !other.collapsed);
      const where = next ? `the top of ${quote(sliceLabel(next))}` : 'a new slice after it';
      throw new EditError(`${count} ${count === 1 ? 'card' : 'cards'} in ${label} ${count === 1 ? 'is' : 'are'} not done. Ask the person which they want, then call again with unfinished: move to move ${count === 1 ? 'it' : 'them'} to ${where} first, or unfinished: keep to mark the slice complete with ${count === 1 ? 'it' : 'them'} left in it.`);
    }
    if (count && unfinished === 'move') {
      let toAt = map.slices.findIndex((other, i) => i > at && !other.collapsed);
      if (toAt < 0) {
        const base = target.name ? `Carried over from ${target.name}` : 'Carried over';
        let name = base;
        for (let n = 2; map.slices.some(other => same(other.name, name)); n++) name = `${base} ${n}`;
        toAt = addSlice(map, { name: name.slice(0, MAX_NAME), after: clean(target.name) ? target.name : undefined });
        // A slice with no name can't be named as the one to go after, so the new slice is put in place by hand
        if (toAt !== at + 1) {
          const [made] = map.slices.splice(toAt, 1);
          map.slices.splice(at + 1, 0, made);
          (map.partialMaps || []).forEach((partial) => {
            if (!Array.isArray(partial.cards)) return;
            const [row] = partial.cards.splice(toAt, 1);
            partial.cards.splice(at + 1, 0, row);
          });
          toAt = at + 1;
        }
      }
      to = sliceLabel(map.slices[toAt]);
      const carry = (from, into) => {
        const going = from.filter(isUnfinished);
        if (!going.length) return;
        from.splice(0, from.length, ...from.filter(card => !isUnfinished(card)));
        into.unshift(...going);
        moved += going.length;
      };
      (target.cards || []).forEach((cards, ci) => {
        const rows = map.slices[toAt].cards = map.slices[toAt].cards || [];
        while (rows.length <= ci) rows.push([]);
        carry(cards || [], rows[ci]);
      });
      (map.partialMaps || []).forEach((partial) => {
        (partial.cards?.[at] || []).forEach((cards, ci) => {
          const rows = partial.cards[toAt] = partial.cards[toAt] || [];
          while (rows.length <= ci) rows.push([]);
          carry(cards || [], rows[ci]);
        });
      });
    }
  }
  target.collapsed = true;
  target.closedReason = state;
  return { at, state, moved, to };
};

// Replaces the notes, or adds to the end of them
export const setNotes = (map, { notes, mode = 'replace' } = {}) => {
  if (typeof notes !== 'string') throw new EditError('The notes are text.');
  if (!['replace', 'append'].includes(mode)) throw new EditError('The mode is replace or append.');
  const before = map.notes || '';
  const next = mode === 'append' && before ? `${before.replace(/\s+$/, '')}\n\n${notes}` : notes;
  if (next.length > MAX_NOTES) throw new EditError(`The notes take up to ${MAX_NOTES} characters.`);
  map.notes = next;
  return next;
};

export const renameMap = (map, name) => {
  if (typeof name !== 'string' || !clean(name)) throw new EditError('A story map needs a name.');
  if (clean(name).length > 200) throw new EditError('A story map name takes up to 200 characters.');
  map.name = clean(name);
  return map.name;
};
