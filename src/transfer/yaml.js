// Storymaps.io — AGPL-3.0 — see LICENCE for details
// YAML ↔ JSON transform + validation

import jsyaml from '#js-yaml';
import { generateId, copySliceDetails } from '../core/constants.js';

const DEFAULT_STEP_COLOR = '#86efac';
const DEFAULT_STORY_COLOR = '#fef08a';
const DEFAULT_USER_COLOR = '#fca5a5';
const DEFAULT_ACTIVITY_COLOR = '#93c5fd';
const SPACER_COLOR = '#e5e7eb';
const VALID_STATUSES = new Set(['done', 'in-progress', 'planned', 'blocked']);

// ============================================================================
// Export: JSON (serialize() output) → YAML string
// ============================================================================

export function exportToYaml(jsonData) {
    const yamlObj = jsonToYamlObj(jsonData);
    return dumpYaml(yamlObj);
}

// Extract step order from a yamlObj and dump with correct key ordering.
// JS objects put integer-like keys (e.g. "2") before string keys regardless
// of insertion order, which breaks story key ordering in YAML output.
export function dumpYaml(yamlObj) {
    const stepOrder = {};
    (yamlObj.steps || []).forEach((s, i) => {
        const name = typeof s === 'string' && s !== 'spacer' ? s : s?.name;
        if (name) stepOrder[name] = i;
    });
    return jsyaml.dump(yamlObj, {
        indent: 2,
        lineWidth: 120,
        noRefs: true,
        sortKeys: (a, b) => {
            const ai = a in stepOrder ? stepOrder[a] : -1;
            const bi = b in stepOrder ? stepOrder[b] : -1;
            if (ai >= 0 && bi >= 0) return ai - bi;
            return 0;
        },
        quotingType: '"',
    });
}

