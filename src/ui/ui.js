// Storymaps.io — AGPL-3.0 — see LICENCE for details
// UI component builders

import { CARD_COLORS, DEFAULT_CARD_COLORS, STATUS_OPTIONS, TITLE_MAX_LENGTH, el, isValidUrl, withScheme, ownColor } from '/src/core/constants.js';
import { standIn, signed, resign, unsettle, keyed, leaf } from '/src/ui/keep.js';
import { createSlice, partialMapEditState, rowOf, shownColorOf } from '/src/core/state.js';
import { showAlert, showChoice, showConfirm, showPrompt } from '/src/core/modals.js';
import { quoted } from '/src/core/log.js';
import { copySliceLink, createSliceInfo, openSliceDetails, setSliceNameText } from '/src/features/slice-links.js';
import { copyCardLink } from '/src/features/card-links.js';
import { openForCard as buildCard } from '/src/features/build.js';
import { frozenRowsHeight } from '/src/features/freeze-rows.js';
import { toggleSliceMenu } from '/src/ui/navigation.js';

let _state = null;
let _dom = null;
let _isMapEditable = null;
let _pushUndo = null;
let _addStory = null;
let _deleteColumn = null;
let _deleteStory = null;
let _deleteSlice = null;
let _saveToStorage = null;
let _renderAndSave = null;
let _scrollElementIntoView = null;
let _addColumn = null;
let _addSlice = null;
let _materializePhantomColumn = null;
let _handleColumnSelection = null;
let _startEditingPartial = null;
let _stopEditingPartial = null;
let _deletePartialMap = null;
let _restorePartialMap = null;
let _openExpandModal = null;
let _logEvent = null;
let _logTextEdit = null;
let _refilterCard = null;
let _initSortable = null;

export const PHANTOM_BUFFER = 3;

export const init = ({ state, isMapEditable, pushUndo, addStory, deleteColumn, deleteStory, deleteSlice, saveToStorage, renderAndSave, scrollElementIntoView, addColumn, addSlice, materializePhantomColumn, handleColumnSelection, startEditingPartial, stopEditingPartial, deletePartialMap, restorePartialMap, openExpandModal, logEvent, logTextEdit, refilterCard, initSortable }) => {
    _state = state;
    _dom = {
        storyMap: document.getElementById('storyMap'),
        legendPanel: document.getElementById('legendPanel'),
        legendToggle: document.getElementById('legendToggle'),
        legendEntries: document.getElementById('legendEntries'),
        legendAddBtn: document.getElementById('legendAddBtn'),
        legendBody: document.getElementById('legendBody'),
        controlsRight: document.getElementById('controlsRight'),
        partialsPanel: document.getElementById('partialsPanel'),
        partialsToggle: document.getElementById('partialsToggle'),
        partialsList: document.getElementById('partialsList'),
    };
    _isMapEditable = isMapEditable;
    _pushUndo = pushUndo;
    _addStory = addStory;
    _deleteColumn = deleteColumn;
    _deleteStory = deleteStory;
    _deleteSlice = deleteSlice;
    _saveToStorage = saveToStorage;
    _renderAndSave = renderAndSave;
    _scrollElementIntoView = scrollElementIntoView;
    _addColumn = addColumn;
    _addSlice = addSlice;
    _materializePhantomColumn = materializePhantomColumn;
    _handleColumnSelection = handleColumnSelection;
    _startEditingPartial = startEditingPartial;
    _stopEditingPartial = stopEditingPartial;
    _deletePartialMap = deletePartialMap;
    _restorePartialMap = restorePartialMap;
    _openExpandModal = openExpandModal;
    _logEvent = logEvent;
    _logTextEdit = logTextEdit;
    _refilterCard = refilterCard;
    _initSortable = initSortable;
};

const _getEditingPartialColIds = () => {
    if (!partialMapEditState.activeId) return null;
    return partialMapEditState.editingColIds.size > 0 ? partialMapEditState.editingColIds : null;
};

// Collect all unique tags used across the entire map
// A colour swatch shows the first letter of the legend name for its colour, such as Q for Questions,
// and names the legend entry in its tooltip, so it's easier to pick the right colour for a card
export const markLegendSwatch = (swatch, name, hex) => {
    const label = _state?.legend?.find(e => e.color?.toLowerCase() === hex.toLowerCase() && e.label?.trim())?.label.trim();
    swatch.dataset.legendName = name;
    swatch.dataset.legendColor = hex;
    swatch.textContent = label ? [...label][0].toUpperCase() : '';
    swatch.title = label ? `${label} (${name})` : name;
    if (swatch.hasAttribute('aria-label')) swatch.setAttribute('aria-label', swatch.title);
    swatch.classList.toggle('swatch-initial', !!label);
};

// Card menus are built when the story map is drawn, so a renamed legend entry updates the swatches already there
const refreshLegendSwatches = () => {
    document.querySelectorAll('[data-legend-color]').forEach(s => markLegendSwatch(s, s.dataset.legendName, s.dataset.legendColor));
};

export const getAllTagsInMap = () => {
    const tags = new Set();
    _state.columns.forEach(c => (c.tags || []).forEach(t => tags.add(t)));
    Object.values(_state.users || {}).forEach(cards => {
        cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
    });
    Object.values(_state.activities || {}).forEach(cards => {
        cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
    });
    _state.slices.forEach(slice => {
        Object.values(slice.cards || {}).forEach(cards => {
            cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
        });
    });
    (_state.partialMaps || []).forEach(pm => {
        (pm.columns || []).forEach(c => (c.tags || []).forEach(t => tags.add(t)));
        Object.values(pm.users || {}).forEach(cards => {
            cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
        });
        Object.values(pm.activities || {}).forEach(cards => {
            cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
        });
        Object.values(pm.cards || {}).forEach(sliceCards => {
            Object.values(sliceCards).forEach(cards => {
                cards.forEach(s => (s.tags || []).forEach(t => tags.add(t)));
            });
        });
    });
    return [...tags].sort((a, b) => a.localeCompare(b));
};

export const createDeleteBtn = (onConfirm, message) => {
    const btn = el('button', 'btn-delete', { html: '&#128465;', title: 'Delete', ariaLabel: 'Delete' });
    btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (await showConfirm(message)) onConfirm();
    });
    return btn;
};

// Actions for a slice, shared by its ☰ menu and the gutter's right-click menu. Copying a link
// works in locked maps; the rest change the map, so they're editOnly.
export const getSliceActions = (slice, anchor) => {
    const actions = [
        { key: 'details', label: 'Edit details', editOnly: true, run: () => openSliceDetails(slice, anchor) },
        { key: 'link', label: 'Copy link to slice', run: () => copySliceLink(slice) }
    ];
    const isOnlySlice = _state.slices.length === 1;
    if (slice.collapsed) {
        actions.push({ key: 'reopen', label: 'Reopen', editOnly: true, separator: true, run: () => toggleSliceCollapsed(slice.id, false) });
    } else if (!isOnlySlice) {
        actions.push(
            { key: 'complete', label: 'Mark Complete', editOnly: true, separator: true, run: () => markSliceComplete(slice) },
            { key: 'close', label: 'Close', editOnly: true, run: () => toggleSliceCollapsed(slice.id, true, 'closed') }
        );
    }
    if (!isOnlySlice) {
        actions.push({
            key: 'delete', label: 'Delete', editOnly: true, destructive: true,
            run: async () => {
                if (await showConfirm(`Delete "${slice.name || 'this slice'}" and all its cards?`)) _deleteSlice(slice.id);
            }
        });
    }
    return actions;
};

// Slice ☰ button. It opens the same menu as right-clicking the slice gutter.
export const createSliceMenu = (slice) => {
    const container = el('div', 'slice-menu');
    const btn = el('button', 'btn-slice-menu', { text: '☰', title: 'Slice options', ariaLabel: 'Slice options menu' });
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSliceMenu(slice.id, btn);
    });
    container.appendChild(btn);
    return container;
};

// Swap just one slice container instead of a full rebuild
const rerenderSlice = (sliceId) => {
    const index = _state.slices.findIndex(s => s.id === sliceId);
    const oldContainer = _dom.storyMap.querySelector(`.slice-container[data-slice-id="${sliceId}"]`);
    if (index === -1 || !oldContainer) return false;
    oldContainer.replaceWith(createSliceContainer(_state.slices[index], index));
    if (_initSortable) _initSortable();
    return true;
};

// Run a change that re-renders a slice, keeping the top of the slice where it was on screen.
// Otherwise the browser can keep a slice further down in place instead, which scrolls the
// changed slice up under the frozen rows. A slice that folds into a banner also comes down into
// view, in case its top was above the screen or under the frozen rows. Only the map area scrolls,
// and only up and down: scrollIntoView would also move the page sideways on phones.
const keepSliceInPlace = (sliceId, change) => {
    const container = () => _dom.storyMap.querySelector(`.slice-container[data-slice-id="${CSS.escape(sliceId)}"]`);
    const wrapper = _dom.storyMap.closest('.story-map-wrapper');
    const before = container()?.getBoundingClientRect().top;
    change();
    const after = container()?.getBoundingClientRect().top;
    if (!wrapper || before == null || after == null) return;
    wrapper.scrollTop += after - before;
    if (container().classList.contains('slice-collapsed')) {
        const visibleTop = wrapper.getBoundingClientRect().top + frozenRowsHeight();
        const top = container().getBoundingClientRect().top;
        if (top < visibleTop) wrapper.scrollTop -= visibleTop - top;
    }
};

// Toggle slice collapsed state
const toggleSliceCollapsed = (sliceId, collapsed, reason) => {
    const slice = _state.slices.find(s => s.id === sliceId);
    if (!slice) return;

    const wasComplete = sliceClosedLabel(slice) === 'Complete';
    slice.collapsed = collapsed;
    if (collapsed && reason) slice.closedReason = reason;
    else delete slice.closedReason;
    const isComplete = sliceClosedLabel(slice) === 'Complete';
    _peekedSlices.delete(sliceId);
    // Partials a peek expanded stay expanded, so the cards in them stay in view
    _peekExpandedPartials.delete(sliceId);

    // A slice marked complete is drawn in the complete area, below the other slices, so the whole
    // map is drawn again and the view stays on the open slices
    if (isComplete && !wasComplete) {
        _renderAndSave();
        return;
    }
    // A complete slice that is opened again is drawn back in its own place, and the view goes with it
    keepSliceInPlace(sliceId, () => {
        if (wasComplete !== isComplete || !rerenderSlice(sliceId)) _renderAndSave();
        else _saveToStorage();
    });
};

// Cards in a slice with a status other than Done, and the list each one sits in, so they can be
// moved. Cards with no status are left alone, since some teams don't track status.
const isUnfinished = (card) => !!STATUS_OPTIONS[card.status] && card.status !== 'done';

// The partial maps placed in the map, once each. A partial can be placed more than once but
// stores its cards once, and while one is being edited its columns sit in the map itself, so it's
// left out.
const placedPartials = () => {
    const seen = new Set();
    return _state.columns.flatMap(col => {
        if (!col.partialMapId || col._editingHidden || seen.has(col.partialMapId)) return [];
        if (col.partialMapId === partialMapEditState.activeId) return [];
        seen.add(col.partialMapId);
        const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
        return pm ? [pm] : [];
    });
};

// Every list of cards in a slice, once each: its own columns, then the columns of each partial
const sliceCardLists = (slice) => [
    ..._state.columns
        .filter(col => !col.partialMapId && !col._editingHidden)
        .map(col => ({ cards: slice.cards[col.id] || [], colId: col.id })),
    ...placedPartials().flatMap(pm => pm.columns.map(pmCol => ({ cards: pm.cards[slice.id]?.[pmCol.id] || [], colId: pmCol.id, pm }))),
];

const cardsInSlice = (slice) => sliceCardLists(slice).flatMap(l => l.cards);

const unfinishedSliceCards = (slice) => sliceCardLists(slice).flatMap(({ cards, colId, pm }) =>
    cards.filter(isUnfinished).map(card => ({ card, colId, pm })));

// Move cards to the top of the same columns in another slice, keeping their order
const moveCardsToSlice = (items, from, to) => {
    const lists = new Map();
    items.forEach(({ card, colId, pm }) => {
        const key = `${pm?.id || ''}:${colId}`;
        if (!lists.has(key)) lists.set(key, { colId, pm, cards: [] });
        lists.get(key).cards.push(card);
    });
    lists.forEach(({ colId, pm, cards }) => {
        const moving = new Set(cards);
        if (pm) {
            pm.cards[from.id][colId] = pm.cards[from.id][colId].filter(c => !moving.has(c));
            pm.cards[to.id] ??= {};
            pm.cards[to.id][colId] = [...cards, ...(pm.cards[to.id][colId] || [])];
        } else {
            from.cards[colId] = from.cards[colId].filter(c => !moving.has(c));
            to.cards[colId] = [...cards, ...(to.cards[colId] || [])];
        }
    });
};

// Mark a slice complete. When some cards aren't done, offer to move them to the next open slice,
// or to a new one after it, the way unfinished work usually carries into the next release.
const markSliceComplete = async (slice) => {
    const unfinished = unfinishedSliceCards(slice);
    if (unfinished.length === 0) {
        toggleSliceCollapsed(slice.id, true, 'complete');
        return;
    }
    const index = _state.slices.indexOf(slice);
    const target = _state.slices.slice(index + 1).find(s => !s.collapsed);
    const name = slice.name ? `"${slice.name}"` : 'this slice';
    const cards = unfinished.length === 1 ? '1 card' : `${unfinished.length} cards`;
    const destination = !target ? 'a new slice after it'
        : target.name ? `the top of "${target.name}"` : 'the top of the next slice';
    const choice = await showChoice(
        `${cards} in ${name} ${unfinished.length === 1 ? "isn't" : "aren't"} done. Move ${unfinished.length === 1 ? 'it' : 'them'} to ${destination}, then mark ${name} complete?`,
        { ok: 'Move and complete', alt: 'Complete anyway' },
    );
    if (choice === 'alt') toggleSliceCollapsed(slice.id, true, 'complete');
    if (choice !== 'ok') return;

    _pushUndo();
    let to = target;
    if (!to) {
        to = createSlice(slice.name ? `Carried over from ${slice.name}` : 'Carried over');
        _state.slices.splice(index + 1, 0, to);
    }
    moveCardsToSlice(unfinished, slice, to);
    slice.collapsed = true;
    slice.closedReason = 'complete';
    _peekedSlices.delete(slice.id);
    _logEvent?.(`Marked slice${quoted(slice.name)} complete and moved ${cards} to${quoted(to.name) || ' a new slice'}`, [slice.id, to.id]);
    _renderAndSave();
};

// Complete or Closed for a slice that has been closed, null for one that's open
export const sliceClosedLabel = (slice) => slice.collapsed ? (slice.closedReason === 'closed' ? 'Closed' : 'Complete') : null;

export const createExpandButton = (item, { readOnly = false } = {}) => {
    const btn = el('button', 'btn-expand', { title: 'Expand card', ariaLabel: 'Expand card', html: '⤢' });
    btn.tabIndex = -1;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (_openExpandModal) _openExpandModal(item, { readOnly });
    });
    return btn;
};

// Points field that only accepts numbers. Shared by the card menu and the expanded card;
// onChange runs after the item is updated.
export const createPointsInput = (item, onChange, className = 'points-input') => {
    const input = el('input', className);
    input.type = 'text';
    input.inputMode = 'decimal';
    input.placeholder = '–';
    input.value = item.points != null ? item.points : '';
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
        // Enter means done: leaving the box fires change, which saves the points
        if (e.key === 'Enter') { e.preventDefault(); input.blur(); return; }
        // Allow navigation, delete, backspace, tab, decimal point
        if (['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        if (e.key === '.' && !e.target.value.includes('.')) return;
        if (e.key >= '0' && e.key <= '9') return;
        e.preventDefault();
    });
    input.addEventListener('change', (e) => {
        e.stopPropagation();
        const val = e.target.value.trim() === '' ? null : parseFloat(e.target.value);
        if (val !== null && isNaN(val)) { e.target.value = item.points ?? ''; return; }
        _pushUndo();
        item.points = val;
        _logEvent?.(`Changed card points${quoted(item.name)}`, [item.id]);
        onChange();
    });
    return input;
};

// Tag pills with remove buttons, plus an input that suggests tags already used in the map.
// Shared by the card menu and the expanded card; onChange runs after each add or remove.
export const createTagEditor = (item, onChange, { inputClass = 'tag-input' } = {}) => {
    const list = el('div', 'tags-list');
    const renderTagPills = () => {
        list.innerHTML = '';
        (item.tags || []).forEach(tag => {
            const pill = el('span', 'tag-pill');
            pill.appendChild(el('span', null, { text: tag }));
            const removeBtn = el('button', 'tag-remove', { text: '×', title: 'Remove tag' });
            removeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                _pushUndo();
                item.tags = item.tags.filter(t => t !== tag);
                _logEvent?.(`Removed card tag${quoted(item.name)}`, [item.id]);
                renderTagPills();
                onChange();
            });
            pill.appendChild(removeBtn);
            list.appendChild(pill);
        });
    };
    renderTagPills();

    const inputWrapper = el('div', 'tag-input-wrapper');
    const input = el('input', inputClass);
    input.type = 'text';
    input.placeholder = 'Add tag...';
    // Tags are lowercased; stop mobile keyboards capitalising or correcting them as you type
    input.autocapitalize = 'off';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('enterkeyhint', 'done');
    input.addEventListener('click', (e) => e.stopPropagation());
    const autocomplete = el('div', 'tag-autocomplete');

    const addTag = (tagText) => {
        const trimmed = tagText.trim().toLowerCase();
        if (!trimmed) return;
        if (!item.tags) item.tags = [];
        if (item.tags.includes(trimmed)) return;
        _pushUndo();
        item.tags.push(trimmed);
        _logEvent?.(`Added card tag${quoted(item.name)}`, [item.id]);
        input.value = '';
        autocomplete.classList.remove('visible');
        renderTagPills();
        onChange();
    };

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            addTag(input.value);
        }
    });

    // Some mobile keyboards have no Enter key, so also add the typed tag when leaving the field.
    // Wait a moment first: tapping a suggestion blurs the input before its click, and the click
    // clears the input, so the half-typed text isn't added as well.
    input.addEventListener('blur', () => {
        setTimeout(() => {
            if (document.activeElement === input) return;
            addTag(input.value);
            autocomplete.classList.remove('visible');
        }, 200);
    });

    input.addEventListener('input', () => {
        const val = input.value.trim().toLowerCase();
        autocomplete.innerHTML = '';
        if (!val) { autocomplete.classList.remove('visible'); return; }
        const existing = getAllTagsInMap().filter(t => t.includes(val) && !(item.tags || []).includes(t));
        if (existing.length === 0) { autocomplete.classList.remove('visible'); return; }
        existing.slice(0, 6).forEach(tag => {
            const suggestion = el('button', 'tag-suggestion', { text: tag });
            // Keep focus in the input so picking a suggestion doesn't count as leaving the field
            suggestion.addEventListener('mousedown', (e) => e.preventDefault());
            suggestion.addEventListener('click', (e) => {
                e.stopPropagation();
                addTag(tag);
            });
            autocomplete.appendChild(suggestion);
        });
        autocomplete.classList.add('visible');
    });

    inputWrapper.append(input, autocomplete);
    return { list, inputWrapper };
};

// Patch the card on the map for an item changed outside its own menu, e.g. from the expanded card
export const patchCardForItem = (item) => {
    const card = [..._dom.storyMap.querySelectorAll(`.story-card[data-story-id="${CSS.escape(item.id)}"]`)]
        .find(c => !c.closest('.partial-map-preview-col'));
    if (!card) return;
    patchCard(card, item);
    patchSliceMetrics(card.dataset.sliceId);
};