export function jsonToYamlObj(data) {
    const steps = data.steps || [];
    const usersArr = data.users || [];
    const activitiesArr = data.activities || [];
    const slices = data.slices || [];
    const partialMaps = data.partialMaps || [];

    // Partial ID → slug
    const partialSlugMap = {};
    partialMaps.forEach(pm => {
        partialSlugMap[pm.id] = slugify(pm.name) || pm.id;
    });

    // Classify each step. A hidden step with a name or cards is written as a normal step so its
    // cards survive (only empty, unnamed hidden steps are spacers).
    const hasCards = (i) => !!(usersArr[i]?.length || activitiesArr[i]?.length || slices.some(s => s.cards?.[i]?.length));
    const stepTypes = steps.map((step, i) => {
        if (step.partialMapId) return 'partial';
        if (step.hidden && !step.name && !hasCards(i)) return 'spacer';
        return 'step';
    });

    // Find duplicate step names
    const nameCounts = {};
    steps.forEach((step, i) => {
        if (stepTypes[i] === 'step') {
            nameCounts[step.name || ''] = (nameCounts[step.name || ''] || 0) + 1;
        }
    });
    const duplicateNames = new Set(Object.keys(nameCounts).filter(n => nameCounts[n] > 1));

    // Number duplicate names (Confirm[0], Confirm[1]) so cards point at the right step.
    // Import strips the number, so the names come back unchanged.
    const counters = {};
    const resolvedNames = steps.map((step, i) => {
        if (stepTypes[i] !== 'step') return null;
        const name = step.name || '';
        if (!duplicateNames.has(name)) return name;
        const idx = counters[name] || 0;
        counters[name] = idx + 1;
        return `${name}[${idx}]`;
    });

    // Build YAML object
    const result = {};
    result.name = data.name || '';
    if (data.id) result.id = data.id;
    // The project a map was fetched through, if any: a description of the map, like id and site,
    // so loading the YAML back into a map ignores it
    if (data.project) result.project = data.project;
    if (data.site) result.site = data.site;
    if (data.locked != null) result.locked = data.locked;

    const yamlUsers = backboneToYaml(usersArr, resolvedNames, DEFAULT_USER_COLOR);
    if (yamlUsers.length) result.users = yamlUsers;

    const yamlActivities = backboneToYaml(activitiesArr, resolvedNames, DEFAULT_ACTIVITY_COLOR);
    if (yamlActivities.length) result.activities = yamlActivities;

    // Partials
    if (partialMaps.length) {
        const yamlPartials = {};
        partialMaps.forEach(pm => {
            const slug = partialSlugMap[pm.id];
            const pmStepNames = (pm.steps || []).map(s => s.name);
            const pmObj = { name: pm.name || slug };
            if (pmStepNames.length) pmObj.steps = pmStepNames;

            const pmU = backboneToYaml(pm.users || [], pmStepNames, DEFAULT_USER_COLOR);
            if (pmU.length) pmObj.users = pmU;
            const pmA = backboneToYaml(pm.activities || [], pmStepNames, DEFAULT_ACTIVITY_COLOR);
            if (pmA.length) pmObj.activities = pmA;

            // Stories — pm.cards is [sliceIdx][colIdx] = [cards]
            const cardsArr = pm.cards || [];
            let hasCards = false;
            let allSame = true;
            const first = JSON.stringify(cardsArr[0] || []);
            for (let si = 0; si < slices.length; si++) {
                const ss = cardsArr[si] || [];
                if (ss.some(col => col?.length)) hasCards = true;
                if (si > 0 && JSON.stringify(ss) !== first) allSame = false;
            }

            if (hasCards) {
                if (allSame && slices.length > 0) {
                    const flat = {};
                    (cardsArr[0] || []).forEach((cards, ci) => {
                        if (cards?.length) flat[pmStepNames[ci]] = cards.map(cardToYaml);
                    });
                    if (Object.keys(flat).length) pmObj.cards = flat;
                } else {
                    const perSlice = {};
                    slices.forEach((slice, si) => {
                        const ss = cardsArr[si] || [];
                        const obj = {};
                        ss.forEach((cards, ci) => {
                            if (cards?.length) obj[pmStepNames[ci]] = cards.map(cardToYaml);
                        });
                        if (Object.keys(obj).length) perSlice[slice.name] = obj;
                    });
                    if (Object.keys(perSlice).length) pmObj.slices = perSlice;
                }
            }
            yamlPartials[slug] = pmObj;
        });
        result.partials = yamlPartials;
    }

    // Steps
    result.steps = steps.map((step, i) => {
        if (stepTypes[i] === 'spacer') return 'spacer';
        if (stepTypes[i] === 'partial') return { partial: partialSlugMap[step.partialMapId] };
        const name = resolvedNames[i];
        const hasExtra = (step.color && step.color !== DEFAULT_STEP_COLOR)
            || step.details || step.url || step.status || step.points != null || step.tags?.length;
        if (!hasExtra) return name;
        const s = { name };
        if (step.color && step.color !== DEFAULT_STEP_COLOR) s.color = step.color;
        if (step.details) s.details = step.details;
        if (step.url) s.url = step.url;
        if (step.status) s.status = step.status;
        if (step.points != null) s.points = step.points;
        if (step.tags?.length) s.tags = step.tags;
        return s;
    });

    // Legend
    if (data.legend?.length) result.legend = data.legend.map(e => ({ color: e.color, label: e.label }));

    // Slices
    if (slices.length) {
        result.slices = slices.map(slice => {
            const obj = { name: slice.name || '' };
            if (slice.collapsed) obj.collapsed = true;
            if (slice.closedReason) obj.closedReason = slice.closedReason;
            copySliceDetails(slice, obj);
            const byStep = {};
            (slice.cards || []).forEach((cards, i) => {
                if (!cards?.length) return;
                const stepName = resolvedNames[i];
                if (stepName == null) return;
                byStep[stepName] = cards.map(cardToYaml);
            });
            if (Object.keys(byStep).length) obj.cards = byStep;
            return obj;
        });
    }

    if (data.notes) result.notes = data.notes;
    if (data.backups?.length) result.backups = data.backups.map(b => ({
        id: b.id, timestamp: b.timestamp, note: b.note, data: b.data,
    }));
    return result;
}

// ============================================================================
// Import: YAML string → JSON (compatible with deserializeV1)
// ============================================================================