export const createOptionsMenu = (item, colors, onDelete, deleteMessage, onColorChange, onUrlChange, onStatusChange = null, onHide = null, onDeleteColumn = null, onCopyLink = null, onBuild = null) => {
    const container = el('div', 'card-options');

    const btn = el('button', 'btn-options', { text: '...', title: 'Options', ariaLabel: 'Options menu', ariaHasPopup: 'true', ariaExpanded: 'false' });
    // Tab moves from card to card, so the card's buttons stay out of the way; the right-click
    // menu has the same options
    btn.tabIndex = -1;
    const menu = el('div', 'options-menu');

    // The menu is filled the first time it opens. A filled menu is about 40 elements, and built for
    // every card it made up three quarters of the page on a big story map.
    let pointsInput;
    let filled = false;
    const fillMenu = () => {
        if (filled) return;
        filled = true;

        // Color option
        const colorOption = el('div', 'options-item options-color');
        colorOption.appendChild(el('span', null, { text: 'Color' }));
        const colorSwatches = el('div', 'color-swatches');
        colorSwatches.addEventListener('click', (e) => e.stopPropagation());
        const itemColor = shownColorOf(item).toLowerCase();
        Object.entries(colors).forEach(([name, hex]) => {
            const swatch = el('button', 'color-swatch', { title: name });
            swatch.style.backgroundColor = hex;
            swatch.dataset.color = hex.toLowerCase();
            markLegendSwatch(swatch, name, hex);
            if (itemColor === hex.toLowerCase()) swatch.classList.add('selected');
            swatch.addEventListener('click', (e) => {
                e.stopPropagation();
                _logEvent?.(`Changed card color${quoted(item.name)}`, [item.id]);
                onColorChange(hex);
                menu.classList.remove('visible');
            });
            colorSwatches.appendChild(swatch);
        });
        colorOption.appendChild(colorSwatches);
        menu.appendChild(colorOption);

        // Points option
        const pointsOption = el('div', 'options-item options-points');
        pointsOption.appendChild(el('span', null, { text: 'Points' }));
        pointsInput = createPointsInput(item, () => {
            const card = container.closest('.step, .story-card');
            if (card) {
                patchCard(card, item);
                const sliceId = card.dataset.sliceId;
                if (sliceId) patchSliceMetrics(sliceId);
            }
            _saveToStorage();
        });
        pointsOption.appendChild(pointsInput);
        menu.appendChild(pointsOption);

        // Status option
        if (onStatusChange) {
            const statusOption = el('div', 'options-item options-status');
            statusOption.appendChild(el('span', null, { text: 'Status' }));
            const statusSwatches = el('div', 'status-swatches');
            statusSwatches.addEventListener('click', (e) => e.stopPropagation());

            const noneSwatch = el('button', 'status-swatch status-none', { title: 'None', text: '×' });
            noneSwatch.dataset.status = '';
            if (!item.status) noneSwatch.classList.add('selected');
            noneSwatch.addEventListener('click', (e) => {
                e.stopPropagation();
                _logEvent?.(`Changed card status${quoted(item.name)}`, [item.id]);
                onStatusChange(null);
                menu.classList.remove('visible');
            });
            statusSwatches.appendChild(noneSwatch);

            Object.entries(STATUS_OPTIONS).forEach(([key, { label, color }]) => {
                const swatch = el('button', 'status-swatch', { title: label });
                swatch.style.backgroundColor = color;
                swatch.dataset.status = key;
                if (item.status === key) swatch.classList.add('selected');
                swatch.addEventListener('click', (e) => {
                    e.stopPropagation();
                    _logEvent?.(`Changed card status${quoted(item.name)}`, [item.id]);
                    onStatusChange(key);
                    menu.classList.remove('visible');
                });
                statusSwatches.appendChild(swatch);
            });
            statusOption.appendChild(statusSwatches);
            menu.appendChild(statusOption);
        }

        // Tags option
        const tagsOption = el('div', 'options-item options-tags');
        tagsOption.appendChild(el('span', null, { text: 'Tags' }));
        tagsOption.addEventListener('click', (e) => e.stopPropagation());
        const tagEditor = createTagEditor(item, () => {
            const card = container.closest('.step, .story-card');
            if (card) patchCard(card, item);
            _saveToStorage();
        });
        tagsOption.append(tagEditor.list, tagEditor.inputWrapper);
        menu.appendChild(tagsOption);

        // URL option
        const urlOption = el('button', 'options-item', { text: item.url ? 'Edit URL...' : 'Add URL...' });
        urlOption.addEventListener('click', async (e) => {
            e.stopPropagation();
            const typed = await showPrompt('Enter URL (https:// or http://):', item.url || '');
            // An address typed without https:// gets it
            const url = typed === null ? null : withScheme(typed);
            if (url !== null) {
                if (url === '' || isValidUrl(url)) {
                    _logEvent?.(`${url ? 'Added card URL' : 'Removed card URL'}${quoted(item.name)}`, [item.id]);
                    onUrlChange(url);
                } else {
                    await showAlert('Invalid URL. Please enter a valid http:// or https:// URL.');
                }
            }
            menu.classList.remove('visible');
        });
        menu.appendChild(urlOption);

        // Copy link option (for cards, which open from a link; steps don't)
        if (onCopyLink) {
            const copyLinkOption = el('button', 'options-item', { text: 'Copy link to card' });
            copyLinkOption.addEventListener('click', (e) => {
                e.stopPropagation();
                menu.classList.remove('visible');
                onCopyLink();
            });
            menu.appendChild(copyLinkOption);
        }

        // Build with AI option (for cards in a slice): opens the Build window on this card
        if (onBuild) {
            const buildOption = el('button', 'options-item', { text: 'Build with AI' });
            buildOption.addEventListener('click', (e) => {
                e.stopPropagation();
                menu.classList.remove('visible');
                onBuild();
            });
            menu.appendChild(buildOption);
        }

        // Hide header option (for steps only)
        if (onHide) {
            const hideOption = el('button', 'options-item', { text: 'Hide Header' });
            hideOption.addEventListener('click', (e) => {
                e.stopPropagation();
                menu.classList.remove('visible');
                onHide();
            });
            menu.appendChild(hideOption);
        }

        // Delete option (step cards have Delete Column instead)
        if (onDelete) {
            const deleteOption = el('button', 'options-item options-delete', { text: 'Delete' });
            deleteOption.addEventListener('click', async (e) => {
                e.stopPropagation();
                menu.classList.remove('visible');
                if (deleteMessage) {
                    if (await showConfirm(typeof deleteMessage === 'function' ? deleteMessage() : deleteMessage)) onDelete();
                } else {
                    onDelete();
                }
            });
            menu.appendChild(deleteOption);
        }

        // Delete column option (for step cards only)
        if (onDeleteColumn) {
            const deleteColumnOption = el('button', 'options-item options-delete-column', { text: 'Delete Column' });
            deleteColumnOption.addEventListener('click', async (e) => {
                e.stopPropagation();
                menu.classList.remove('visible');
                if (await showConfirm('Delete this column and all its cards?')) {
                    onDeleteColumn();
                }
            });
            menu.appendChild(deleteColumnOption);
        }
    };

    // Swatches are marked when the menu is built, but status, colour and points changes patch the
    // card without rebuilding it, so refresh the marks from the item each time the menu opens
    const syncSelection = () => {
        const color = shownColorOf(item).toLowerCase();
        menu.querySelectorAll('.color-swatch').forEach(s => s.classList.toggle('selected', s.dataset.color === color));
        menu.querySelectorAll('.status-swatch').forEach(s => s.classList.toggle('selected', s.dataset.status === (item.status || '')));
        pointsInput.value = item.points != null ? item.points : '';
    };

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        fillMenu();
        document.querySelectorAll('.options-menu.visible').forEach(m => {
            if (m !== menu) {
                m.classList.remove('visible');
                m.closest('.step, .story-card')?.classList.remove('menu-open');
                m.parentElement?.querySelector('.btn-options')?.setAttribute('aria-expanded', 'false');
            }
        });
        const isOpen = menu.classList.toggle('visible');
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        const card = container.closest('.step, .story-card');
        if (isOpen) {
            syncSelection();
            card?.classList.add('menu-open');
            menu.classList.remove('flip-left');
            const rect = menu.getBoundingClientRect();
            if (rect.left < 0) menu.classList.add('flip-left');
        } else {
            card?.classList.remove('menu-open');
        }
    });

    container.append(btn, menu);
    return container;
};

export const createUrlIndicator = (url) => {
    if (!isValidUrl(url)) return null;
    const indicator = el('a', 'url-indicator', {
        href: url,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: url,
        html: '&#127760;' // Globe emoji
    });
    indicator.addEventListener('click', (e) => e.stopPropagation());
    return indicator;
};

// Work that measures the page after a render, done for every card in one go on the next frame.
// Each job has up to three parts, and each part runs for all the jobs before the next part starts:
// prepare (change the page), measure (read sizes), apply (change the page with what was measured).
// Done card by card, each read after a change makes the browser lay the whole story map out again,
// which took most of a minute on a story map of 1,700 cards.
const layoutJobs = [];
const queueLayoutJob = (job) => {
    if (layoutJobs.push(job) > 1) return;
    requestAnimationFrame(() => {
        const jobs = layoutJobs.splice(0);
        jobs.forEach(j => j.prepare?.());
        const measured = jobs.map(j => j.measure());
        jobs.forEach((j, i) => j.apply(measured[i]));
    });
};

export const createTextarea = (className, placeholder, value, onChange, onTextEdit) => {
    const isCardText = className === 'step-text' || className === 'story-text';
    const initialRows = isCardText ? (value && value.length > 20 ? 2 : 1) : 2;
    const textarea = el('textarea', className, { placeholder, value, rows: initialRows });

    // Push undo when user starts editing
    textarea.addEventListener('focus', () => _pushUndo());

    if (isCardText) {
        textarea.maxLength = TITLE_MAX_LENGTH;

        textarea.addEventListener('keydown', (e) => {
            if (textarea.value.length >= TITLE_MAX_LENGTH
                && !e.ctrlKey && !e.metaKey && !e.altKey
                && e.key.length === 1) {
                textarea.classList.add('limit-hit');
                setTimeout(() => textarea.classList.remove('limit-hit'), 400);
            }
        });

        // One row or two, by how many lines the title takes. The line height is often a fraction
        // of a pixel (16.8px at tablet widths) while the measured height is a whole number (17),
        // so the two are compared by rounding. Rounding the line height down first made one line
        // look like more than one, and the title then sat in the top half of a two-row box.
        const oneRow = () => { textarea.rows = 1; };
        // Null when there is nothing to measure, because the map is not showing
        const rowsNeeded = () => {
            if (!textarea.scrollHeight) return null;
            const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 18;
            return Math.round(textarea.scrollHeight / lineHeight);
        };
        const setRows = (neededRows) => {
            if (neededRows !== null) {
                textarea.rows = Math.min(Math.max(neededRows, 1), 2);
                return;
            }
            // Keep the guess, and have the card drawn and measured again by the next redraw
            textarea.rows = initialRows;
            unsettle(textarea);
        };
        const autoResize = () => {
            oneRow();
            setRows(rowsNeeded());
        };

        textarea.addEventListener('input', (e) => {
            onChange(e.target.value);
            onTextEdit?.();
            autoResize();
            _saveToStorage();
        });

        queueLayoutJob({ prepare: oneRow, measure: rowsNeeded, apply: setRows });
    } else {
        textarea.addEventListener('input', (e) => {
            onChange(e.target.value);
            onTextEdit?.();
            _saveToStorage();
        });
    }

    return textarea;
};

const createColumnPlaceholder = (column) => {
    const placeholder = el('div', 'step-placeholder', { dataColumnId: column.id });

    placeholder.addEventListener('click', () => {
        column.hidden = false;
        column.color = null;
        _renderAndSave();
    });

    return placeholder;
};

export const createPhantomStep = (phantomIndex) => {
    const phantom = leaf(el('div', 'step-placeholder phantom-step'), `phantom-step:${phantomIndex}`);
    phantom.addEventListener('click', () => {
        const col = _materializePhantomColumn(phantomIndex);
        if (col) {
            requestAnimationFrame(() => {
                const newStep = _dom.storyMap.querySelector(`[data-column-id="${col.id}"]`);
                if (newStep) {
                    _scrollElementIntoView(newStep);
                    newStep.querySelector('.step-text')?.focus();
                }
            });
        }
    });
    return phantom;
};

export const createPhantomStoryColumn = (phantomIndex, slice, insertIndex, rowTypeKey = null) => {
    // What the handler uses, the slice and the row, is fixed by the row this sits in
    const phantom = leaf(el('div', 'story-column phantom-column empty-backbone-column'), `phantom:${phantomIndex}`);
    phantom.addEventListener('click', () => {
        const col = _materializePhantomColumn(phantomIndex);
        if (col) {
            if (rowTypeKey) {
                _addStory(col.id, null, rowTypeKey);
            } else if (slice) {
                _addStory(col.id, slice.id);
            }
        }
    });
    return phantom;
};

// Update a card's visual properties in-place (color, status, points, tags, url)
export const patchCard = (card, item) => {
    card.style.backgroundColor = item.color || '';

    card.querySelector('.card-indicators')?.remove();
    card.appendChild(buildIndicators(item, card));
    // The card shows the item as it now is, so a redraw can keep it
    resign(card);

    if (_refilterCard) _refilterCard(card, item);
};

// Update slice metrics (progress bar, points) in-place
const patchSliceMetrics = (sliceId) => {
    if (!sliceId) return;
    const sliceLabel = _dom.storyMap.querySelector(`.slice-label-container[data-slice-id="${sliceId}"]`);
    if (!sliceLabel) return;
    const slice = _state.slices.find(s => s.id === sliceId);
    if (!slice) return;

    const oldMetrics = sliceLabel.querySelector('.slice-metrics');
    if (oldMetrics) oldMetrics.remove();

    const progress = getSliceProgress(slice);
    const points = getSlicePoints(slice);
    if (progress.total > 0 || points.hasAny) {
        const metricsContainer = el('div', 'slice-metrics');

        if (progress.total > 0) {
            const progressContainer = el('div', 'slice-progress', { title: `${progress.done} of ${progress.total} tasks done` });
            const progressTrack = el('div', 'slice-progress-track');
            const progressBar = el('div', 'slice-progress-bar');
            progressBar.style.width = `${progress.percent}%`;
            progressTrack.appendChild(progressBar);
            progressContainer.appendChild(progressTrack);
            progressContainer.appendChild(el('span', 'slice-progress-text', { text: `${progress.percent}%` }));
            metricsContainer.appendChild(progressContainer);
        }

        if (points.hasAny) {
            metricsContainer.appendChild(el('span', 'slice-points-text', {
                text: `${points.total} ${points.total === 1 ? 'pt' : 'pts'}`
            }));
        }

        const above = sliceLabel.querySelector('.slice-info') || sliceLabel.querySelector('.slice-label');
        if (above) above.after(metricsContainer);
        else sliceLabel.appendChild(metricsContainer);
    }
};

const buildIndicators = (item, card) => {
    // The tags the pointer was on are about to be replaced, and can no longer say it has left
    card?.classList.remove('tags-hover');
    const wrap = el('div', 'card-indicators');
    const urlIndicator = createUrlIndicator(item.url);
    if (urlIndicator) wrap.appendChild(urlIndicator);
    if (item.tags?.length > 0) wrap.appendChild(buildCardTags(item.tags, card));
    if (item.status && STATUS_OPTIONS[item.status]) {
        const dot = el('div', 'status-indicator', { title: STATUS_OPTIONS[item.status].label });
        dot.style.backgroundColor = STATUS_OPTIONS[item.status].color;
        wrap.appendChild(dot);
    }
    if (item.points != null && item.points > 0) {
        wrap.appendChild(el('span', 'points-badge', { text: String(item.points), title: `${item.points} points` }));
    }
    return wrap;
};

// The tags popover opens above its card. Where the frozen rows or the top of the map area would
// cover it there, it opens below the card.
const placeTagsPopover = (popover) => {
    popover.classList.remove('below');
    const box = popover.getBoundingClientRect();
    if (!box.height) return;
    const mapArea = document.getElementById('storyMapWrapper')?.getBoundingClientRect().top ?? 0;
    // Rows that aren't frozen sit under the popover, so only frozen ones count
    const topRows = popover.closest('.freeze-on')?.querySelector('.map-top')?.getBoundingClientRect().bottom ?? 0;
    popover.classList.toggle('below', box.top < Math.max(mapArea, topRows));
};

const toggleTagsPopover = (popover) => {
    popover.style.display = popover.style.display === 'flex' ? 'none' : 'flex';
    popover.closest('.card-tags-row')?.classList.toggle('tags-open', popover.style.display === 'flex');
    placeTagsPopover(popover);
};

// While the pointer is on the tags that open the popover, the tags row and its card are marked, so
// the popover sits above the cards around it and the card buttons stay out of its way. The
// stylesheet reads these classes. It used :has() for this, and with :has() inside the map the
// browser restyles every element in the map whenever anything in it changes.
const watchTagsHover = (trigger, popover, tagsRow, card) => {
    trigger.addEventListener('mouseenter', () => {
        placeTagsPopover(popover);
        tagsRow.classList.add('tags-hover');
        card?.classList.add('tags-hover');
    });
    trigger.addEventListener('mouseleave', () => {
        tagsRow.classList.remove('tags-hover');
        card?.classList.remove('tags-hover');
    });
};

const buildCardTags = (tags, card) => {
    const tagsRow = el('div', 'card-tags-row');
    const maxVisible = tags.length <= 2 ? 2 : 1;
    tags.slice(0, maxVisible).forEach(tag => {
        tagsRow.appendChild(el('span', 'card-tag-badge', { text: tag }));
    });
    if (tags.length > maxVisible) {
        const overflowCount = tags.length - maxVisible;
        const overflow = el('span', 'card-tag-overflow', { text: `+${overflowCount}` });

        // Popover showing all tags on hover
        const popover = el('div', 'card-tags-popover');
        tags.forEach(tag => {
            popover.appendChild(el('span', 'card-tags-popover-pill', { text: tag }));
        });
        overflow.appendChild(popover);

        // Click toggles the tags popover
        overflow.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleTagsPopover(popover);
        });
        watchTagsHover(overflow, popover, tagsRow, card);
        tagsRow.appendChild(overflow);
    } else {
        // When all tags are visible, check if any are truncated and add popover
        const badges = [...tagsRow.querySelectorAll('.card-tag-badge')];
        // Null when there is nothing to measure, because the map is not showing
        const anyCutOff = () => tagsRow.offsetParent ? badges.some(b => b.scrollWidth > b.clientWidth) : null;
        queueLayoutJob({ measure: anyCutOff, apply: (cutOff) => {
            // Have the card drawn and measured again by the next redraw
            if (cutOff === null && tagsRow.isConnected) unsettle(tagsRow);
            if (!cutOff) return;
            const anchor = el('span', 'card-tag-overflow card-tags-anchor');
            anchor.style.padding = '0';
            anchor.style.background = 'none';
            const popover = el('div', 'card-tags-popover');
            tags.forEach(tag => {
                popover.appendChild(el('span', 'card-tags-popover-pill', { text: tag }));
            });
            anchor.appendChild(popover);
            anchor.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleTagsPopover(popover);
            });
            watchTagsHover(anchor, popover, tagsRow, card);
            tagsRow.appendChild(anchor);
            // Make badges also act as click triggers
            badges.forEach(b => {
                b.style.cursor = 'pointer';
                b.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleTagsPopover(popover);
                });
            });
        } });
    }
    return tagsRow;
};

// =============================================================================
// Partial Map Reference Blocks (collapsed view)
// =============================================================================

export const createPartialMapRef = (refColumn, partialMap) => {
    const ref = el('div', 'step partial-map-ref', { dataColumnId: refColumn.id });

    const badge = el('span', 'partial-map-ref-badge', { text: 'Partial' });
    ref.appendChild(badge);

    const icon = el('span', 'partial-map-ref-icon');
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none"><rect x="3" y="3" width="7" height="7" rx="1" fill="#fef08a" stroke="#d4aa00" stroke-width="1"/><rect x="14" y="3" width="7" height="7" rx="1" fill="#fecdd3" stroke="#e88a9a" stroke-width="1"/><rect x="3" y="14" width="7" height="7" rx="1" fill="#a5f3fc" stroke="#67c5d6" stroke-width="1"/><rect x="14" y="14" width="7" height="7" rx="1" fill="#14b8a6" stroke="#0d9488" stroke-width="1"/></svg>';
    ref.appendChild(icon);

    const name = el('span', 'partial-map-ref-name', { text: partialMap.name });
    ref.appendChild(name);

    const cols = partialMap.columns;
    const stepCount = cols.length;
    const meta = el('span', 'partial-map-ref-meta', {
        text: `${stepCount} step${stepCount !== 1 ? 's' : ''}`
    });
    ref.appendChild(meta);

    if (cols.length > 0) {
        const range = el('span', 'partial-map-ref-range', {
            text: `${cols[0].name || '...'} → ${cols[cols.length - 1].name || '...'}`
        });
        ref.appendChild(range);
    }

    return ref;
};

export const createPartialMapRefCell = (refColumn) => {
    return el('div', 'story-column partial-map-ref-cell', {
        dataColumnId: refColumn.id
    });
};

export const createPreviewStoryColumn = (pmCol, cards, sliceId, rowTypeKey = null) => {
    const columnEl = el('div', 'story-column partial-map-preview-col', {
        dataColumnId: pmCol.id,
        dataSliceId: sliceId
    });
    if (rowTypeKey === 'users' && (cards || []).length > 1) columnEl.classList.add('user-chips');

    (cards || []).forEach(story => {
        const cardAttrs = {
            dataStoryId: story.id,
            dataColumnId: pmCol.id,
        };
        if (rowTypeKey) {
            cardAttrs['data-row-type'] = rowTypeKey;
        } else if (sliceId) {
            cardAttrs.dataSliceId = sliceId;
        }
        const card = el('div', 'story-card', cardAttrs);
        if (story.color) card.style.backgroundColor = story.color;
        if (story.details) card.classList.add('has-details');

        const nameSpan = el('span', 'story-text-preview', { text: story.name || '' });
        card.appendChild(nameSpan);

        if (story.details) {
            card.appendChild(createExpandButton(story, { readOnly: true }));
        }

        card.appendChild(buildIndicators(story, card));

        columnEl.appendChild(card);
    });

    return columnEl;
};