// YAML aliases let a few hundred bytes stand for millions of values (an "alias bomb"), which
// would run the server out of memory once read. Count the values, an alias each time it is
// used, and stop well above the size of any real story map.
const MAX_YAML_VALUES = 1_000_000;
const checkYamlSize = (root) => {
    let count = 0;
    const stack = [root];
    while (stack.length) {
        const value = stack.pop();
        if (++count > MAX_YAML_VALUES) throw new Error('YAML is too large');
        if (value && typeof value === 'object') for (const child of Object.values(value)) stack.push(child);
    }
};

// In YAML, a # after a space starts a comment, so a title typed without quotes, such as
// name: Price history (Gitea #12), is read as "Price history (Gitea" and the rest is lost
// without a word. A colour typed as color: #fca5a5 is lost the same way. People and AI tools
// writing a story map by hand often leave the quotes off, so before the YAML is read:
// - a # with text straight after it (#12, #fca5a5) is kept, by putting the value in quotes
// - a # followed by a space is left as the comment it most likely is, and noted as a warning,
//   with its line, so whoever wrote it can add quotes if they meant it as text
// Only the lines of text values are touched: the fields below, and plain list items such as
// steps and tags. The lines of a longer value (details written over several lines) are left alone.
const TEXT_KEYS = new Set(['name', 'details', 'body', 'goal', 'label', 'note', 'step', 'color']);
// A value that is already quoted, a block (| or >), a list or map on one line, or another YAML form
const NOT_PLAIN = /^["'|>\[\]{}&*!%@`]/;

// Where the real comment starts in a plain value, and whether a # before it is text to keep
const readHashes = (value) => {
    let keep = false;
    for (let i = 0; i < value.length; i++) {
        if (value[i] !== '#' || (i > 0 && !/\s/.test(value[i - 1]))) continue;
        const next = value[i + 1];
        if (next === undefined || /\s/.test(next)) return { keep, comment: i };
        keep = true;
    }
    return { keep, comment: -1 };
};

export function keepHashes(yamlString) {
    const warnings = [];
    if (typeof yamlString !== 'string' || !yamlString.includes('#')) return { text: yamlString, warnings };
    // Lines indented further than this belong to the value above them
    let within = null;
    const lines = yamlString.split('\n').map((line, index) => {
        const [, spaces, dashes, rest] = line.match(/^( *)((?:- )*)(.*)$/);
        if (!rest.trim() || (!dashes && rest.startsWith('#'))) return line;
        if (within !== null) {
            if (spaces.length > within) return line;
            within = null;
        }
        const field = rest.match(/^([A-Za-z_][\w-]*):(?:(\s+)(.*))?$/);
        if (!field && !dashes) {
            // A step named with a number, such as "Pay #2:", with its cards underneath
            const step = rest.match(/^(.*\S):\s*$/)?.[1];
            if (!step || NOT_PLAIN.test(step)) return line;
            const { keep, comment } = readHashes(step);
            return keep && comment === -1 ? `${spaces}${JSON.stringify(step)}:` : line;
        }
        const key = field?.[1];
        const value = (field ? field[3] ?? '' : rest).replace(/\s+$/, '');
        if (!field && (/:\s/.test(value) || value.endsWith(':'))) return line;
        const { keep, comment } = NOT_PLAIN.test(value) ? { keep: false, comment: -1 } : readHashes(value);
        const text = (comment === -1 ? value : value.slice(0, comment)).trim();
        if (text) within = field ? spaces.length + dashes.length : spaces.length;
        if (field && !TEXT_KEYS.has(key)) return line;
        if (!keep) {
            if (comment > 0 && text) warnings.push({ line: index + 1, text: value.slice(comment).trim() });
            return line;
        }
        const tail = comment === -1 ? '' : ` ${value.slice(comment)}`;
        return `${spaces}${dashes}${field ? `${key}:${field[2]}` : ''}${JSON.stringify(text)}${tail}`;
    });
    return { text: lines.join('\n'), warnings };
}

// Read YAML the way the app does, keeping a # in a title that was typed without quotes
export const loadYaml = (yamlString) => jsyaml.load(keepHashes(yamlString).text);

export function importFromYaml(yamlString) {
    const obj = loadYaml(yamlString);
    if (!obj || typeof obj !== 'object') throw new Error('Invalid YAML');
    checkYamlSize(obj);
    const validation = validateYaml(obj);
    if (!validation.valid) {
        const err = new Error(validation.errors.join('\n'));
        err.validationErrors = validation.errors;
        err.validationWarnings = validation.warnings;
        throw err;
    }
    return yamlObjToJson(obj);
}

// Files written before two keys were renamed still open: "stories" is read as "cards", in a slice
// and in a partial, and "body" as "details", on a card, a step, a user or an activity. A file is
// given back with today's keys, and a list of the places that have both the old key and the
// new one, where it is not clear which was meant. Cards sit under step names someone typed, so
// only the places a key can be are looked at, never a step that happens to be named "body".
const isPlainMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const withKey = (item, old, current, where, clashes) => {
    if (!isPlainMap(item) || !(old in item)) return item;
    if (current in item) { clashes.push(`${where} has both "${current}" and "${old}". Keep "${current}" and remove "${old}"`); return item; }
    return Object.fromEntries(Object.entries(item).map(([key, value]) => [key === old ? current : key, value]));
};
export const currentKeys = (obj) => {
    const clashes = [];
    if (!isPlainMap(obj)) return { obj, clashes };
    const card = (item, where) => withKey(item, 'body', 'details', where, clashes);
    const list = (items, where) => (Array.isArray(items) ? items.map((item, i) => card(item, `${where}[${i}]`)) : items);
    // Cards under step names: { 'Step name': [cards] }
    const byStep = (steps, where) => (isPlainMap(steps)
        ? Object.fromEntries(Object.entries(steps).map(([name, cards]) => [name, list(cards, `${where}.${name}`)]))
        : steps);
    const rows = (holder, where) => {
        const out = { ...holder };
        for (const key of ['users', 'activities', 'steps']) if (key in holder) out[key] = list(holder[key], where ? `${where}.${key}` : key);
        return out;
    };
    const out = rows(obj, '');
    if (Array.isArray(obj.slices)) {
        out.slices = obj.slices.map((given, i) => {
            const slice = withKey(given, 'stories', 'cards', `slices[${i}]`, clashes);
            return isPlainMap(slice) && 'cards' in slice ? { ...slice, cards: byStep(slice.cards, `slices[${i}].cards`) } : slice;
        });
    }
    if (isPlainMap(obj.partials)) {
        out.partials = Object.fromEntries(Object.entries(obj.partials).map(([slug, given]) => {
            const where = `partials.${slug}`;
            let def = withKey(given, 'stories', 'cards', where, clashes);
            if (!isPlainMap(def)) return [slug, def];
            def = rows(def, where);
            if ('cards' in def) def.cards = byStep(def.cards, `${where}.cards`);
            // A partial with different cards in each slice: { 'Slice name': { 'Step name': [cards] } }
            if (isPlainMap(def.slices)) def.slices = Object.fromEntries(Object.entries(def.slices).map(([name, steps]) => [name, byStep(steps, `${where}.slices.${name}`)]));
            return [slug, def];
        }));
    }
    return { obj: out, clashes };
};

export function validateYaml(given) {
    const errors = [];
    const warnings = [];
    const { obj, clashes } = currentKeys(given);
    errors.push(...clashes);

    if (!Array.isArray(obj.steps) || obj.steps.length === 0) {
        errors.push('Missing or empty "steps" list');
        return { valid: false, errors, warnings };
    }

    // Same characters the server allows in a project ID
    if (obj.project != null && !(typeof obj.project === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.project))) {
        errors.push('"project" must be a project ID, such as the part after /p/ in a project link');
    }

    // Values of the wrong kind. Each of these stops the story map from opening in the browser, so
    // they are errors, and the checks further down can rely on the right kinds being there.
    const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const shape = [];
    const mustBeText = (where, key, value) => {
        if (value == null || typeof value === 'string') return;
        const quoted = typeof value === 'object' ? '' : `. Put it in quotes: "${value}"`;
        shape.push(`${where}: "${key}" must be text${quoted}`);
    };
    // A colour anywhere in the file, in a card, step, user, activity, legend entry or partial
    const checkColours = (value, where) => {
        if (Array.isArray(value)) return value.forEach((v, i) => checkColours(v, `${where}[${i}]`));
        if (!isMap(value)) return;
        for (const [key, v] of Object.entries(value)) {
            if (key === 'color') mustBeText(where, 'color', v);
            else checkColours(v, where ? `${where}.${key}` : key);
        }
    };
    checkColours(obj, '');
    if (obj.name != null && typeof obj.name === 'object') shape.push('"name" must be text');
    for (const key of ['users', 'activities', 'slices', 'legend']) {
        if (obj[key] != null && !Array.isArray(obj[key])) shape.push(`"${key}" must be a list`);
    }
    if (obj.partials != null && !isMap(obj.partials)) shape.push('"partials" must be a set of named partials');
    obj.steps.forEach((step, i) => {
        if (typeof step === 'string') return;
        if (!isMap(step)) shape.push(`steps[${i}] must be a step name, or a step with a name and other fields`);
        else if (step.name != null && typeof step.name === 'object') shape.push(`steps[${i}]: "name" must be text`);
    });
    for (const key of ['users', 'activities']) {
        if (!Array.isArray(obj[key])) continue;
        obj[key].forEach((item, i) => {
            if (!isMap(item)) shape.push(`${key}[${i}] must have a name and a step`);
            else if (item.name != null && typeof item.name === 'object') shape.push(`${key}[${i}]: "name" must be text`);
        });
    }
    if (Array.isArray(obj.slices)) obj.slices.forEach((slice, i) => {
        if (!isMap(slice)) return shape.push(`slices[${i}] must be a slice with a name and cards`);
        mustBeText(`slices[${i}]`, 'name', slice.name);
        if (slice.cards == null) return;
        if (!isMap(slice.cards)) return shape.push(`slices[${i}]: "cards" must list cards under step names`);
        for (const [stepName, cards] of Object.entries(slice.cards)) {
            if (cards == null) continue;
            if (!Array.isArray(cards)) shape.push(`slices[${i}]: the cards under "${stepName}" must be a list`);
            else cards.forEach((card, ci) => {
                if (!isMap(card) && typeof card !== 'string') shape.push(`slices[${i}]: "${stepName}"[${ci}] must be a card with a name`);
            });
        }
    });
    if (Array.isArray(obj.legend)) obj.legend.forEach((entry, i) => {
        if (!isMap(entry)) shape.push(`legend[${i}] must have a color and a label`);
        else mustBeText(`legend[${i}]`, 'label', entry.label);
    });
    if (shape.length) return { valid: false, errors: [...errors, ...shape], warnings };

    const stepNames = [];
    obj.steps.forEach((step, i) => {
        if (step === 'spacer') return;
        if (typeof step === 'object' && step !== null && step.partial) return;
        const name = typeof step === 'string' ? step : String(step?.name ?? '');
        if (name) stepNames.push(name);
    });

    // Duplicate check
    const counts = {};
    stepNames.forEach(n => { counts[n] = (counts[n] || 0) + 1; });
    const dupes = Object.keys(counts).filter(n => counts[n] > 1);
    if (dupes.length) {
        errors.push(`Duplicate step names: ${dupes.join(', ')}. Use "Activity: Step" namespacing to disambiguate.`);
    }

    const stepNameSet = new Set(stepNames);

    // Step references in users/activities
    for (const key of ['users', 'activities']) {
        (obj[key] || []).forEach((item, i) => {
            if (item.step && !stepNameSet.has(item.step)) {
                errors.push(`${key}[${i}] references unknown step "${item.step}"`);
            }
        });
    }

    // Story step references + status checks
    (obj.slices || []).forEach((slice, si) => {
        const label = slice.name || `#${si}`;
        if (slice.cards) {
            for (const [stepName, cards] of Object.entries(slice.cards)) {
                if (!stepName) continue;
                if (!stepNameSet.has(stepName)) {
                    errors.push(`Slice "${label}" references unknown step "${stepName}"`);
                }
                (cards || []).forEach((card, ci) => {
                    if (card.status && !VALID_STATUSES.has(card.status)) {
                        warnings.push(`Slice "${label}" → "${stepName}"[${ci}]: unknown status "${card.status}"`);
                    }
                });
            }
        }
    });

    // Partial references
    const slugs = new Set(Object.keys(obj.partials || {}));
    obj.steps.forEach((step, i) => {
        if (typeof step === 'object' && step !== null && step.partial && !slugs.has(step.partial)) {
            errors.push(`steps[${i}] references undefined partial "${step.partial}"`);
        }
    });

    return { valid: errors.length === 0, errors, warnings };
}

export function yamlObjToJson(given) {
    const { obj } = currentKeys(given);
    const yamlSteps = obj.steps || [];
    const yamlPartials = obj.partials || {};

    // Generate stable IDs for partials
    const partialIdMap = {};
    for (const slug of Object.keys(yamlPartials)) {
        partialIdMap[slug] = generateId();
    }

    const seenPartials = new Set();

    // Parse steps
    const jsonSteps = [];
    const stepNameToIndex = {};

    yamlSteps.forEach(step => {
        if (step === 'spacer') {
            jsonSteps.push({ name: '', color: SPACER_COLOR, hidden: true });
            return;
        }
        if (typeof step === 'object' && step !== null && step.partial) {
            const slug = step.partial;
            const isOrigin = !seenPartials.has(slug);
            seenPartials.add(slug);
            const s = { partialMapId: partialIdMap[slug] };
            if (isOrigin) s.partialMapOrigin = true;
            jsonSteps.push(s);
            return;
        }
        const rawName = typeof step === 'string' ? step : String(step?.name ?? '');
        const displayName = rawName.replace(/:\[\d+\]\s*/, ': ').replace(/\[\d+\]$/, '');
        // A step is green unless it is given another colour, so green is never written
        const color = typeof step === 'string' ? null : step?.color;
        stepNameToIndex[rawName] = jsonSteps.length;
        const s = { name: displayName };
        if (color && String(color).toLowerCase() !== DEFAULT_STEP_COLOR) s.color = color;
        if (typeof step === 'object' && step !== null) {
            if (step.details) s.details = step.details;
            if (step.url) s.url = step.url;
            if (step.status) s.status = step.status;
            if (step.points != null) s.points = step.points;
            if (step.tags?.length) s.tags = step.tags;
        }
        jsonSteps.push(s);
    });

    const n = jsonSteps.length;

    // Users / Activities → positional arrays
    const jsonUsers = Array.from({ length: n }, () => []);
    (obj.users || []).forEach(card => {
        const idx = card.step != null ? stepNameToIndex[card.step] : 0;
        if (idx != null) jsonUsers[idx].push(cardToJson(card, DEFAULT_USER_COLOR));
    });

    const jsonActivities = Array.from({ length: n }, () => []);
    (obj.activities || []).forEach(card => {
        const idx = card.step != null ? stepNameToIndex[card.step] : 0;
        if (idx != null) jsonActivities[idx].push(cardToJson(card, DEFAULT_ACTIVITY_COLOR));
    });

    // Slices
    const jsonSlices = (obj.slices || []).map(slice => {
        const columns = Array.from({ length: n }, () => []);
        if (slice.cards) {
            for (const [stepName, cards] of Object.entries(slice.cards)) {
                const idx = stepNameToIndex[stepName];
                if (idx != null) columns[idx] = (cards || []).map(c => cardToJson(c));
            }
        }
        const s = { name: slice.name || '', cards: columns };
        if (slice.collapsed) s.collapsed = true;
        if (slice.closedReason) s.closedReason = slice.closedReason;
        copySliceDetails(slice, s);
        return s;
    });

    // Partial maps
    const jsonPartialMaps = [];
    for (const [slug, def] of Object.entries(yamlPartials)) {
        const pmNames = def.steps || [];
        const pmSteps = pmNames.map(name => ({ name }));
        const pmN = pmSteps.length;
        const pmIdx = {};
        pmNames.forEach((name, i) => { pmIdx[name] = i; });

        const pmUsers = Array.from({ length: pmN }, () => []);
        (def.users || []).forEach(card => {
            const i = card.step != null ? pmIdx[card.step] : 0;
            if (i != null) pmUsers[i].push(cardToJson(card, DEFAULT_USER_COLOR));
        });

        const pmActivities = Array.from({ length: pmN }, () => []);
        (def.activities || []).forEach(card => {
            const i = card.step != null ? pmIdx[card.step] : 0;
            if (i != null) pmActivities[i].push(cardToJson(card, DEFAULT_ACTIVITY_COLOR));
        });

        let pmCards;
        if (def.slices) {
            pmCards = jsonSlices.map(slice => {
                const sliceData = def.slices[slice.name] || {};
                return pmNames.map(name => (sliceData[name] || []).map(c => cardToJson(c)));
            });
        } else if (def.cards) {
            const base = pmNames.map(name => (def.cards[name] || []).map(c => cardToJson(c)));
            pmCards = jsonSlices.map(() => base.map(col => col.map(c => ({ ...c }))));
        } else {
            pmCards = jsonSlices.map(() => Array.from({ length: pmN }, () => []));
        }

        jsonPartialMaps.push({
            id: partialIdMap[slug],
            name: def.name || slug,
            users: pmUsers,
            activities: pmActivities,
            steps: pmSteps,
            cards: pmCards,
        });
    }

    const result = {
        app: 'storymap',
        v: 1,
        name: obj.name || '',
        users: jsonUsers,
        activities: jsonActivities,
        steps: jsonSteps,
        slices: jsonSlices,
    };

    if (obj.legend?.length) result.legend = obj.legend;
    // Keep empty notes so a push with notes: "" clears them (no notes key leaves them alone)
    if (typeof obj.notes === 'string') result.notes = obj.notes;
    if (jsonPartialMaps.length) result.partialMaps = jsonPartialMaps;
    if (obj.backups?.length) result.backups = obj.backups;
    return result;
}