export const createColumnCard = (column) => {
    if (column.hidden) {
        return createColumnPlaceholder(column);
    }

    // Partial blank columns: show as a clickable placeholder in steps row,
    // but the column is not hidden so backbone/slice rows still show add buttons
    if (column._partialBlank) {
        const placeholder = el('div', 'step-placeholder', { dataColumnId: column.id });
        placeholder.classList.add('partial-map-editing');
        placeholder.addEventListener('click', () => {
            delete column._partialBlank;
            _renderAndSave();
            requestAnimationFrame(() => {
                const step = _dom.storyMap.querySelector(`.step[data-column-id="${column.id}"]`);
                if (step) step.querySelector('.step-text')?.focus();
            });
        });
        return placeholder;
    }

    const kept = standIn('step', column, 'step');
    if (kept) return kept;

    const card = signed(el('div', 'step', { dataColumnId: column.id }), 'step', column, 'step');
    if (column.color) card.style.backgroundColor = column.color;

    const dragHandle = el('div', 'step-drag-handle', { html: '↔', title: 'Drag to move entire column' });
    card.appendChild(dragHandle);

    const textarea = createTextarea('step-text', 'Step...', column.name,
        (val) => { column.name = val; resign(card); },
        () => _logTextEdit?.('step name', column.id, column.name));

    const optionsMenu = createOptionsMenu(
        column,
        CARD_COLORS,
        null, // onDelete - steps are removed with Delete Column
        null,
        (color) => {
            _pushUndo();
            column.color = ownColor(color, 'step');
            patchCard(card, column);
            _saveToStorage();
        },
        (url) => {
            _pushUndo();
            column.url = url || null;
            patchCard(card, column);
            _saveToStorage();
        },
        (status) => {
            _pushUndo();
            column.status = status;
            patchCard(card, column);
            _saveToStorage();
        },
        null, // onHide - not used for step cards
        () => _deleteColumn(column.id)
    );

    card.append(textarea, optionsMenu, buildIndicators(column, card));

    // Column selection on background click
    card.addEventListener('mousedown', (e) => {
        if (e.shiftKey && !e.target.closest('textarea, button, a, .options-menu')) e.preventDefault();
    });
    card.addEventListener('click', (e) => {
        if (e.target.closest('textarea, button, a, .options-menu')) return;
        if (_handleColumnSelection) _handleColumnSelection(column.id, e.shiftKey, { type: 'step' });
    });

    return card;
};

export const createStoryCard = (story, columnId, sliceId, isBackboneRow = false, rowType = null, rowTypeKey = null) => {
    // Everything but the card itself that decides how it is built. A card drawn for another place
    // is drawn again (see keep.js).
    const place = `card|${columnId}|${sliceId}|${isBackboneRow}|${rowType}|${rowTypeKey}`;
    const kept = standIn('card', story, place);
    if (kept) return kept;

    const attrs = {
        dataStoryId: story.id,
        dataColumnId: columnId,
    };
    if (rowTypeKey) {
        attrs['data-row-type'] = rowTypeKey;
    } else {
        attrs.dataSliceId = sliceId;
    }
    const card = signed(el('div', 'story-card', attrs), 'card', story, place);
    if (story.color) card.style.backgroundColor = story.color;
    if (story.details) card.classList.add('has-details');

    let placeholderText = 'Task...';
    if (rowType === 'Users') {
        placeholderText = 'e.g. admin, customer, client';
    } else if (rowType === 'Activities') {
        placeholderText = 'Activity...';
    } else if (isBackboneRow) {
        placeholderText = 'Step...';
    }
    const textarea = createTextarea('story-text', placeholderText, story.name,
        (val) => { story.name = val; resign(card); },
        () => _logTextEdit?.('card name', story.id, story.name));

    const onDelete = () => _deleteStory(columnId, sliceId, story.id, rowTypeKey);
    // Worked out when asked for, since the title can change while the card stays
    const deleteMessage = () => isBackboneRow
        ? `Delete "${story.name || 'this card'}"?`
        : `Delete "${story.name || 'this task'}"?`;

    const optionsMenu = createOptionsMenu(
        story,
        CARD_COLORS,
        onDelete,
        deleteMessage,
        (color) => {
            _pushUndo();
            story.color = ownColor(color, rowOf(story));
            patchCard(card, story);
            _saveToStorage();
        },
        (url) => {
            _pushUndo();
            story.url = url || null;
            patchCard(card, story);
            _saveToStorage();
        },
        (status) => {
            _pushUndo();
            story.status = status;
            patchCard(card, story);
            if (sliceId) patchSliceMetrics(sliceId);
            _saveToStorage();
        },
        null, // onHide - not used
        isBackboneRow ? () => _deleteColumn(columnId) : null,
        () => copyCardLink(story),
        isBackboneRow ? null : () => buildCard(story.id)
    );

    card.append(textarea, createExpandButton(story), optionsMenu, buildIndicators(story, card));

    // Column selection on story card background click
    card.addEventListener('mousedown', (e) => {
        if (e.shiftKey && !e.target.closest('textarea, button, a, .options-menu')) e.preventDefault();
    });
    card.addEventListener('click', (e) => {
        if (e.target.closest('textarea, button, a, .options-menu')) return;
        if (_handleColumnSelection) _handleColumnSelection(columnId, e.shiftKey, { type: 'story', storyId: story.id, sliceId, rowType: rowTypeKey });
    });

    return card;
};

export const createStoryColumn = (col, slice, rowType = null) => {
    const attrs = { dataColumnId: col.id };
    if (rowType) {
        attrs['data-row-type'] = rowType;
    } else {
        attrs.dataSliceId = slice.id;
    }
    const columnEl = keyed(el('div', 'story-column', attrs), `cell:${col.id}`);

    const isBackboneRow = !!rowType;
    let cards;
    if (rowType === 'users') {
        cards = _state.users[col.id] || [];
    } else if (rowType === 'activities') {
        cards = _state.activities[col.id] || [];
    } else {
        if (!slice.cards[col.id]) slice.cards[col.id] = [];
        cards = slice.cards[col.id];
    }

    // Two or more users above one step are drawn as chips that share a line (see .user-chips)
    if (rowType === 'users') columnEl.classList.toggle('user-chips', cards.length > 1);

    cards.forEach(story => {
        columnEl.appendChild(createStoryCard(story, col.id, slice?.id || null, isBackboneRow, rowType === 'users' ? 'Users' : rowType === 'activities' ? 'Activities' : null, rowType));
    });

    // For backbone rows with no cards, make column clickable to add a card. The cell stays on the
    // page while its cards come and go (see keep.js), so the handler is always there and asks the
    // class whether the cell is empty at the time of the click.
    if (isBackboneRow) {
        columnEl.classList.toggle('empty-backbone-column', cards.length === 0);
        columnEl.addEventListener('click', (e) => {
            if (e.target === columnEl && columnEl.classList.contains('empty-backbone-column')) {
                _addStory(col.id, null, rowType);
            }
        });
    }

    const hasCards = cards.length > 0;
    if ((!isBackboneRow || hasCards) && rowType !== 'activities' && (!col.hidden || hasCards)) {
        let btnText = '+';
        if (hasCards && rowType === 'users') btnText = '+ user';
        // The step, slice and row it adds to are fixed by the cell it sits in
        const addBtn = leaf(el('button', 'btn-add-story', { text: btnText }), `add:${btnText}`);
        addBtn.addEventListener('click', () => _addStory(col.id, slice?.id || null, rowType));
        columnEl.appendChild(addBtn);
    }

    return columnEl;
};

export const createEmptyBackboneRow = (rowType) => {
    const rowTypeKey = rowType.toLowerCase(); // 'users' or 'activities'
    const containerClass = rowType === 'Users' ? 'users-row empty-backbone-row' :
                           rowType === 'Activities' ? 'activities-row empty-backbone-row' :
                           'backbone-row empty-backbone-row';
    const container = keyed(el('div', containerClass), `row:${rowTypeKey}`);

    const labelContainer = leaf(el('div', 'row-label-container'), 'label');
    const label = el('span', 'row-type-label', { text: rowType });
    labelContainer.appendChild(label);
    container.appendChild(labelContainer);

    const cardsArea = keyed(el('div', 'slice-cards-area'), 'area');
    const cardsRow = keyed(el('div', 'cards-row'), 'cards');

    const editingColIdsBR = _getEditingPartialColIds();
    const expandedIdsBR = partialMapEditState.expandedIds;
    const hasAnyExpandedBR = expandedIdsBR.size > 0 && !partialMapEditState.activeId;

    _state.columns.forEach(col => {
        if (col._editingHidden) return;
        if (col.partialMapId) {
            if (hasAnyExpandedBR && expandedIdsBR.has(col.partialMapId)) {
                const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
                if (pm) {
                    const pmCardMap = rowTypeKey === 'users' ? pm.users : pm.activities;
                    pm.columns.forEach(pmCol => {
                        const cards = (pmCardMap || {})[pmCol.id] || [];
                        if (cards.length > 0) {
                            const colEl = createPreviewStoryColumn(pmCol, cards, null, rowTypeKey);
                            colEl.classList.add('partial-map-preview-col');
                            colEl.setAttribute('data-row-type', rowTypeKey);
                            if (rowTypeKey === 'users') {
                                const addBtn = el('button', 'btn-add-story', { text: '+ user' });
                                addBtn.disabled = true;
                                colEl.appendChild(addBtn);
                            }
                            cardsRow.appendChild(colEl);
                        } else {
                            const emptyPreview = el('div', 'story-column partial-map-preview-col empty-backbone-column', {
                                dataColumnId: pmCol.id
                            });
                            cardsRow.appendChild(emptyPreview);
                        }
                    });
                } else {
                    cardsRow.appendChild(createPartialMapRefCell(col));
                }
            } else {
                cardsRow.appendChild(createPartialMapRefCell(col));
            }
            return;
        }
        // The same cell a row with cards has, so it can stay when the row gets its first card
        const columnEl = createStoryColumn(col, null, rowTypeKey);
        if (editingColIdsBR?.has(col.id)) columnEl.classList.add('partial-map-editing-col');
        cardsRow.appendChild(columnEl);
    });

    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        const phantom = createPhantomStoryColumn(i, null, null, rowTypeKey);
        cardsRow.appendChild(phantom);
    }

    cardsArea.appendChild(cardsRow);
    container.appendChild(cardsArea);

    return container;
};

export const createBackboneRow = (rowType, cardMap) => {
    const rowTypeKey = rowType.toLowerCase(); // 'users' or 'activities'
    const containerClass = rowType === 'Users' ? 'users-row' :
                           rowType === 'Activities' ? 'activities-row' :
                           'backbone-row';
    const container = keyed(el('div', containerClass), `row:${rowTypeKey}`);

    const labelContainer = leaf(el('div', 'row-label-container'), 'label');
    const label = el('span', 'row-type-label', { text: rowType });
    labelContainer.appendChild(label);
    container.appendChild(labelContainer);

    const cardsArea = keyed(el('div', 'slice-cards-area'), 'area');
    const cardsRow = keyed(el('div', 'cards-row'), 'cards');

    const editingColIdsBK = _getEditingPartialColIds();
    const expandedIdsBK = partialMapEditState.expandedIds;
    const hasAnyExpandedBK = expandedIdsBK.size > 0 && !partialMapEditState.activeId;

    _state.columns.forEach(col => {
        if (col._editingHidden) return;
        if (col.partialMapId) {
            if (hasAnyExpandedBK && expandedIdsBK.has(col.partialMapId)) {
                const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
                if (pm) {
                    const pmCardMap = rowTypeKey === 'users' ? pm.users : pm.activities;
                    pm.columns.forEach(pmCol => {
                        const cards = (pmCardMap || {})[pmCol.id] || [];
                        if (cards.length > 0) {
                            const colEl = createPreviewStoryColumn(pmCol, cards, null, rowTypeKey);
                            colEl.classList.add('partial-map-preview-col');
                            colEl.setAttribute('data-row-type', rowTypeKey);
                            if (rowTypeKey === 'users') {
                                const addBtn = el('button', 'btn-add-story', { text: '+ user' });
                                addBtn.disabled = true;
                                colEl.appendChild(addBtn);
                            }
                            cardsRow.appendChild(colEl);
                        } else {
                            const emptyPreview = el('div', 'story-column partial-map-preview-col empty-backbone-column', {
                                dataColumnId: pmCol.id
                            });
                            cardsRow.appendChild(emptyPreview);
                        }
                    });
                } else {
                    cardsRow.appendChild(createPartialMapRefCell(col));
                }
            } else {
                cardsRow.appendChild(createPartialMapRefCell(col));
            }
            return;
        }
        const colEl = createStoryColumn(col, null, rowTypeKey);
        if (editingColIdsBK?.has(col.id)) colEl.classList.add('partial-map-editing-col');
        cardsRow.appendChild(colEl);
    });

    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        cardsRow.appendChild(createPhantomStoryColumn(i, null, null, rowTypeKey));
    }

    cardsArea.appendChild(cardsRow);
    container.appendChild(cardsArea);

    return container;
};

// A card counts towards progress if it's a default (yellow) task card, or if it has a status.
// The status rule covers maps that give their tasks another colour; notes and questions rarely have one.
const countsTowardsProgress = (card) =>
    !card.color || card.color.toLowerCase() === DEFAULT_CARD_COLORS.story || !!card.status;

// Calculate progress for a slice (% of tasks marked done)
const getSliceProgress = (slice) => {
    let total = 0;
    let done = 0;
    cardsInSlice(slice).forEach(story => {
        if (countsTowardsProgress(story)) {
            total++;
            if (story.status === 'done') done++;
        }
    });
    return { total, done, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
};

const getSlicePoints = (slice) => {
    let total = 0, hasAny = false;
    Object.values(slice.cards || {}).forEach(cards => {
        cards.forEach(story => {
            if (story.points != null && story.points > 0) {
                total += Number(story.points);
                hasAny = true;
            }
        });
    });
    return { total, hasAny };
};

// The slice name in the gutter. Clicking it opens the details panel to rename it and set its
// goal and target date.
const createSliceName = (slice) => {
    const name = el('button', 'slice-label', { type: 'button' });
    setSliceNameText(name, slice.name);
    name.addEventListener('click', (e) => {
        e.stopPropagation();
        if (_isMapEditable()) openSliceDetails(slice, name);
    });
    return name;
};

// Slices someone is peeking into: a closed slice shown open in this browser only, never saved
const _peekedSlices = new Set();

// Partials a peek expanded, so it can show cards that sit in them, by slice. Hiding the cards
// collapses them again, unless another peek still needs them. Like the peek, this is never saved.
const _peekExpandedPartials = new Map();

const togglePeek = (sliceId) => {
    const slice = _state.slices.find(s => s.id === sliceId);
    if (!slice) return;
    let partialsChanged = false;
    if (_peekedSlices.has(sliceId)) {
        _peekedSlices.delete(sliceId);
        const expanded = _peekExpandedPartials.get(sliceId) || [];
        _peekExpandedPartials.delete(sliceId);
        const stillNeeded = new Set([..._peekExpandedPartials.values()].flat());
        expanded.filter(id => !stillNeeded.has(id)).forEach(id => {
            partialMapEditState.expandedIds.delete(id);
            partialsChanged = true;
        });
    } else {
        _peekedSlices.add(sliceId);
        // Expand collapsed partials holding cards of this slice, unless a partial is being edited
        if (!partialMapEditState.activeId) {
            const toExpand = [...new Set(sliceCardLists(slice).filter(l => l.pm && l.cards.length).map(l => l.pm.id))]
                .filter(id => !partialMapEditState.expandedIds.has(id));
            toExpand.forEach(id => partialMapEditState.expandedIds.add(id));
            if (toExpand.length) {
                _peekExpandedPartials.set(sliceId, toExpand);
                partialsChanged = true;
            }
        }
    }
    // Expanding or collapsing a partial changes every row, so the whole map renders
    keepSliceInPlace(sliceId, () => {
        if (partialsChanged || !rerenderSlice(sliceId)) _renderAndSave();
    });
};

// The cell under a collapsed partial in a slice that has cards inside it. It says how many, and
// showing them brings the partial's steps back in this browser, so the cards sit in their own
// columns. Hide cards, in the header above the partial's steps, folds it away again.
const createPartialSliceCell = (col, slice) => {
    const cell = createPartialMapRefCell(col);
    const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
    const total = (pm?.columns || []).reduce((n, pmCol) => n + (pm.cards[slice.id]?.[pmCol.id]?.length || 0), 0);
    if (!total || partialMapEditState.activeId) return cell;

    const toggle = el('button', 'partial-cards-toggle', {
        type: 'button',
        title: `Show the steps of ${pm.name || 'this partial'} and the cards under them`,
    });
    toggle.append(
        el('span', null, { text: `Show ${total} ${total === 1 ? 'card' : 'cards'}` }),
        el('span', 'partial-cards-chevron', {
            ariaHidden: 'true',
            html: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
        }),
    );
    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        partialMapEditState.expandedIds.add(pm.id);
        keepSliceInPlace(slice.id, () => _renderAndSave());
    });
    cell.classList.add('partial-slice-cell');
    cell.appendChild(toggle);
    return cell;
};

// Every card in a slice, including those in partial map columns
const countSliceCards = (slice) => cardsInSlice(slice).length;

// The banner of a complete or closed slice. Clicking it shows or hides the cards for this
// browser only, so the slice stays closed for everyone else.
const createClosedBannerRow = (slice, peeking) => {
    const row = el('div', 'cards-row slice-completed-row');
    const expandedIds = partialMapEditState.expandedIds;
    const hasAnyExpanded = expandedIds.size > 0 && !partialMapEditState.activeId;
    _state.columns.forEach(col => {
        if (col._editingHidden) return;
        const pm = col.partialMapId && hasAnyExpanded && expandedIds.has(col.partialMapId)
            ? _state.partialMaps.find(p => p.id === col.partialMapId) : null;
        const count = pm ? pm.columns.length : 1;
        for (let i = 0; i < count; i++) row.appendChild(el('div', 'story-column collapsed-column-placeholder'));
    });
    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        row.appendChild(el('div', 'story-column collapsed-column-placeholder'));
    }

    const isClosed = slice.closedReason === 'closed';
    const banner = el('div', `slice-completed-banner${isClosed ? ' slice-closed-banner' : ''}${peeking ? ' peeking' : ''}`);
    const statusText = isClosed ? 'Closed' : 'Complete';
    const cards = countSliceCards(slice);
    const toggle = el('button', 'slice-peek-toggle', {
        type: 'button',
        ariaExpanded: String(peeking),
        title: peeking
            ? 'Hide the cards. Reopen the slice from its ☰ menu to edit them.'
            : 'Show the cards, read-only. The slice stays closed for everyone else.',
    });
    // The name truncates on one line; the status after it always shows
    if (slice.name) toggle.appendChild(el('span', 'slice-completed-name', { text: slice.name }));
    toggle.appendChild(el('span', 'slice-completed-text', { text: slice.name ? ` - ${statusText}` : statusText }));
    toggle.appendChild(el('span', 'slice-card-count', { text: `${cards} ${cards === 1 ? 'card' : 'cards'}` }));
    // A complete slice with cards that aren't done notes how many, in amber, beside the count
    const unfinished = isClosed ? 0 : unfinishedSliceCards(slice).length;
    if (unfinished > 0) toggle.appendChild(el('span', 'slice-not-done', { text: `${unfinished} not done` }));
    if (peeking) {
        const readOnly = el('span', 'slice-peek-readonly');
        readOnly.append(
            el('span', 'slice-peek-lock', {
                ariaHidden: 'true',
                html: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
            }),
            document.createTextNode('Read-only'),
        );
        toggle.appendChild(readOnly);
    }
    // Says what a click does, so the banner reads as a control
    const action = el('span', 'slice-peek-action');
    action.append(
        el('span', 'slice-peek-action-text', { text: peeking ? 'Hide cards' : 'Show cards' }),
        el('span', 'slice-peek-chevron', {
            ariaHidden: 'true',
            html: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
        }),
    );
    toggle.appendChild(action);
    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePeek(slice.id);
    });
    banner.appendChild(toggle);
    const bannerInfo = createSliceInfo(slice, 'slice-info-banner');
    if (bannerInfo) banner.appendChild(bannerInfo);
    row.appendChild(banner);
    return row;
};

// The cards of a closed slice while someone peeks: read-only, like a partial map preview, so
// they can't be edited, moved or deleted until the slice is reopened
const createPeekRow = (slice) => {
    const row = el('div', `cards-row slice-peek-row${slice.closedReason === 'closed' ? ' slice-peek-closed' : ''}`);
    const peekColumn = (col, cards) => {
        const colEl = createPreviewStoryColumn(col, cards, slice.id);
        colEl.classList.add('slice-peek-col');
        return colEl;
    };
    const expandedIds = partialMapEditState.expandedIds;
    const hasAnyExpanded = expandedIds.size > 0 && !partialMapEditState.activeId;
    _state.columns.forEach(col => {
        if (col._editingHidden) return;
        if (!col.partialMapId) {
            row.appendChild(peekColumn(col, slice.cards[col.id]));
            return;
        }
        const pm = hasAnyExpanded && expandedIds.has(col.partialMapId)
            ? _state.partialMaps.find(p => p.id === col.partialMapId) : null;
        if (pm) pm.columns.forEach(pmCol => row.appendChild(peekColumn(pmCol, pm.cards[slice.id]?.[pmCol.id])));
        else row.appendChild(createPartialSliceCell(col, slice));
    });
    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        row.appendChild(el('div', 'story-column collapsed-column-placeholder'));
    }
    return row;
};