// ============================================================================
// Helpers
// ============================================================================

// The colour of the row (red for users, blue for activities) is left out, as it is for steps and tasks
function backboneToYaml(positionalArr, namesByIndex, defaultColor) {
    const result = [];
    positionalArr.forEach((cards, i) => {
        if (!cards?.length) return;
        const stepName = namesByIndex[i];
        if (stepName == null) return;
        cards.forEach(card => {
            const obj = { name: card.name };
            if (card.details) obj.details = card.details;
            if (card.color && card.color.toLowerCase() !== defaultColor) obj.color = card.color;
            if (card.status) obj.status = card.status;
            if (card.points != null) obj.points = card.points;
            if (card.tags?.length) obj.tags = [...card.tags];
            if (card.url) obj.url = card.url;
            obj.step = stepName;
            result.push(obj);
        });
    });
    return result;
}

function cardToYaml(card) {
    const obj = { name: card.name };
    if (card.details) obj.details = card.details;
    if (card.color && card.color !== DEFAULT_STORY_COLOR) obj.color = card.color;
    if (card.status) obj.status = card.status;
    if (card.points != null) obj.points = card.points;
    if (card.tags?.length) obj.tags = [...card.tags];
    if (card.url) obj.url = card.url;
    return obj;
}

// A user or activity card takes the colour of its row, so that colour is never written
function cardToJson(card, rowColor = null) {
    const obj = { name: card.name || '' };
    if (card.details) obj.details = card.details;
    if (card.color && String(card.color).toLowerCase() !== rowColor) obj.color = card.color;
    if (card.url) obj.url = card.url;
    if (card.status) obj.status = card.status;
    if (card.points != null) obj.points = card.points;
    if (card.tags?.length) obj.tags = [...card.tags];
    return obj;
}

function slugify(str) {
    return (str || '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