export const createSliceContainer = (slice, index) => {
    const peeking = slice.collapsed && _peekedSlices.has(slice.id);
    let containerClass = 'slice-container';
    if (slice.collapsed) containerClass += peeking ? ' slice-peeking' : ' slice-collapsed';
    const container = keyed(el('div', containerClass, { dataSliceId: slice.id }), `slice:${slice.id}`);

    const labelContainer = el('div', 'slice-label-container', { dataSliceId: slice.id });

    if (slice.collapsed) {
        const controlsRow = el('div', 'slice-controls-row');
        const dragHandle = el('div', 'slice-drag-handle', { html: '↕', title: 'Drag to reorder' });
        controlsRow.appendChild(dragHandle);
        // The ⓘ sits between the controls, or at the end of the banner where the gutter is narrow
        const info = createSliceInfo(slice, 'slice-info-gutter');
        if (info) controlsRow.appendChild(info);
        controlsRow.appendChild(createSliceMenu(slice));
        labelContainer.appendChild(controlsRow);
        container.appendChild(labelContainer);

        const cardsArea = keyed(el('div', 'slice-cards-area'), 'area');
        cardsArea.appendChild(createClosedBannerRow(slice, peeking));
        if (peeking) cardsArea.appendChild(createPeekRow(slice));
        container.appendChild(cardsArea);

        return container;
    }

    labelContainer.appendChild(createSliceName(slice));
    const info = createSliceInfo(slice);
    if (info) labelContainer.appendChild(info);

    const progress = getSliceProgress(slice);
    const points = getSlicePoints(slice);
    if (progress.total > 0 || points.hasAny) {
        const metricsContainer = el('div', 'slice-metrics');

        if (progress.total > 0) {
            const progressContainer = el('div', 'slice-progress', {
                title: `${progress.done} of ${progress.total} tasks done`
            });
            const progressTrack = el('div', 'slice-progress-track');
            const progressBar = el('div', 'slice-progress-bar');
            progressBar.style.width = `${progress.percent}%`;
            progressTrack.appendChild(progressBar);
            progressContainer.appendChild(progressTrack);
            const progressText = el('span', 'slice-progress-text', {
                text: `${progress.percent}%`
            });
            progressContainer.appendChild(progressText);
            metricsContainer.appendChild(progressContainer);
        }

        if (points.hasAny) {
            const pointsText = el('span', 'slice-points-text', {
                text: `${points.total} ${points.total === 1 ? 'pt' : 'pts'}`
            });
            metricsContainer.appendChild(pointsText);
        }

        labelContainer.appendChild(metricsContainer);
    }

    const controlsRow = el('div', 'slice-controls-row');
    const dragHandle = el('div', 'slice-drag-handle', { html: '↕', title: 'Drag to reorder' });
    controlsRow.appendChild(dragHandle);

    controlsRow.appendChild(createSliceMenu(slice));
    labelContainer.appendChild(controlsRow);

    const addSliceBtn = el('button', 'btn-add-slice', { text: '+ Slice' });
    addSliceBtn.addEventListener('click', () => _addSlice(index + 1));
    labelContainer.appendChild(addSliceBtn);

    container.appendChild(labelContainer);

    const cardsArea = keyed(el('div', 'slice-cards-area'), 'area');
    const cardsRow = keyed(el('div', 'cards-row'), 'cards');

    const editingColIds = _getEditingPartialColIds();
    const expandedIdsSC = partialMapEditState.expandedIds;
    const hasAnyExpandedSC = expandedIdsSC.size > 0 && !partialMapEditState.activeId;

    _state.columns.forEach(col => {
        if (col._editingHidden) return;
        if (col.partialMapId) {
            if (hasAnyExpandedSC && expandedIdsSC.has(col.partialMapId)) {
                const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
                if (pm) {
                    pm.columns.forEach(pmCol => {
                        const cards = pm.cards[slice.id]?.[pmCol.id] || [];
                        cardsRow.appendChild(createPreviewStoryColumn(pmCol, cards, slice.id));
                    });
                } else {
                    cardsRow.appendChild(createPartialMapRefCell(col));
                }
            } else {
                cardsRow.appendChild(createPartialSliceCell(col, slice));
            }
        } else {
            const colEl = createStoryColumn(col, slice, null);
            if (editingColIds?.has(col.id)) colEl.classList.add('partial-map-editing-col');
            cardsRow.appendChild(colEl);
        }
    });

    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        cardsRow.appendChild(createPhantomStoryColumn(i, slice));
    }
    cardsArea.appendChild(cardsRow);

    container.appendChild(cardsArea);
    return container;
};

// =============================================================================
// Legend
// =============================================================================

export const renderLegend = () => {
    if (!_dom.legendEntries) return;
    _dom.legendEntries.innerHTML = '';
    const editable = _isMapEditable();

    _state.legend.forEach(entry => {
        const row = el('div', 'legend-entry', { 'data-legend-id': entry.id });

        const swatch = el('button', 'legend-swatch', { title: 'Change color' });
        swatch.style.backgroundColor = entry.color;
        if (editable) {
            swatch.addEventListener('click', (e) => {
                e.stopPropagation();
                showLegendColorPicker(entry, swatch);
            });
        }
        row.appendChild(swatch);

        const input = el('input', 'legend-label');
        input.type = 'text';
        input.value = entry.label;
        input.placeholder = 'Label...';
        input.readOnly = !editable;
        if (editable) {
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    input.blur();
                }
            });
            input.addEventListener('blur', () => {
                if (entry.label !== input.value) {
                    _pushUndo();
                    entry.label = input.value;
                    _logEvent?.('Updated legend label');
                    _saveToStorage();
                    refreshLegendSwatches();
                }
            });
        }
        row.appendChild(input);
        // Filled in by renderMapStats(); sits before the remove button so × keeps the right edge
        row.appendChild(el('span', 'legend-count'));

        if (editable) {
            const removeBtn = el('button', 'legend-remove', { text: '\u00d7', title: 'Remove' });
            removeBtn.addEventListener('click', () => {
                _pushUndo();
                _state.legend = _state.legend.filter(e => e.id !== entry.id);
                _logEvent?.('Removed legend entry');
                _renderAndSave();
            });
            row.appendChild(removeBtn);
        }

        _dom.legendEntries.appendChild(row);
    });

    const maxReached = _state.legend.length >= Object.keys(CARD_COLORS).length;
    _dom.legendAddBtn.style.display = editable && !maxReached ? '' : 'none';
    _dom.legendPanel.classList.toggle('has-entries', _state.legend.length > 0);
    // The panel always has map stats, so only disable the tab when there's no map to describe
    _dom.legendToggle.disabled = _state.columns.length === 0;
    if (_dom.legendToggle.disabled && _dom.legendToggle.classList.contains('active')) {
        _dom.legendPanel.classList.remove('open');
        _dom.legendToggle.classList.remove('active');
        _dom.controlsRight?.classList.remove('panel-open');
    }
    renderMapStats();
};

// One progress row per slice in the Overview tab: name above a full-width bar so long names fit.
// Maps with many slices show the first few until expanded.
const SLICE_ROWS_COLLAPSED = 5;
let _showAllSliceRows = false;

const renderSliceProgress = () => {
    const statusColors = [
        ...Object.entries(STATUS_OPTIONS).map(([key, { color }]) => [key, color]),
        ['none', 'var(--color-border-strong)'],
    ];
    const list = el('div', 'map-stats-slices');
    // Complete slices are left out: the Overview tracks the work in hand, and the story map is the
    // record. They still count in the figures around this list.
    const listed = _state.slices.filter(slice => sliceClosedLabel(slice) !== 'Complete');
    const visible = _showAllSliceRows ? listed : listed.slice(0, SLICE_ROWS_COLLAPSED);

    visible.forEach((slice) => {
        const name = (slice.name || '').replace(/\s*\n\s*/g, ' ').trim() || `Slice ${_state.slices.indexOf(slice) + 1}`;
        const { total, done } = getSliceProgress(slice);
        const row = el('div', 'map-stats-slice');
        row.appendChild(el('span', 'map-stats-slice-name', { text: name }));

        const closed = sliceClosedLabel(slice);
        if (closed) row.classList.add('map-stats-slice-closed');
        if (total === 0) {
            row.appendChild(el('span', `map-stats-slice-count${closed ? ` map-stats-${closed.toLowerCase()}` : ''}`, { text: closed ? `${closed === 'Complete' ? '✓ ' : ''}${closed}` : 'No tasks' }));
            row.title = name;
        } else {
            // A complete or closed slice keeps its bar, faded, with its state in place of the count
            row.appendChild(el('span', `map-stats-slice-count${closed ? ` map-stats-${closed.toLowerCase()}` : ''}`, {
                text: closed ? `${closed === 'Complete' ? '✓ ' : ''}${closed}` : `${done}/${total}`,
            }));
            const counts = {};
            cardsInSlice(slice).filter(countsTowardsProgress).forEach(card => {
                const key = card.status && STATUS_OPTIONS[card.status] ? card.status : 'none';
                counts[key] = (counts[key] || 0) + 1;
            });
            const bar = el('div', 'map-stats-bar');
            statusColors.forEach(([key, color]) => {
                if (!counts[key]) return;
                const part = el('i');
                part.style.width = `${(counts[key] / total) * 100}%`;
                part.style.background = color;
                bar.appendChild(part);
            });
            row.appendChild(bar);
            row.title = `${name}: ${closed ? `${closed.toLowerCase()}, ` : ''}${done} of ${total} tasks done`;
        }
        list.appendChild(row);
    });

    if (listed.length > SLICE_ROWS_COLLAPSED) {
        const toggle = el('button', 'map-stats-more', {
            text: _showAllSliceRows ? 'Show fewer' : `Show all ${listed.length} slices`,
        });
        toggle.type = 'button';
        toggle.addEventListener('click', () => {
            _showAllSliceRows = !_showAllSliceRows;
            renderMapStats();
        });
        list.appendChild(toggle);
    }
    return list;
};

// Map stats at the top of the Legend panel: counts, overall progress, and cards per legend category.
// Progress uses the same rule as each slice's bar (task cards only), summed across slices.
export const renderMapStats = () => {
    const container = document.getElementById('mapStats');
    if (!container) return;

    // Cards, steps, users and activities inside partials count too, whether a partial is collapsed or not
    const flatten = (byColumn) => Object.values(byColumn || {}).flat();
    const partials = placedPartials();
    const sliceCards = _state.slices.flatMap(cardsInSlice);
    const counts = [
        [sliceCards.length, 'card', 'cards'],
        [_state.columns.filter(c => !c.hidden && !c.partialMapId).length + partials.reduce((n, pm) => n + pm.columns.length, 0), 'step', 'steps'],
        [_state.slices.length, 'slice', 'slices'],
        [flatten(_state.users).length + partials.reduce((n, pm) => n + flatten(pm.users).length, 0), 'user', 'users'],
        [flatten(_state.activities).length + partials.reduce((n, pm) => n + flatten(pm.activities).length, 0), 'activity', 'activities'],
        [(_state.partialMaps || []).length, 'partial', 'partials'],
    ];

    // Progress covers the work in hand: the open and closed slices. Complete slices are left out of
    // it, and still count in the tiles above and the legend below.
    const completeCount = _state.slices.filter(slice => sliceClosedLabel(slice) === 'Complete').length;
    const activeSlices = _state.slices.filter(slice => sliceClosedLabel(slice) !== 'Complete');
    const tasks = activeSlices.map(getSliceProgress);
    const totalTasks = tasks.reduce((n, p) => n + p.total, 0);
    const doneTasks = tasks.reduce((n, p) => n + p.done, 0);

    const statusCounts = { none: 0 };
    Object.keys(STATUS_OPTIONS).forEach(key => { statusCounts[key] = 0; });
    activeSlices.flatMap(cardsInSlice).filter(countsTowardsProgress).forEach(card => {
        const key = card.status && statusCounts[card.status] !== undefined ? card.status : 'none';
        statusCounts[key]++;
    });
    const segments = [
        ...Object.entries(STATUS_OPTIONS).map(([key, { label, color }]) => ({ n: statusCounts[key], label: label.toLowerCase(), color })),
        { n: statusCounts.none, label: 'no status', color: 'var(--color-border-strong)' },
    ].filter(s => s.n > 0);

    container.innerHTML = '';
    const tiles = el('div', 'map-stats-tiles');
    counts.forEach(([n, one, many]) => {
        const tile = el('div', 'map-stats-tile');
        tile.append(el('b', null, { text: String(n) }), el('span', null, { text: n === 1 ? one : many }));
        tiles.appendChild(tile);
    });
    container.appendChild(tiles);
    // The tiles count every slice, and Progress below leaves the complete ones out
    if (completeCount > 0) {
        container.appendChild(el('div', 'map-stats-note', { text: `Includes ${completeCount} complete ${completeCount === 1 ? 'slice' : 'slices'}` }));
    }

    if (totalTasks > 0) {
        container.appendChild(el('div', 'map-stats-label', {
            text: 'Progress',
            title: `${doneTasks} of ${totalTasks} tasks done`,
        }));
        container.appendChild(renderSliceProgress());
        const key = el('div', 'map-stats-key');
        segments.forEach(s => {
            const item = el('span', null, { text: `${s.n} ${s.label}` });
            item.style.setProperty('--c', s.color);
            key.appendChild(item);
        });
        container.appendChild(key);
    } else if (activeSlices.flatMap(cardsInSlice).length > 0) {
        // Cards exist but none count, so explain rather than hiding progress
        container.appendChild(el('div', 'map-stats-label', { text: 'Progress' }));
        container.appendChild(el('div', 'map-stats-empty', {
            text: 'Nothing to track yet. Progress counts yellow task cards and any card with a status.',
        }));
    }

    if (_state.legend.length > 0) container.appendChild(el('div', 'map-stats-label', { text: 'Legend' }));

    // Cards per legend category, matched by colour
    const byColor = {};
    sliceCards.forEach(card => {
        const color = (card.color || DEFAULT_CARD_COLORS.story).toLowerCase();
        byColor[color] = (byColor[color] || 0) + 1;
    });
    _state.legend.forEach(entry => {
        const countEl = _dom.legendEntries?.querySelector(`.legend-entry[data-legend-id="${entry.id}"] .legend-count`);
        if (!countEl) return;
        const n = byColor[(entry.color || '').toLowerCase()] || 0;
        countEl.textContent = n;
        countEl.title = `${n} ${n === 1 ? 'card' : 'cards'} in this category`;
    });
};

const showLegendColorPicker = (entry, anchorEl) => {
    document.querySelector('.legend-color-picker')?.remove();

    const picker = el('div', 'legend-color-picker');
    const swatches = el('div', 'color-swatches');
    Object.entries(CARD_COLORS).forEach(([name, hex]) => {
        const swatch = el('button', 'color-swatch', { title: name });
        swatch.style.backgroundColor = hex;
        markLegendSwatch(swatch, name, hex);
        if (entry.color?.toLowerCase() === hex.toLowerCase()) swatch.classList.add('selected');
        swatch.addEventListener('click', (e) => {
            e.stopPropagation();
            _pushUndo();
            entry.color = hex;
            _logEvent?.('Changed legend color');
            _renderAndSave();
            picker.remove();
        });
        swatches.appendChild(swatch);
    });
    picker.appendChild(swatches);

    _dom.legendBody.appendChild(picker);

    const close = (e) => {
        if (!picker.contains(e.target) && e.target !== anchorEl) {
            picker.remove();
            document.removeEventListener('click', close);
        }
    };
    setTimeout(() => document.addEventListener('click', close), 0);
};

// =============================================================================
// Partials Panel
// =============================================================================

export const renderPartialsList = () => {
    if (!_dom.partialsList) return;
    _dom.partialsList.innerHTML = '';
    const editable = _isMapEditable();

    if (_state.partialMaps.length === 0) {
        const isTouchDevice = window.matchMedia('(pointer: coarse)').matches;
        if (isTouchDevice) {
            // Touch users can't create partials (requires marquee select),
            // so hide the tab entirely when none exist
            _dom.partialsToggle.style.display = 'none';
        } else {
            const empty = el('div', 'partials-empty', { text: 'Select columns to create a partial' });
            _dom.partialsList.appendChild(empty);
            _dom.partialsToggle.disabled = !editable;
        }
        if (_dom.partialsToggle.classList.contains('active')) {
            _dom.partialsPanel.classList.remove('open');
            _dom.partialsToggle.classList.remove('active');
            _dom.controlsRight?.classList.remove('panel-open');
        }
        return;
    }

    _dom.partialsToggle.style.display = '';
    _dom.partialsToggle.disabled = false;

    // Expand All / Collapse All button
    const isEditing = !!partialMapEditState.activeId;
    const allExpanded = _state.partialMaps.every(pm => partialMapEditState.expandedIds.has(pm.id));
    const expandBtn = el('button', 'partials-expand-btn', {
        text: allExpanded ? 'Collapse All' : 'Expand All'
    });
    if (isEditing) {
        expandBtn.disabled = true;
        expandBtn.title = 'Exit edit mode first';
    }
    expandBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isEditing) return;
        if (allExpanded) {
            partialMapEditState.expandedIds.clear();
        } else {
            _state.partialMaps.forEach(pm => partialMapEditState.expandedIds.add(pm.id));
        }
        _renderAndSave();
    });
    _dom.partialsList.appendChild(expandBtn);

    _state.partialMaps.forEach(pm => {
        const entry = el('div', 'partials-entry');
        const isThisExpanded = partialMapEditState.expandedIds.has(pm.id);

        const info = el('div', 'partials-entry-info');
        const isEditingThis = editable && partialMapEditState.activeId === pm.id;
        let nameEl;
        if (isEditingThis) {
            nameEl = el('input', 'partials-entry-name partials-entry-name-input');
            nameEl.type = 'text';
            nameEl.value = pm.name || '';
            nameEl.placeholder = 'Untitled';
            nameEl.addEventListener('input', () => { pm.name = nameEl.value; });
            nameEl.addEventListener('change', () => { _saveToStorage(); });
            nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameEl.blur(); });
        } else {
            nameEl = el('span', 'partials-entry-name', { text: pm.name || 'Untitled' });
        }
        const stepCount = pm.columns.length;
        const userCount = Object.values(pm.users || {}).reduce((sum, cards) => sum + cards.length, 0);
        const activityCount = Object.values(pm.activities || {}).reduce((sum, cards) => sum + cards.length, 0);
        const storyCount = Object.values(pm.cards || {}).reduce((sum, colCards) =>
            sum + Object.values(colCards).reduce((s, cards) => s + cards.length, 0), 0);
        const parts = [`${stepCount} step${stepCount !== 1 ? 's' : ''}`];
        if (userCount > 0) parts.push(`${userCount} user${userCount !== 1 ? 's' : ''}`);
        if (activityCount > 0) parts.push(`${activityCount} activit${activityCount !== 1 ? 'ies' : 'y'}`);
        if (storyCount > 0) parts.push(`${storyCount} stor${storyCount !== 1 ? 'ies' : 'y'}`);
        const meta = el('span', 'partials-entry-meta', {
            text: parts.join(', ')
        });
        info.append(nameEl, meta);
        entry.appendChild(info);

        if (editable) {
            const actions = el('div', 'partials-entry-actions');

            if (isEditingThis) {
                const doneBtn = el('button', 'partials-entry-btn editing', { text: 'Done' });
                doneBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (_stopEditingPartial) _stopEditingPartial();
                });
                actions.appendChild(doneBtn);
            } else {
                // Expand / Collapse toggle
                if (!isEditing) {
                    const toggleBtn = el('button', `partials-entry-btn${isThisExpanded ? ' expanded' : ''}`, {
                        text: isThisExpanded ? 'Collapse' : 'Expand'
                    });
                    toggleBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (isThisExpanded) {
                            partialMapEditState.expandedIds.delete(pm.id);
                        } else {
                            partialMapEditState.expandedIds.add(pm.id);
                        }
                        _renderAndSave();
                    });
                    actions.appendChild(toggleBtn);
                }

                const editBtn = el('button', 'partials-entry-btn', { text: 'Edit' });
                editBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (_startEditingPartial) _startEditingPartial(pm.id);
                });
                actions.appendChild(editBtn);

                const deleteBtn = el('button', 'partials-entry-btn delete', { text: 'Delete' });
                deleteBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    // Close any other open popovers
                    document.querySelectorAll('.partial-delete-popover').forEach(p => p.remove());
                    const popover = el('div', 'partial-delete-popover');
                    const deletePmBtn = el('button', 'partial-delete-popover-btn danger');
                    deletePmBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg><span><strong>Delete Partial</strong><span class="partial-delete-popover-desc">Remove the partial and its reference columns</span></span>';
                    const restoreBtn = el('button', 'partial-delete-popover-btn restore');
                    restoreBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 105.64-11.36L1 10"/></svg><span><strong>Restore Columns</strong><span class="partial-delete-popover-desc">Put the original columns back into the map</span></span>';
                    deletePmBtn.addEventListener('click', (e2) => {
                        e2.stopPropagation();
                        popover.remove();
                        if (_deletePartialMap) _deletePartialMap(pm.id);
                    });
                    restoreBtn.addEventListener('click', (e2) => {
                        e2.stopPropagation();
                        popover.remove();
                        if (_restorePartialMap) _restorePartialMap(pm.id);
                    });
                    popover.append(deletePmBtn, restoreBtn);
                    // Append to body with fixed positioning to avoid overflow clipping
                    document.body.appendChild(popover);
                    const rect = deleteBtn.getBoundingClientRect();
                    popover.style.top = (rect.bottom + 4) + 'px';
                    popover.style.right = (window.innerWidth - rect.right) + 'px';
                    // Close on click outside or Escape
                    const close = (ev) => {
                        if (!popover.contains(ev.target)) {
                            popover.remove();
                            document.removeEventListener('click', close, true);
                            document.removeEventListener('keydown', closeKey, true);
                        }
                    };
                    const closeKey = (ev) => {
                        if (ev.key === 'Escape') {
                            popover.remove();
                            document.removeEventListener('click', close, true);
                            document.removeEventListener('keydown', closeKey, true);
                        }
                    };
                    setTimeout(() => {
                        document.addEventListener('click', close, true);
                        document.addEventListener('keydown', closeKey, true);
                    }, 0);
                });
                actions.appendChild(deleteBtn);
            }

            entry.appendChild(actions);
        }

        _dom.partialsList.appendChild(entry);
    });
};
