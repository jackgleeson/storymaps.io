// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Rendering and state mutations

import { el, escHtml, DEFAULT_CARD_COLORS, CARD_COLORS, STATUS_OPTIONS, generateId, ownColor } from '/src/core/constants.js';
import { createColumnCard, createStoryCard, createStoryColumn, createSliceContainer, createBackboneRow, createEmptyBackboneRow, createPhantomStep, PHANTOM_BUFFER, renderLegend as uiRenderLegend, getAllTagsInMap, markLegendSwatch, createPartialMapRef, createPartialMapRefCell, renderPartialsList as uiRenderPartialsList, patchCard } from '/src/ui/ui.js';
import { partialMapEditState, rowsById, rowOf, shownColorOf } from '/src/core/state.js';
import { showAlert, showConfirm, showPrompt } from '/src/core/modals.js';
import { quoted } from '/src/core/log.js';
import { openSliceDetails } from '/src/features/slice-links.js';
import { mapTop, mapBody, fitMapTop } from '/src/ui/map-top.js';
import { edgeScroll } from '/src/ui/edge-scroll.js';
import { compareMaps } from '/src/ui/redraw-check.js';
import { startKeeping, stopKeeping, keyed, leaf, sync } from '/src/ui/keep.js';

let _state = null;
let _dom = null;
let _isMapEditable = null;
let _pushUndo = null;
let _saveToStorage = null;
let _renderAndSave = null;
let _ensureSortable = null;
let _scrollElementIntoView = null;
let _notepadUpdate = null;
let _getIsSafari = null;
let _zoomLevelGetter = null;
let _broadcastDragStart = null;
let _broadcastDragEnd = null;
let _getIsPinching = null;
let _createPartialMap = null;
let _deletePartialMap = null;
let _replaceWithPartial = null;
let _logEvent = null;
let _logTextEdit = null;

export const init = ({ state, isMapEditable, pushUndo, saveToStorage, renderAndSave, ensureSortable, scrollElementIntoView, notepadUpdate, getIsSafari, getZoomLevel, broadcastDragStart, broadcastDragEnd, getIsPinching, createPartialMap, deletePartialMap, replaceWithPartial, logEvent, logTextEdit }) => {
    _state = state;
    _dom = {
        storyMap: document.getElementById('storyMap'),
        storyMapWrapper: document.getElementById('storyMapWrapper'),
    };
    _isMapEditable = isMapEditable;
    _pushUndo = pushUndo;
    _saveToStorage = saveToStorage;
    _renderAndSave = renderAndSave;
    _ensureSortable = ensureSortable;
    _scrollElementIntoView = scrollElementIntoView;
    _notepadUpdate = notepadUpdate;
    _getIsSafari = getIsSafari;
    _zoomLevelGetter = getZoomLevel;
    _broadcastDragStart = broadcastDragStart;
    _broadcastDragEnd = broadcastDragEnd;
    _getIsPinching = getIsPinching;
    _createPartialMap = createPartialMap;
    _deletePartialMap = deletePartialMap;
    _replaceWithPartial = replaceWithPartial;
    _logEvent = logEvent;
    _logTextEdit = logTextEdit;

    // A change of window size or a font arriving can change how titles wrap, and cards are measured
    // when they are drawn. The next redraw draws them all, as every redraw used to.
    window.addEventListener('resize', () => { _drawn = null; });
    document.fonts?.ready.then(() => { _drawn = null; });
};

const _getEditingPartialColIds = () => {
    if (!partialMapEditState.activeId) return null;
    return partialMapEditState.editingColIds.size > 0 ? partialMapEditState.editingColIds : null;
};

// =============================================================================
// Rendering
// =============================================================================

// Build the two parts of the map from what is in memory: the top rows and the slices, each zoomed
// (see map-top.js). Nothing here touches the page, so the redraw check can build a second copy.
const buildMapParts = () => {
    // The top rows and the slices go in two parts, each zoomed (see map-top.js)
    const mapTopEl = el('div', 'map-top');
    const topRows = keyed(el('div', 'map-top-inner'), 'top-rows');
    mapTopEl.appendChild(topRows);
    const bodyEl = el('div', 'map-body');

    const editingPmId = partialMapEditState.activeId;
    const editingColIds = _getEditingPartialColIds();

    const expandedIds = partialMapEditState.expandedIds;
    const hasAnyExpanded = expandedIds.size > 0 && !editingPmId;

    // Check if users/activities have any cards (include partial map data when preview expanded)
    let hasUsersContent = Object.values(_state.users).some(cards => cards.length > 0);
    let hasActivitiesContent = Object.values(_state.activities).some(cards => cards.length > 0);
    if (hasAnyExpanded) {
        hasUsersContent = hasUsersContent || _state.partialMaps.some(pm => expandedIds.has(pm.id) && Object.values(pm.users || {}).some(cards => cards.length > 0));
        hasActivitiesContent = hasActivitiesContent || _state.partialMaps.some(pm => expandedIds.has(pm.id) && Object.values(pm.activities || {}).some(cards => cards.length > 0));
    }

    // Render Users row
    if (hasUsersContent) {
        topRows.appendChild(createBackboneRow('Users', _state.users));
    } else {
        topRows.appendChild(createEmptyBackboneRow('Users'));
    }

    // Render Activities row
    if (hasActivitiesContent) {
        topRows.appendChild(createBackboneRow('Activities', _state.activities));
    } else {
        topRows.appendChild(createEmptyBackboneRow('Activities'));
    }

    // Steps row (the backbone)
    const stepsRow = keyed(el('div', 'steps-row'), 'row:steps');
    const stepsLabel = leaf(el('div', 'steps-row-spacer'), 'label');
    stepsLabel.appendChild(el('span', 'row-type-label', { text: 'Steps' }));
    stepsRow.appendChild(stepsLabel);

    _state.columns.forEach(col => {
        if (col.partialMapId) {
            if (col._editingHidden) return;
            const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
            if (pm) {
                if (hasAnyExpanded && expandedIds.has(col.partialMapId)) {
                    pm.columns.forEach((pmCol, i) => {
                        const card = createColumnCard(pmCol);
                        card.classList.add('partial-map-preview-col');
                        // A strip across the top of the partial's steps names it and folds it back into
                        // one. It sits in the frozen rows, so it stays in reach while scrolling.
                        if (i === 0) {
                            const bar = el('div', 'partial-expanded-bar');
                            bar.style.setProperty('--steps', pm.columns.length);
                            const icon = createPartialMapRef(col, pm).querySelector('.partial-map-ref-icon');
                            if (icon) bar.appendChild(icon);
                            bar.appendChild(el('span', 'partial-expanded-name', { text: pm.name || 'Untitled partial', title: `${pm.name || 'Untitled partial'}, a partial` }));
                            const collapse = el('button', 'partial-collapse-btn', {
                                type: 'button',
                                title: `Hide the cards, folding the steps of ${pm.name || 'this partial'} back into one`,
                            });
                            collapse.append(
                                el('span', null, { text: 'Hide cards' }),
                                el('span', 'partial-collapse-chevron', {
                                    ariaHidden: 'true',
                                    html: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg>',
                                }),
                            );
                            collapse.addEventListener('click', (e) => {
                                e.stopPropagation();
                                expandedIds.delete(pm.id);
                                _renderAndSave();
                            });
                            bar.appendChild(collapse);
                            card.appendChild(bar);
                            stepsRow.classList.add('has-partial-header');
                        }
                        stepsRow.appendChild(card);
                    });
                } else {
                    const refEl = createPartialMapRef(col, pm);
                    if (editingPmId && col.partialMapId === editingPmId) {
                        refEl.classList.add('partial-map-ref-editing');
                    }
                    stepsRow.appendChild(refEl);
                }
            } else {
                stepsRow.appendChild(createColumnCard(col));
            }
        } else {
            const card = createColumnCard(col);
            if (editingColIds?.has(col.id)) {
                card.classList.add('partial-map-editing');
            }
            stepsRow.appendChild(card);
        }
    });

    for (let i = 0; i < PHANTOM_BUFFER; i++) {
        stepsRow.appendChild(createPhantomStep(i));
    }

    topRows.appendChild(stepsRow);

    // Slices (releases) - render below steps. Complete slices are drawn after the others, under a
    // separator. Only where they are drawn changes: the order of the slices in the map stays as it is.
    const completeSlices = [];
    _state.slices.forEach((slice, index) => {
        if (isCompleteSlice(slice)) completeSlices.push([slice, index]);
        else bodyEl.appendChild(createSliceContainer(slice, index));
    });
    if (completeSlices.length > 0) {
        const separator = document.createElement('div');
        separator.className = 'complete-slices-separator';
        const label = document.createElement('span');
        label.textContent = 'Complete';
        separator.appendChild(label);
        bodyEl.appendChild(separator);
        completeSlices.forEach(([slice, index]) => bodyEl.appendChild(createSliceContainer(slice, index)));
    }

    return [mapTopEl, bodyEl];
};

export const render = () => {
    // A redraw in the middle of a drag takes the dragged card from under the pointer, and the drop
    // is lost. So a redraw asked for during a drag, by a change from someone else, waits for the drop.
    if (_dragInProgress) {
        _redrawWaiting = true;
        return;
    }
    _redrawWaiting = false;
    markBigMap();
    // Save focused textarea before clearing DOM
    let savedFocus = null;
    const active = document.activeElement;
    if (active && active.tagName === 'TEXTAREA') {
        const card = active.closest('.story-card');
        const step = active.closest('.step');

        if (card && card.dataset.storyId) {
            savedFocus = {
                selector: `.story-card[data-story-id="${card.dataset.storyId}"] .story-text`,
                selStart: active.selectionStart || 0,
                selEnd: active.selectionEnd || 0
            };
        } else if (step && step.dataset.columnId) {
            savedFocus = {
                selector: `.step[data-column-id="${step.dataset.columnId}"] .step-text`,
                selStart: active.selectionStart || 0,
                selEnd: active.selectionEnd || 0
            };
        }
    }

    // Preserve scroll position across DOM rebuild
    const savedScrollLeft = _dom.storyMapWrapper.scrollLeft;
    const savedScrollTop = _dom.storyMapWrapper.scrollTop;

    // Preserve hover state across DOM rebuild (prevents button flicker on remote edits)
    const hoveredCard = _dom.storyMap.querySelector('.story-card:hover');
    const hoveredStep = _dom.storyMap.querySelector('.step:hover');
    let savedHover = null;
    if (hoveredCard && hoveredCard.dataset.storyId) {
        savedHover = { sel: `.story-card[data-story-id="${hoveredCard.dataset.storyId}"]` };
    } else if (hoveredStep && hoveredStep.dataset.columnId) {
        savedHover = { sel: `.step[data-column-id="${hoveredStep.dataset.columnId}"]` };
    }

    // Apply partial editing class for dimming
    _dom.storyMap.classList.toggle('partial-editing', !!partialMapEditState.activeId);

    const keeping = canKeep();
    let topRows;
    if (keeping) {
        // Build with stand-ins for the cards and steps that have not changed, then bring the page
        // into line with what was built (see keep.js)
        let parts;
        startKeeping(_dom.storyMap);
        try { parts = buildMapParts(); } finally { stopKeeping(); }
        topRows = mapTop(_dom.storyMap).firstElementChild;
        sync(topRows, parts[0].firstElementChild);
        sync(mapBody(_dom.storyMap), parts[1]);
    } else {
        _dom.storyMap.classList.add('notransition');
        _dom.storyMap.innerHTML = '';
        const [mapTopEl, bodyEl] = buildMapParts();
        topRows = mapTopEl.firstElementChild;
        _dom.storyMap.append(mapTopEl, bodyEl);
    }
    _drawn = { mapId: _state.mapId, plain: isPlain() };

    // The top part holds its zoomed height, and keeps it as the rows grow while editing
    fitMapTop(_dom.storyMap);
    topRowsObserver ??= new ResizeObserver(() => fitMapTop(_dom.storyMap));
    topRowsObserver.disconnect();
    topRowsObserver.observe(topRows);

    // Restore scroll position
    _dom.storyMapWrapper.scrollLeft = savedScrollLeft;
    _dom.storyMapWrapper.scrollTop = savedScrollTop;

    // Initialize Sortable for drag and drop (deferred to coalesce multiple renders)
    if (_sortableInitPending) cancelAnimationFrame(_sortableInitPending);
    // The new cards can't be dragged until then. The mark is for the browser tests, which would
    // otherwise press on a card in that gap, on a busy machine, and find the drag did nothing.
    delete _dom.storyMapWrapper.dataset.dragReady;
    _sortableInitPending = requestAnimationFrame(() => {
        _sortableInitPending = null;
        initSortable();
    });

    // Restore focus if user was editing
    if (savedFocus) {
        const textarea = _dom.storyMap.querySelector(savedFocus.selector);
        // A kept card still has the cursor where it was
        if (textarea && textarea !== document.activeElement) {
            textarea.focus();
            const len = textarea.value.length;
            const selStart = Math.min(savedFocus.selStart, len);
            const selEnd = Math.min(savedFocus.selEnd, len);
            textarea.setSelectionRange(selStart, selEnd);
        }
    }

    // Restore hover state to prevent button flicker on remote edits
    if (savedHover) {
        const el = _dom.storyMap.querySelector(savedHover.sel);
        if (el && !el.classList.contains('card-hovered')) {
            el.classList.add('card-hovered');
            el.addEventListener('mouseleave', () => el.classList.remove('card-hovered'), { once: true });
        }
    }

    if (!keeping) {
        _dom.storyMap.offsetHeight; // force reflow to flush no-transition state
        _dom.storyMap.classList.remove('notransition');
    }

    uiRenderLegend();
    uiRenderPartialsList();
    _notepadUpdate();
    updateSelectionUI();

    if (window.__redrawCheck) checkRedraw();
};

let topRowsObserver = null;

// What the last redraw put on the page: for which map, and whether it was the plain map, with no
// partial being edited or shown expanded
let _drawn = null;
const isPlain = () => !partialMapEditState.activeId && partialMapEditState.expandedIds.size === 0;

// Which redraw to use. 'keep' keeps the cards and steps that have not changed (see keep.js), and
// 'full' builds everything again. Every story map keeps. Setting the redraw item in this browser's
// storage to full switches it off there, if it misbehaves.
const redrawMode = () => (localStorage.getItem('redraw') === 'full' ? 'full' : 'keep');

// A redraw can keep what is on the page when the page shows this same map, drawn plain, and it is
// plain now. Editing a partial or showing one expanded changes every row and marks the steps, so
// those draw in full, as does the first plain redraw after them.
const canKeep = () => redrawMode() === 'keep' && isPlain() && !!_drawn?.plain && _drawn.mapId === _state.mapId
    && !!mapTop(_dom.storyMap)?.firstElementChild && !!mapBody(_dom.storyMap);

// For the browser tests: the map on the page must match the whole map built again from nothing
// (see redraw-check.js)
const checkRedraw = () => {
    const fresh = el('div');
    fresh.append(...buildMapParts());
    const difference = compareMaps(_dom.storyMap, fresh);
    if (difference) console.error(`[redraw-check] ${difference}`);
};

// Store Sortable instances to destroy on re-render
let sortableInstances = [];

// See the top of render()
let _dragInProgress = false;
let _redrawWaiting = false;
const dragStarted = () => { _dragInProgress = true; };
// Run what a drop does, then the redraw that waited for it, if the drop did not redraw itself
const afterDrag = (drop) => {
    _dragInProgress = false;
    try {
        drop();
    } finally {
        if (_redrawWaiting) render();
    }
};

// The order on the page, with what is in memory but not on the page put back in: a slice or step
// someone else added mid-drag is not drawn until the drop. Each goes before the next one that
// followed it.
// A slice marked complete, which is drawn in the complete area below the other slices
const isCompleteSlice = (slice) => !!slice.collapsed && slice.closedReason !== 'closed';

// Slices are drawn in two groups, so a drag reorders one group. Each place in the map that held a
// slice of a group gets the next slice of that group, in its new order.
const mergeSliceGroups = (drawnOrder, current) => {
    const drawn = new Set(drawnOrder);
    const complete = drawnOrder.filter(isCompleteSlice);
    const others = drawnOrder.filter(slice => !isCompleteSlice(slice));
    let c = 0, o = 0;
    return current.filter(slice => drawn.has(slice)).map(slice => isCompleteSlice(slice) ? complete[c++] : others[o++]);
};

const withUndrawn = (drawnOrder, all) => {
    const drawn = new Set(drawnOrder);
    const order = [...drawnOrder];
    all.forEach((item, i) => {
        if (drawn.has(item)) return;
        const next = all.slice(i + 1).find(other => drawn.has(other));
        order.splice(next ? order.indexOf(next) : order.length, 0, item);
    });
    return order;
};

// Safari gives every card its own layer while a card slides aside, about 140 extra on a map of
// 50 cards, and joining them each frame makes a drag stutter when the map is zoomed. So in Safari
// cards move aside without sliding unless the map is at 100%. Set as a drag starts, as zoom changes.
//
// To slide cards aside, Sortable measures every card in the column on each move of the pointer, and
// each measurement lays the page out again. On a story map of 1,750 cards, from an issue tracker import,
// each move took seconds, and one of 400 cards already drags less smoothly than a small one. So a
// story map of BIG_MAP_CARDS cards or more moves cards aside without sliding. Everything
// smaller keeps the slide.
//
// On each move Sortable also asks every column whether it is empty, so a card let go within 5px of
// an empty column still lands in it. On a big story map that check is a sixth of the drag time, so
// it goes too, and a card lands in an empty column only when the pointer is over it.
const BIG_MAP_CARDS = 300;
const countCards = () => _state.slices.reduce((cards, slice) =>
    cards + Object.values(slice.cards || {}).reduce((n, column) => n + column.length, 0), 0);
// Marks the map as big before its cards are drawn, so the browser never lays out the ones off screen
// (.big-map in styles.css)
const markBigMap = () => _dom.storyMap.classList.toggle('big-map', countCards() >= BIG_MAP_CARDS);
const isBigMap = () => _dom.storyMap.classList.contains('big-map');
const setDragAnimation = () => {
    const safariZoomed = _getIsSafari() && Math.abs(_zoomLevelGetter() - 1) > 0.001;
    const slide = safariZoomed || isBigMap() ? 0 : 150;
    for (const sortable of sortableInstances) {
        sortable.option('animation', slide);
        sortable.option('emptyInsertThreshold', isBigMap() ? 0 : 5);
    }
};
let _sortableInitPending = null;

// Edge auto-scroll while dragging cards or steps. Sortable's built-in version only reacts within 30px
// of the edge of whatever element is under the pointer, which the fixed controls and selection toolbar
// cover. This measures from the map area's edges instead and speeds up the closer you get.
let _SortableLib = null;
let autoScrollFrame = null;
let autoScrollPointer = null;
let autoScrollVerticalOnly = false;

// Cards selected from several columns keep their columns when dragged, so only up and down means
// anything. Sortable reads the pointer from these events, so holding x still keeps the dragged card
// in its column, and the drop on that column, however far the pointer drifts.
let lockedDragX = null;
const holdPointerX = (e) => Object.defineProperty(e, 'clientX', { value: lockedDragX });

const lockDragToColumn = (x) => {
    lockedDragX = x;
    window.addEventListener('pointermove', holdPointerX, true);
    window.addEventListener('mousemove', holdPointerX, true);
};

const releaseDragColumn = () => {
    lockedDragX = null;
    window.removeEventListener('pointermove', holdPointerX, true);
    window.removeEventListener('mousemove', holdPointerX, true);
};

// The other selected cards travel with the dragged one, keeping their places relative to it.
// Each frame they're put where they started plus however far the drag clone has moved, which
// allows for the map scrolling and for rows changing height under them.
let dragFollowers = [];
let dragGhostStart = null;
let dragItem = null;      // the card being dragged, which Sortable moves to show where it will land

const startDragFollowers = (ids, dragged) => {
    const draggedBox = dragged.getBoundingClientRect();
    const from = findStoryLocation(dragged.dataset.storyId);
    dragGhostStart = { left: draggedBox.left, top: draggedBox.top };
    dragItem = dragged;
    dragFollowers = ids.filter(id => id !== dragged.dataset.storyId)
        .map(id => _dom.storyMap.querySelector(`.story-card[data-story-id="${id}"]`))
        .filter(Boolean)
        .map((card) => {
            const box = card.getBoundingClientRect();
            const at = findStoryLocation(card.dataset.storyId);
            card.classList.add('multi-drag-following');
            return {
                card, left: box.left, top: box.top, x: 0, y: 0, target: null,
                columnId: at?.columnId,
                offset: at && from && at.sliceId === from.sliceId ? at.index - from.index : 0,
            };
        });
};

const makeLandingCard = (card) => {
    const pale = card.cloneNode(true);
    pale.removeAttribute('data-story-id');
    pale.className = 'story-card sortable-ghost multi-drag-landing';
    pale.style.cssText = '';
    return pale;
};

// When cards keep their columns, show a pale card in each column where that card will land,
// as Sortable does for the dragged one
const showLandingCards = () => {
    const home = dragItem?.parentElement;
    const sliceId = home?.dataset.sliceId;
    if (lockedDragX === null || !sliceId) return;
    const moving = new Set(dragFollowers.map(f => f.card.dataset.storyId));
    // The drag clone sits in the column it started from, so it isn't one of the cards there
    const staying = (column) => [...column.querySelectorAll(':scope > .story-card[data-story-id]:not(.sortable-drag)')].filter(c => !moving.has(c.dataset.storyId));
    const homeCards = staying(home);
    const level = homeCards.indexOf(dragItem);
    // With nothing below it the dragged card can't show a lower level, so the others go by where
    // they are on screen
    const atBottom = level === homeCards.length - 1;
    const middle = (card) => { const box = card.getBoundingClientRect(); return box.top + box.height / 2; };
    for (const f of dragFollowers) {
        if (f.columnId === home.dataset.columnId) continue;
        const column = _dom.storyMap.querySelector(`.story-column[data-column-id="${f.columnId}"][data-slice-id="${sliceId}"]`);
        if (!column) continue;
        const cards = staying(column);
        const reached = middle(f.card);
        // The pale card pushes down the cards after it, so measure them as if it weren't there
        const pale = f.target?.parentElement === column ? f.target : null;
        const paleBox = pale?.getBoundingClientRect();
        const scale = column.offsetWidth ? column.getBoundingClientRect().width / column.offsetWidth : 1;
        const paleSpace = paleBox ? paleBox.height + (parseFloat(getComputedStyle(column).rowGap) || 0) * scale : 0;
        const settled = (card) => middle(card) - (pale && (pale.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) ? paleSpace : 0);
        const before = (atBottom ? cards.find(card => settled(card) > reached) : cards[Math.max(0, level + f.offset)])
            ?? column.querySelector(':scope > .btn-add-story');
        f.target ??= makeLandingCard(f.card);
        if (f.target.parentElement !== column || f.before !== before) {
            f.before = before;
            column.insertBefore(f.target, before);
        }
    }
};

// Where the pale cards show each card landing: the card it goes above, or null at the bottom. Also
// says whether any of them is going somewhere new, as the dragged card itself may not have moved.
const readLandings = () => {
    const moving = new Set(dragFollowers.map(f => f.card.dataset.storyId));
    const nextStaying = (card) => {
        let next = card.nextElementSibling;
        while (next && (!next.dataset.storyId || moving.has(next.dataset.storyId))) next = next.nextElementSibling;
        return next;
    };
    const landings = {};
    let changed = false;
    for (const f of dragFollowers) {
        if (!f.target?.parentElement) continue;
        const next = nextStaying(f.target);
        landings[f.card.dataset.storyId] = next?.dataset.storyId ?? null;
        if (f.target.parentElement !== f.card.parentElement || next !== nextStaying(f.card)) changed = true;
    }
    return { landings, changed };
};

const moveDragFollowers = () => {
    const ghost = _SortableLib?.ghost;
    if (!ghost || !dragGhostStart || !dragFollowers.length) return;
    showLandingCards();
    const now = ghost.getBoundingClientRect();
    const scale = ghost.offsetWidth ? now.width / ghost.offsetWidth : 1;
    for (const f of dragFollowers) {
        const box = f.card.getBoundingClientRect();
        f.x += f.left + now.left - dragGhostStart.left - box.left;
        f.y += f.top + now.top - dragGhostStart.top - box.top;
        f.card.style.transform = `translate(${f.x / scale}px, ${f.y / scale}px)`;
    }
};

const stopDragFollowers = () => {
    for (const { card, target } of dragFollowers) {
        card.classList.remove('multi-drag-following');
        card.style.transform = '';
        target?.remove();
    }
    dragFollowers = [];
    dragGhostStart = null;
    dragItem = null;
};

const trackDragPointer = (e) => {
    const point = e.touches ? e.touches[0] : e;
    if (point) autoScrollPointer = { x: point.clientX, y: point.clientY };
};

const noSelecting = (e) => e.preventDefault();

const stopDragAutoScroll = () => {
    document.body.classList.remove('dragging-cards');
    document.removeEventListener('selectstart', noSelecting, true);
    document.removeEventListener('mousemove', trackDragPointer, true);
    document.removeEventListener('touchmove', trackDragPointer, true);
    if (autoScrollFrame) cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = null;
    autoScrollPointer = null;
    autoScrollVerticalOnly = false;
};

const autoScrollTick = () => {
    // Stop if the drag ended without an onEnd (e.g. a re-render destroyed the Sortable mid-drag)
    if (!_SortableLib?.active) { stopDragAutoScroll(); releaseDragColumn(); stopDragFollowers(); return; }
    autoScrollFrame = requestAnimationFrame(autoScrollTick);
    moveDragFollowers();
    if (!autoScrollPointer) return;

    const wrapper = _dom.storyMapWrapper;
    const rect = wrapper.getBoundingClientRect();
    const { x, y } = autoScrollPointer;
    const speed = edgeScroll(rect, x, y);
    const dx = lockedDragX === null && !autoScrollVerticalOnly ? speed.dx : 0;
    const dy = speed.dy;
    if (!dx && !dy) return;

    // The drag clone sits inside the zoomed map, so it scrolls with it. Measure how far it moved
    // on screen and shift it back under the pointer (in its own, zoom-scaled units).
    const ghost = _SortableLib.ghost;
    const before = ghost?.getBoundingClientRect();
    wrapper.scrollLeft += dx;
    wrapper.scrollTop += dy;
    if (ghost && before) {
        const after = ghost.getBoundingClientRect();
        const moveX = after.left - before.left;
        const moveY = after.top - before.top;
        if (moveX || moveY) {
            const scale = ghost.offsetWidth ? after.width / ghost.offsetWidth : 1;
            const current = getComputedStyle(ghost).transform;
            const matrix = new DOMMatrix(current === 'none' ? undefined : current);
            matrix.e -= moveX / scale;
            matrix.f -= moveY / scale;
            ghost.style.transform = matrix.toString();
        }
    }
};

// verticalOnly: for a slice, which only moves up and down. Its handle sits by the left edge, so
// scrolling sideways as well would slide the story map away while the slice is held.
const startDragAutoScroll = ({ verticalOnly = false } = {}) => {
    stopDragAutoScroll();
    autoScrollVerticalOnly = verticalOnly;
    // A drag that starts on a card's text would go on selecting text in the cards it passes over,
    // most visibly in Safari, so text can't be selected until the drag ends (see styles.css)
    document.body.classList.add('dragging-cards');
    document.addEventListener('selectstart', noSelecting, true);
    window.getSelection()?.removeAllRanges();
    if (document.activeElement?.matches?.('#storyMap textarea')) document.activeElement.blur();
    for (const field of document.querySelectorAll('#storyMap textarea')) {
        if (field.selectionStart !== field.selectionEnd) field.setSelectionRange(field.selectionEnd, field.selectionEnd);
    }
    document.addEventListener('mousemove', trackDragPointer, true);
    document.addEventListener('touchmove', trackDragPointer, { capture: true, passive: true });
    autoScrollFrame = requestAnimationFrame(autoScrollTick);
};

export const initSortable = async () => {
    await attachSortable();
    // Settled, unless a redraw has asked for another round
    if (!_sortableInitPending) _dom.storyMapWrapper.dataset.dragReady = '';
};

const attachSortable = async () => {
    const Sortable = await _ensureSortable();
    _SortableLib = Sortable;

    // Destroy previous instances
    sortableInstances.forEach(s => s.destroy());
    sortableInstances = [];

    // A drag that was under way has just been cut short, with no drop to run the waiting redraw
    if (_dragInProgress) {
        _dragInProgress = false;
        if (_redrawWaiting) {
            render();
            return;
        }
    }

    // Don't enable drag-drop if map is locked
    if (!_isMapEditable()) {
        return;
    }

    const isSafari = _getIsSafari();

    // Make story cards sortable within and between columns
    document.querySelectorAll('.story-column:not(.phantom-column):not(.partial-map-ref-cell):not(.partial-map-preview-col)').forEach(column => {
        const sortable = Sortable.create(column, {
            group: 'cards',
            animation: 150,
            forceFallback: true,
            delay: 150,
            delayOnTouchOnly: true,
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            dragClass: 'sortable-drag',
            filter: '.btn-add-story, .btn-expand, .btn-options, .options-menu',
            preventOnFilter: false,
            scroll: false, // replaced by startDragAutoScroll
            // Added on grab so Sortable's drag clone includes it; CSS only shows it on the clone
            onChoose: (evt) => {
                setDragAnimation();
                const ids = getMultiDragIds(evt.item.dataset.storyId);
                if (ids) evt.item.appendChild(el('span', 'multi-drag-badge', { text: `${ids.length}` }));
                if (ids && keepsColumns(ids.map(findStoryLocation).filter(Boolean))) {
                    const box = evt.item.getBoundingClientRect();
                    lockDragToColumn(evt.originalEvent?.clientX ?? box.left + box.width / 2);
                }
            },
            onUnchoose: (evt) => {
                evt.item.querySelector('.multi-drag-badge')?.remove();
                releaseDragColumn();
            },
            // A selection that keeps its columns can only land in a slice
            onMove: (evt) => lockedDragX === null || !!evt.to.dataset.sliceId,
            onStart: (evt) => {
                dragStarted();
                startDragAutoScroll();
                const multiIds = getMultiDragIds(evt.item.dataset.storyId);
                if (multiIds) startDragFollowers(multiIds, evt.item);
                if (_broadcastDragStart) {
                    const storyId = evt.item.dataset.storyId;
                    const sliceId = evt.from.dataset.sliceId;
                    const columnId = evt.from.dataset.columnId;
                    const rowType = evt.from.dataset.rowType;
                    let story;
                    if (rowType === 'users') {
                        story = _state.users[columnId]?.find(s => s.id === storyId);
                    } else if (rowType === 'activities') {
                        story = _state.activities[columnId]?.find(s => s.id === storyId);
                    } else {
                        const slice = _state.slices.find(s => s.id === sliceId);
                        story = slice?.cards[columnId]?.find(s => s.id === storyId);
                    }
                    _broadcastDragStart({ type: 'story', storyId, color: shownColorOf(story) });
                }
            },
            onEnd: (evt) => afterDrag(() => {
                stopDragAutoScroll();
                if (_broadcastDragEnd) _broadcastDragEnd();
                const { landings, changed: followersMoved } = readLandings();
                stopDragFollowers();
                // If a pinch gesture is active, revert the card to its original position
                if (_getIsPinching && _getIsPinching()) {
                    const ref = evt.from.children[evt.oldIndex];
                    evt.from.insertBefore(evt.item, ref || null);
                    return;
                }
                const storyId = evt.item.dataset.storyId;
                const fromColumnId = evt.from.dataset.columnId;
                const fromSliceId = evt.from.dataset.sliceId;
                const fromRowType = evt.from.dataset.rowType || null;
                const toColumnId = evt.to.dataset.columnId;
                const toSliceId = evt.to.dataset.sliceId;
                const toRowType = evt.to.dataset.rowType || null;
                const toIndex = evt.newIndex;

                if (followersMoved || fromColumnId !== toColumnId || fromSliceId !== toSliceId || fromRowType !== toRowType || evt.oldIndex !== evt.newIndex) {
                    const multiIds = getMultiDragIds(storyId);
                    if (multiIds && moveSelectedCards(multiIds, evt.item, toColumnId, toSliceId, toRowType, landings)) {
                        // The browser can still fire a click on the dropped card, which would reset the selection
                        const swallowClick = (e) => { e.preventDefault(); e.stopPropagation(); };
                        document.addEventListener('click', swallowClick, true);
                        setTimeout(() => document.removeEventListener('click', swallowClick, true), 0);
                    } else {
                        moveStory(storyId, fromColumnId, fromSliceId, toColumnId, toSliceId, toIndex, fromRowType, toRowType);
                    }
                }
            })
        });
        sortableInstances.push(sortable);
    });

    // Make release slices sortable (not backbone rows)
    const sliceContainers = document.querySelectorAll('.slice-container');
    if (sliceContainers.length > 0) {
        const sortable = Sortable.create(mapBody(_dom.storyMap), {
            animation: 150,
            handle: '.slice-drag-handle',
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            dragClass: 'sortable-drag',
            draggable: '.slice-container',
            // The browser's own drag and drop scrolls any way it likes when the pointer is near an
            // edge, and the handle is always by the left one, so the drag is drawn by Sortable
            forceFallback: true,
            scroll: false, // replaced by startDragAutoScroll, up and down only
            onStart: () => { dragStarted(); startDragAutoScroll({ verticalOnly: true }); },
            // A slice stays on its side of the separator: only marking it complete, or opening it
            // again, moves it across
            onMove: (evt) => {
                const sliceOf = (el) => _state.slices.find(s => s.id === el.dataset.sliceId);
                const dragged = sliceOf(evt.dragged), related = sliceOf(evt.related);
                return !dragged || !related || isCompleteSlice(dragged) === isCompleteSlice(related);
            },
            onEnd: () => { stopDragAutoScroll(); afterDrag(() => {
                const sliceContainers = _dom.storyMap.querySelectorAll('.slice-container');

                const newSliceOrder = withUndrawn(mergeSliceGroups([...sliceContainers].map(el =>
                    _state.slices.find(s => s.id === el.dataset.sliceId)
                ).filter(Boolean), _state.slices), _state.slices);

                const orderChanged = newSliceOrder.some((slice, i) => slice.id !== _state.slices[i]?.id);
                if (!orderChanged) return;

                _pushUndo();
                _state.slices = newSliceOrder;
                _logEvent?.('Reordered slices');
                _renderAndSave();
            }); }
        });
        sortableInstances.push(sortable);
    }

    // Make steps (columns) sortable - moves entire column
    const stepsRow = document.querySelector('.steps-row');
    if (stepsRow) {
        let isDragging = false;
        let dragColumnId = null;
        let columnStartX = new Map();
        let startScrollLeft = 0;
        let animFrame = null;

        const captureStartPositions = () => {
            columnStartX.clear();
            startScrollLeft = _dom.storyMapWrapper.scrollLeft;
            _state.columns.forEach(col => {
                const firstStoryCol = document.querySelector(`.story-column[data-column-id="${col.id}"]`);
                if (firstStoryCol) {
                    columnStartX.set(col.id, firstStoryCol.getBoundingClientRect().left);
                }
            });
        };

        const updateColumnPositions = () => {
            if (!isDragging) return;

            stepsRow.querySelectorAll('.step').forEach(step => {
                const columnId = step.dataset.columnId;
                const startX = columnStartX.get(columnId);
                if (startX === undefined) return;

                const stepRect = step.getBoundingClientRect();
                // Auto-scroll moves the step and its cards together, so add the scroll back in
                const deltaX = stepRect.left - startX + (_dom.storyMapWrapper.scrollLeft - startScrollLeft);

                document.querySelectorAll(`.story-column[data-column-id="${columnId}"]`).forEach(el => {
                    el.style.transform = `translateX(${deltaX}px)`;
                });
            });

            animFrame = requestAnimationFrame(updateColumnPositions);
        };

        const sortable = Sortable.create(stepsRow, {
            animation: 150,
            forceFallback: true,
            handle: '.step-drag-handle',
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            dragClass: 'sortable-drag',
            draggable: '.step',
            filter: '.steps-row-spacer, .phantom-step, .partial-map-ref, .partial-map-preview-col',
            scroll: false, // replaced by startDragAutoScroll
            onStart: (evt) => {
                dragStarted();
                setDragAnimation();
                startDragAutoScroll();
                isDragging = true;
                dragColumnId = evt.item.dataset.columnId;
                captureStartPositions();

                if (_broadcastDragStart) {
                    const col = _state.columns.find(c => c.id === dragColumnId);
                    _broadcastDragStart({ type: 'column', columnId: dragColumnId, color: col?.color || '#86efac' });
                }

                evt.item.classList.add('column-being-dragged');
                document.querySelectorAll(`.story-column[data-column-id="${dragColumnId}"] .story-card`).forEach(card => {
                    card.classList.add('column-being-dragged');
                });

                animFrame = requestAnimationFrame(updateColumnPositions);
            },
            onEnd: () => afterDrag(() => {
                stopDragAutoScroll();
                if (_broadcastDragEnd) _broadcastDragEnd();
                isDragging = false;

                if (animFrame) {
                    cancelAnimationFrame(animFrame);
                    animFrame = null;
                }

                document.querySelectorAll('.story-column').forEach(el => {
                    el.style.transform = '';
                });
                document.querySelectorAll('.column-being-dragged').forEach(el => {
                    el.classList.remove('column-being-dragged');
                });

                const stepElements = stepsRow.querySelectorAll('.step, .step-placeholder, .partial-map-ref');
                const visibleOrder = [...stepElements].map(el =>
                    _state.columns.find(c => c.id === el.dataset.columnId)
                ).filter(Boolean);

                // Re-insert hidden columns (e.g. _editingHidden ref cols) at their original positions
                const visibleIds = new Set(visibleOrder.map(c => c.id));
                const newOrder = [...visibleOrder];
                _state.columns.forEach((col, i) => {
                    if (!visibleIds.has(col.id)) {
                        // Find insertion point: right before the next visible column that was after it
                        const nextVisible = _state.columns.slice(i + 1).find(c => visibleIds.has(c.id));
                        const insertAt = nextVisible ? newOrder.indexOf(nextVisible) : newOrder.length;
                        newOrder.splice(insertAt, 0, col);
                    }
                });

                const orderChanged = newOrder.some((col, i) => col.id !== _state.columns[i]?.id);
                if (!orderChanged) {
                    dragColumnId = null;
                    return;
                }

                _pushUndo();
                _state.columns = newOrder;
                _logEvent?.('Reordered steps');
                dragColumnId = null;
                _renderAndSave();
            })
        });
        sortableInstances.push(sortable);
    }
};

// =============================================================================
// Column Selection & Duplication
// =============================================================================

import { createColumn as _createColumn, createStory as _createStory, createSlice as _createSlice, selection, clearSelection } from '/src/core/state.js';

export const handleColumnSelection = (columnId, shiftKey, cardInfo = { type: 'step' }) => {
    if (!_isMapEditable()) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;

    if (shiftKey && selection.anchorId) {
        // Check if the target card is already selected (toggle off)
        const isAlreadySelected = selection.clickedCards.some(c =>
            c.columnId === columnId && c.type === cardInfo.type &&
            (c.type === 'step' || c.storyId === cardInfo.storyId)
        );

        if (isAlreadySelected && columnId !== selection.anchorId) {
            // Remove the card from selection
            selection.clickedCards = selection.clickedCards.filter(c =>
                !(c.columnId === columnId && c.type === cardInfo.type &&
                  (c.type === 'step' || c.storyId === cardInfo.storyId))
            );
            selection.columnIds = selection.columnIds.filter(id => id !== columnId);
            if (selection.clickedCards.length === 0) { clearSelection(); }
        } else {
            const anchorIdx = _state.columns.findIndex(c => c.id === selection.anchorId);
            const targetIdx = _state.columns.findIndex(c => c.id === columnId);
            if (anchorIdx === -1 || targetIdx === -1) return;

            // Extend range to cover existing selection + new target
            const currentIndices = selection.columnIds.map(id => _state.columns.findIndex(c => c.id === id)).filter(i => i !== -1);
            currentIndices.push(anchorIdx, targetIdx);
            const start = Math.min(...currentIndices);
            const end = Math.max(...currentIndices);
            selection.columnIds = _state.columns.slice(start, end + 1).map(c => c.id);

            // Rebuild clickedCards based on anchor card type
            const anchorCard = selection.clickedCards.find(c => c.columnId === selection.anchorId);
            const anchorType = anchorCard?.type || 'step';

            if (anchorType === 'step') {
                // Step mode: every column in range gets a step entry
                selection.clickedCards = selection.columnIds.map(colId => ({ columnId: colId, type: 'step' }));
            } else {
                // Story mode: keep previous clickedCards within range, add new target
                const rangeColIds = new Set(selection.columnIds);
                const kept = selection.clickedCards.filter(c => rangeColIds.has(c.columnId));
                const alreadyPresent = kept.some(c =>
                    c.columnId === columnId && c.type === cardInfo.type &&
                    (c.type === 'step' || c.storyId === cardInfo.storyId)
                );
                if (!alreadyPresent) {
                    kept.push({ columnId, ...cardInfo });
                }
                selection.clickedCards = kept;
            }
        }
    } else {
        if (selection.columnIds.length === 1 && selection.columnIds[0] === columnId) {
            clearSelection();
        } else {
            selection.columnIds = [columnId];
            selection.anchorId = columnId;
            selection.clickedCards = [{ columnId, ...cardInfo }];
        }
    }

    updateSelectionUI();
};

const createSplitButton = (btnClass, modes, onModeChange) => {
    const splitBtn = el('div', 'selection-toolbar-split');
    let activeAction = modes[0].action;
    const setMainLabel = (mode) => {
        if (mode.html) mainBtn.innerHTML = mode.html;
        else mainBtn.textContent = mode.label;
    };
    const mainBtn = el('button', btnClass);
    if (modes[0].html) mainBtn.innerHTML = modes[0].html;
    else mainBtn.textContent = modes[0].label;
    mainBtn.addEventListener('click', () => activeAction());
    const arrowBtn = el('button', 'selection-toolbar-split-arrow ' + btnClass + '-arrow', { html: '&#9662;' });
    const dropdown = el('div', 'selection-toolbar-split-menu');

    modes.forEach((mode, i) => {
        const option = el('button', 'selection-toolbar-split-option', { text: mode.label });
        if (mode.action === activeAction) option.classList.add('active');
        option.addEventListener('click', () => {
            activeAction = mode.action;
            setMainLabel(mode);
            dropdown.querySelectorAll('.selection-toolbar-split-option').forEach(o => o.classList.remove('active'));
            option.classList.add('active');
            dropdown.classList.remove('visible');
            if (onModeChange) onModeChange(i);
        });
        dropdown.appendChild(option);
    });

    arrowBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        // Close any other open split menus
        document.querySelectorAll('.selection-toolbar-split-menu.visible').forEach(m => {
            if (m !== dropdown) m.classList.remove('visible');
        });
        const opening = !dropdown.classList.contains('visible');
        dropdown.classList.toggle('visible');
        if (opening) {
            const close = (ev) => {
                if (!splitBtn.contains(ev.target)) {
                    dropdown.classList.remove('visible');
                    document.removeEventListener('click', close);
                }
            };
            setTimeout(() => document.addEventListener('click', close), 0);
        }
    });
    splitBtn.append(mainBtn, arrowBtn, dropdown);
    return splitBtn;
};

const updateSelectionHighlights = () => {
    document.querySelectorAll('.column-selected').forEach(elem => elem.classList.remove('column-selected'));
    document.querySelectorAll('.card-selected').forEach(elem => elem.classList.remove('card-selected'));

    const allClicksAreSteps = selection.clickedCards.length > 0 && selection.clickedCards.every(c => c.type === 'step');

    for (const card of selection.clickedCards) {
        if (card.type === 'step') {
            const step = _dom.storyMap.querySelector(`.step[data-column-id="${card.columnId}"], .step-placeholder[data-column-id="${card.columnId}"]`);
            if (step) step.classList.add('column-selected');
        } else if (card.type === 'story' && card.storyId) {
            const storyCard = _dom.storyMap.querySelector(`.story-card[data-story-id="${card.storyId}"]`);
            if (storyCard) storyCard.classList.add('card-selected');
        }
    }

    // Faint column background only when column-level action is active
    if (selection.columnHighlight) {
        for (const colId of selection.columnIds) {
            const step = _dom.storyMap.querySelector(`.step[data-column-id="${colId}"], .step-placeholder[data-column-id="${colId}"]`);
            if (step) step.classList.add('column-selected');
            _dom.storyMap.querySelectorAll(`.story-column[data-column-id="${colId}"]`).forEach(elem => {
                elem.classList.add('column-selected');
            });
        }
    }
};

let _preserveToolbar = false;
export const setPreserveToolbar = (v) => { _preserveToolbar = v; };

export const updateSelectionUI = () => {
    const validColumnIds = new Set(_state.columns.map(c => c.id));
    selection.columnIds = selection.columnIds.filter(id => validColumnIds.has(id));
    selection.clickedCards = selection.clickedCards.filter(c => validColumnIds.has(c.columnId));
    if (selection.columnIds.length === 0) { selection.anchorId = null; }

    updateSelectionHighlights();

    if (_preserveToolbar) { _preserveToolbar = false; return; }
    document.querySelector('.selection-toolbar')?.remove();

    if (selection.columnIds.length > 0 && !window.matchMedia('(pointer: coarse)').matches) {
        const count = selection.columnIds.length;
        const cardCount = selection.clickedCards.length;
        const columnsText = `${count} column${count > 1 ? 's' : ''}`;
        const toolbar = el('div', 'selection-toolbar');
        const label = el('span', 'selection-toolbar-label', {
            text: cardCount ? `${cardCount} card${cardCount > 1 ? 's' : ''}, ${columnsText} selected` : `${columnsText} selected`
        });

        const items = [label];

        if (count === 1 && cardCount <= 1) {
            const hint = el('span', 'selection-toolbar-hint', { text: 'Shift+click for more' });
            items.push(hint);
        }

        // Create Map Partial / Replace with Partial split button (when 2+ non-ref columns selected, not editing a partial)
        if (!partialMapEditState.activeId) {
            const selectedCols = _state.columns.filter(c => selection.columnIds.includes(c.id));
            const nonRefSelected = selectedCols.filter(c => !c.partialMapId);
            if (nonRefSelected.length >= 2) {
                const nonRefIds = nonRefSelected.map(c => c.id);
                const partialIcon = '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="7" height="7" rx="1" fill="#fef08a" stroke="#d4aa00" stroke-width="1"/><rect x="14" y="3" width="7" height="7" rx="1" fill="#fecdd3" stroke="#e88a9a" stroke-width="1"/><rect x="3" y="14" width="7" height="7" rx="1" fill="#a5f3fc" stroke="#67c5d6" stroke-width="1"/><rect x="14" y="14" width="7" height="7" rx="1" fill="#14b8a6" stroke="#0d9488" stroke-width="1"/></svg>';
                const modes = [
                    { label: 'Create Map Partial', html: partialIcon + 'Create Map Partial', action: async () => {
                        const name = await showPrompt('Name this Map Partial:');
                        if (name === null) return;
                        if (_createPartialMap) _createPartialMap(name || 'Untitled', nonRefIds);
                    }},
                ];
                _state.partialMaps.forEach(pm => {
                    modes.push({ label: `Replace with "${pm.name}"`, html: partialIcon + `Replace with "${escHtml(pm.name)}"`, action: () => {
                        if (_replaceWithPartial) _replaceWithPartial(pm.id, nonRefIds);
                    }});
                });
                items.push(createSplitButton('selection-toolbar-partial', modes));
            }
        }

        const cardS = cardCount > 1 ? 's' : '';
        const s = count > 1 ? 's' : '';
        const onColumnModeChange = (modeIndex) => {
            selection.columnHighlight = modeIndex === 1;
            updateSelectionHighlights();
        };
        items.push(createSplitButton('selection-toolbar-duplicate', [
            { label: `Duplicate Card${cardS}`, action: duplicateCards },
            { label: `Duplicate Column${s}`, action: duplicateColumns },
        ], onColumnModeChange));

        items.push(createSplitButton('selection-toolbar-delete', [
            { label: `Delete Card${cardS}`, action: deleteSelectedCards },
            { label: `Delete Column${s}`, action: deleteSelectedColumns },
        ], onColumnModeChange));

        // Detect common color/status across selected cards
        const rows = rowsById();
        const selectedColors = new Set();
        const selectedStatuses = new Set();
        for (const card of selection.clickedCards) {
            const item = getItemForCard(card);
            if (item) {
                selectedColors.add(shownColorOf(item, rows));
                selectedStatuses.add(item.status || null);
            }
        }
        const commonColor = selectedColors.size === 1 ? [...selectedColors][0] : undefined;
        const commonStatus = selectedStatuses.size === 1 ? [...selectedStatuses][0] : undefined;

        // Bulk Color button
        const colorGroup = el('div', 'selection-toolbar-dropdown-group');
        const colorBtn = el('button', 'selection-toolbar-action selection-toolbar-color', { text: 'Color' });
        const colorDropdown = el('div', 'selection-toolbar-dropdown');
        const noneColorSwatch = el('button', 'selection-toolbar-color-swatch selection-toolbar-swatch-none', { text: '\u00d7', title: 'None' });
        noneColorSwatch.addEventListener('click', () => { bulkChangeColor(null); colorDropdown.classList.remove('visible'); });
        colorDropdown.appendChild(noneColorSwatch);
        Object.entries(CARD_COLORS).forEach(([name, hex]) => {
            const swatch = el('button', 'selection-toolbar-color-swatch', { title: name });
            swatch.style.backgroundColor = hex;
            markLegendSwatch(swatch, name, hex);
            if (commonColor === hex) swatch.classList.add('swatch-active');
            swatch.addEventListener('click', () => { bulkChangeColor(hex); colorDropdown.classList.remove('visible'); });
            colorDropdown.appendChild(swatch);
        });
        colorBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.selection-toolbar-dropdown.visible').forEach(d => { if (d !== colorDropdown) d.classList.remove('visible'); });
            colorDropdown.classList.toggle('visible');
        });
        colorGroup.append(colorBtn, colorDropdown);
        items.push(colorGroup);

        // Bulk Status button
        const statusGroup = el('div', 'selection-toolbar-dropdown-group');
        const statusBtn = el('button', 'selection-toolbar-action selection-toolbar-status', { text: 'Status' });
        const statusDropdown = el('div', 'selection-toolbar-dropdown selection-toolbar-status-dropdown');
        const noneRow = el('button', 'selection-toolbar-status-row');
        if (commonStatus === null) noneRow.classList.add('active');
        const noneDot = el('span', 'selection-toolbar-status-dot');
        noneDot.style.backgroundColor = '#555';
        noneRow.append(noneDot, el('span', null, { text: 'No Status' }));
        noneRow.addEventListener('click', () => { bulkChangeStatus(null); statusDropdown.classList.remove('visible'); });
        statusDropdown.appendChild(noneRow);
        Object.entries(STATUS_OPTIONS).forEach(([key, { label, color }]) => {
            const row = el('button', 'selection-toolbar-status-row');
            if (commonStatus === key) row.classList.add('active');
            const dot = el('span', 'selection-toolbar-status-dot');
            dot.style.backgroundColor = color;
            row.append(dot, el('span', null, { text: label }));
            row.addEventListener('click', () => { bulkChangeStatus(key); statusDropdown.classList.remove('visible'); });
            statusDropdown.appendChild(row);
        });
        statusBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.selection-toolbar-dropdown.visible').forEach(d => { if (d !== statusDropdown) d.classList.remove('visible'); });
            statusDropdown.classList.toggle('visible');
        });
        statusGroup.append(statusBtn, statusDropdown);
        items.push(statusGroup);

        // Bulk Tags button
        const tagsGroup = el('div', 'selection-toolbar-dropdown-group');
        const tagsBtn = el('button', 'selection-toolbar-action selection-toolbar-tags', { text: 'Tags' });
        const tagsDropdown = el('div', 'selection-toolbar-dropdown selection-toolbar-tags-dropdown');

        const buildTagsDropdown = () => {
            tagsDropdown.innerHTML = '';

            // Scrollable container for tag sections
            const scrollArea = el('div', 'selection-toolbar-tags-scroll');

            // Collect tags currently on selected cards
            const selectedTags = new Map();
            for (const card of selection.clickedCards) {
                const item = getItemForCard(card);
                if (item?.tags) item.tags.forEach(t => selectedTags.set(t, (selectedTags.get(t) || 0) + 1));
            }
            const totalSelected = selection.clickedCards.length;

            // Show tags already on selection (with remove)
            if (selectedTags.size > 0) {
                const currentSection = el('div', 'selection-toolbar-tags-section');
                for (const [tag, count] of selectedTags) {
                    const row = el('div', 'selection-toolbar-tag-row');
                    const label = el('span', 'selection-toolbar-tag-label', {
                        text: count < totalSelected ? `${tag} (${count})` : tag
                    });
                    const removeBtn = el('button', 'selection-toolbar-tag-remove', { text: '\u00d7', title: 'Remove from selected' });
                    removeBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        bulkRemoveTag(tag);
                        buildTagsDropdown();
                    });
                    row.append(label, removeBtn);
                    currentSection.appendChild(row);
                }
                scrollArea.appendChild(currentSection);
                scrollArea.appendChild(el('div', 'selection-toolbar-tags-divider'));
            }

            // Show all map tags to add
            const allTags = getAllTagsInMap().filter(t => !selectedTags.has(t) || selectedTags.get(t) < totalSelected);
            if (allTags.length > 0) {
                const addSection = el('div', 'selection-toolbar-tags-section');
                allTags.forEach(tag => {
                    const btn = el('button', 'selection-toolbar-tag-option', { text: tag });
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        bulkAddTag(tag);
                        buildTagsDropdown();
                    });
                    addSection.appendChild(btn);
                });
                scrollArea.appendChild(addSection);
            }

            tagsDropdown.appendChild(scrollArea);

            // Input to add a new tag (pinned at bottom)
            const inputRow = el('div', 'selection-toolbar-tag-input-row');
            const tagInput = el('input', 'selection-toolbar-tag-input');
            tagInput.type = 'text';
            tagInput.placeholder = 'New tag...';
            tagInput.addEventListener('click', (e) => e.stopPropagation());
            tagInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    bulkAddTag(tagInput.value);
                    buildTagsDropdown();
                }
            });
            inputRow.appendChild(tagInput);
            tagsDropdown.appendChild(inputRow);
        };

        tagsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.selection-toolbar-dropdown.visible').forEach(d => { if (d !== tagsDropdown) d.classList.remove('visible'); });
            const opening = !tagsDropdown.classList.contains('visible');
            tagsDropdown.classList.toggle('visible');
            if (opening) {
                buildTagsDropdown();
                requestAnimationFrame(() => {
                    tagsDropdown.querySelector('.selection-toolbar-tag-input')?.focus();
                });
            } else {
                _preserveToolbar = true;
                _renderAndSave();
            }
        });
        tagsGroup.append(tagsBtn, tagsDropdown);
        items.push(tagsGroup);

        const clearBtn = el('button', 'selection-toolbar-clear', { text: '\u00d7' });
        clearBtn.addEventListener('click', () => {
            clearSelection();
            updateSelectionUI();
        });
        items.push(clearBtn);

        toolbar.append(...items);
        document.body.appendChild(toolbar);
    }
};

// Defaults to the selected columns; the context menu passes a single column
export const duplicateColumns = (columnIds = selection.columnIds) => {
    if (columnIds.length === 0) return;
    if (!_isMapEditable()) return;

    // Snapshot column IDs in state.columns order (exclude ref columns)
    const selectedIds = _state.columns
        .filter(c => columnIds.includes(c.id) && !c.partialMapId)
        .map(c => c.id);

    if (selectedIds.length === 0) return;

    _pushUndo();

    const lastSelectedIdx = Math.max(
        ...selectedIds.map(id => _state.columns.findIndex(c => c.id === id))
    );

    // Deep copies, placed directly after the last selected column
    const newColumns = [];
    const idMap = {};

    selectedIds.forEach(oldId => {
        const original = _state.columns.find(c => c.id === oldId);
        const newCol = { ...original, id: generateId(), tags: [...(original.tags || [])] };
        idMap[oldId] = newCol.id;
        newColumns.push(newCol);
    });

    _state.columns.splice(lastSelectedIdx + 1, 0, ...newColumns);

    // Copy users/activities for new columns
    selectedIds.forEach(oldId => {
        const newId = idMap[oldId];
        _state.users[newId] = (_state.users[oldId] || []).map(card => ({ ...card, id: generateId(), tags: [...(card.tags || [])] }));
        _state.activities[newId] = (_state.activities[oldId] || []).map(card => ({ ...card, id: generateId(), tags: [...(card.tags || [])] }));
    });

    // Copy cards for each slice
    _state.slices.forEach(slice => {
        selectedIds.forEach(oldId => {
            const newId = idMap[oldId];
            const originalCards = slice.cards[oldId] || [];
            slice.cards[newId] = originalCards.map(story => ({ ...story, id: generateId(), tags: [...(story.tags || [])] }));
        });
    });

    const copiedIds = selectedIds.map(id => idMap[id]);
    const firstOriginal = _state.columns.find(c => c.id === selectedIds[0]);
    _logEvent?.(copiedIds.length === 1
        ? `Duplicated step${quoted(firstOriginal.name)}`
        : `Duplicated ${copiedIds.length} steps`, copiedIds);

    clearSelection();
    _renderAndSave();

    // Scroll to first new column
    requestAnimationFrame(() => {
        const firstCopiedCol = newColumns[0];
        if (firstCopiedCol) {
            const newStep = _dom.storyMap.querySelector(
                `.step[data-column-id="${firstCopiedCol.id}"], .step-placeholder[data-column-id="${firstCopiedCol.id}"]`
            );
            if (newStep) _scrollElementIntoView(newStep);
        }
    });
};

export const duplicateCards = () => {
    if (selection.clickedCards.length === 0) return;
    if (!_isMapEditable()) return;

    _pushUndo();

    // Group clicked cards by columnId
    const grouped = new Map();
    for (const card of selection.clickedCards) {
        if (!grouped.has(card.columnId)) grouped.set(card.columnId, []);
        grouped.get(card.columnId).push(card);
    }

    const orderedColumnIds = _state.columns
        .map(c => c.id)
        .filter(id => grouped.has(id));

    if (orderedColumnIds.length === 0) return;

    const lastSelectedIdx = Math.max(
        ...orderedColumnIds.map(id => _state.columns.findIndex(c => c.id === id))
    );

    // New columns, placed directly after the last selected column
    const newColumns = [];

    const columnCardMap = new Map(); // newColId -> cards from that group

    orderedColumnIds.forEach(oldId => {
        const cards = grouped.get(oldId);
        const hasStepClick = cards.some(c => c.type === 'step');
        const original = _state.columns.find(c => c.id === oldId);

        const newCol = hasStepClick
            ? { ...original, id: generateId(), tags: [...(original.tags || [])] }
            : { id: generateId(), name: '', color: null, url: null, hidden: true, status: null, tags: [] };

        columnCardMap.set(newCol.id, { oldId, cards });
        newColumns.push(newCol);
    });

    _state.columns.splice(lastSelectedIdx + 1, 0, ...newColumns);

    // Build users/activities/cards for new columns
    for (const newCol of newColumns) {
        const { oldId, cards } = columnCardMap.get(newCol.id);

        // Copy backbone row cards if any story clicks target them
        for (const [rowKey, cardMap] of [['users', _state.users], ['activities', _state.activities]]) {
            const rowClicks = cards.filter(c => c.type === 'story' && c.rowType === rowKey);
            if (rowClicks.length > 0) {
                const originalCards = cardMap[oldId] || [];
                cardMap[newCol.id] = originalCards
                    .filter(s => rowClicks.some(c => c.storyId === s.id))
                    .map(s => ({ ...s, id: generateId(), tags: [...(s.tags || [])] }));
            } else {
                cardMap[newCol.id] = [];
            }
        }
    }

    _state.slices.forEach(slice => {
        for (const newCol of newColumns) {
            const { oldId, cards } = columnCardMap.get(newCol.id);
            const storyClicks = cards.filter(c => c.type === 'story' && c.sliceId === slice.id);

            if (storyClicks.length > 0) {
                const originalCards = slice.cards[oldId] || [];
                slice.cards[newCol.id] = originalCards
                    .filter(s => storyClicks.some(c => c.storyId === s.id))
                    .map(s => ({ ...s, id: generateId(), tags: [...(s.tags || [])] }));
            } else {
                slice.cards[newCol.id] = [];
            }
        }
    });

    const dupCount = selection.clickedCards.length;
    const newColIds = newColumns.map(c => c.id);
    _logEvent?.(`Duplicated ${dupCount} card${dupCount > 1 ? 's' : ''}`, newColIds);
    clearSelection();
    _renderAndSave();

    // Scroll to first new column
    requestAnimationFrame(() => {
        const firstCopiedCol = newColumns[0];
        if (firstCopiedCol) {
            const newStep = _dom.storyMap.querySelector(
                `.step[data-column-id="${firstCopiedCol.id}"], .step-placeholder[data-column-id="${firstCopiedCol.id}"]`
            );
            if (newStep) _scrollElementIntoView(newStep);
        }
    });
};

export const deleteSelectedColumns = async () => {
    if (selection.columnIds.length === 0) return;
    if (!_isMapEditable()) return;

    const selectedCols = _state.columns.filter(c => selection.columnIds.includes(c.id));
    const regularIds = selectedCols.filter(c => !c.partialMapId).map(c => c.id);
    const refCols = selectedCols.filter(c => c.partialMapId);

    if (regularIds.length === 0 && refCols.length === 0) return;

    // Check which ref columns are the last reference to their partial
    const partialsToRemove = [];
    for (const ref of refCols) {
        const otherRefs = _state.columns.filter(c =>
            c.partialMapId === ref.partialMapId && !selection.columnIds.includes(c.id)
        );
        if (otherRefs.length === 0) {
            const pm = _state.partialMaps.find(p => p.id === ref.partialMapId);
            if (pm && !partialsToRemove.find(p => p.id === pm.id)) {
                partialsToRemove.push(pm);
            }
        }
    }

    const remaining = _state.columns.filter(c => !c.partialMapId).length - regularIds.length;
    if (remaining < 1 && refCols.length === 0) {
        await showAlert('Cannot delete all columns.');
        return;
    }

    // Build confirmation message
    const parts = [];
    const totalCols = regularIds.length + refCols.length;
    parts.push(`Delete ${totalCols} column${totalCols > 1 ? 's' : ''}${regularIds.length > 0 ? ' and all their cards' : ''}?`);
    if (partialsToRemove.length > 0) {
        const names = partialsToRemove.map(p => `"${p.name || 'Untitled'}"`).join(', ');
        parts.push(`\nThis will remove partial${partialsToRemove.length > 1 ? 's' : ''} ${names} from the partials list. You can undo this.`);
    }
    if (!await showConfirm(parts.join(''))) return;

    _pushUndo();

    // Delete regular columns
    _state.columns = _state.columns.filter(c => !regularIds.includes(c.id));
    regularIds.forEach(id => {
        delete _state.users[id];
        delete _state.activities[id];
    });
    _state.slices.forEach(slice => {
        regularIds.forEach(id => delete slice.cards[id]);
    });

    // Delete ref columns and their partials
    const refIds = refCols.map(c => c.id);
    // Transfer partialMapOrigin to surviving refs before deletion
    for (const ref of refCols) {
        if (ref.partialMapOrigin) {
            const survivor = _state.columns.find(c =>
                c.partialMapId === ref.partialMapId && !refIds.includes(c.id)
            );
            if (survivor) survivor.partialMapOrigin = true;
        }
    }
    _state.columns = _state.columns.filter(c => !refIds.includes(c.id));
    refIds.forEach(id => {
        delete _state.users[id];
        delete _state.activities[id];
        _state.slices.forEach(slice => delete slice.cards[id]);
    });
    for (const pm of partialsToRemove) {
        _state.partialMaps = _state.partialMaps.filter(p => p.id !== pm.id);
        if (partialMapEditState.activeId === pm.id) {
            partialMapEditState.activeId = null;
        }
    }

    // Ensure at least one column remains
    if (_state.columns.filter(c => !c.partialMapId).length === 0) {
        const col = _createColumn('New Step', null, null, false);
        _state.columns.push(col);
        _state.users[col.id] = [];
        _state.activities[col.id] = [];
        _state.slices.forEach(slice => slice.cards[col.id] = []);
    }

    _logEvent?.(`Deleted ${totalCols} step${totalCols > 1 ? 's' : ''}`);
    clearSelection();
    _renderAndSave();
};

export const deleteSelectedCards = async () => {
    if (selection.clickedCards.length === 0) return;
    if (!_isMapEditable()) return;

    // Step cards are removed with their column, so a selection of only steps deletes the columns
    const storyClicks = selection.clickedCards.filter(c => c.type === 'story');
    if (storyClicks.length === 0) return deleteSelectedColumns();

    const cardCount = storyClicks.length;
    if (!await showConfirm(`Delete ${cardCount} card${cardCount > 1 ? 's' : ''}?`)) return;

    _pushUndo();

    // Delete story cards (from users, activities, and slices)
    const storyIds = new Set(storyClicks.map(c => c.storyId));
    for (const colId of Object.keys(_state.users)) {
        _state.users[colId] = _state.users[colId].filter(s => !storyIds.has(s.id));
    }
    for (const colId of Object.keys(_state.activities)) {
        _state.activities[colId] = _state.activities[colId].filter(s => !storyIds.has(s.id));
    }
    _state.slices.forEach(slice => {
        for (const colId of Object.keys(slice.cards)) {
            slice.cards[colId] = slice.cards[colId].filter(s => !storyIds.has(s.id));
        }
    });

    _logEvent?.(`Deleted ${cardCount} card${cardCount > 1 ? 's' : ''}`);
    clearSelection();
    _renderAndSave();
};

// =============================================================================
// Bulk Operations
// =============================================================================

const getItemForCard = (card) => {
    if (card.type === 'step') {
        return _state.columns.find(c => c.id === card.columnId);
    } else if (card.type === 'story' && card.storyId) {
        // Check users and activities first
        const usersCards = _state.users[card.columnId];
        if (usersCards) {
            const found = usersCards.find(s => s.id === card.storyId);
            if (found) return found;
        }
        const activitiesCards = _state.activities[card.columnId];
        if (activitiesCards) {
            const found = activitiesCards.find(s => s.id === card.storyId);
            if (found) return found;
        }
        for (const slice of _state.slices) {
            const cards = slice.cards[card.columnId];
            if (cards) {
                const found = cards.find(s => s.id === card.storyId);
                if (found) return found;
            }
        }
    }
    return null;
};

const getSelectedIds = () => selection.clickedCards.map(c => c.type === 'step' ? c.columnId : c.storyId).filter(Boolean);

const bulkChangeColor = (color) => {
    if (selection.clickedCards.length === 0) return;
    _pushUndo();
    const n = selection.clickedCards.length;
    const ids = getSelectedIds();
    const rows = rowsById();
    for (const card of selection.clickedCards) {
        const item = getItemForCard(card);
        if (item) {
            item.color = ownColor(color, rowOf(item, rows));
            const domEl = card.type === 'step'
                ? _dom.storyMap.querySelector(`.step[data-column-id="${card.columnId}"]`)
                : _dom.storyMap.querySelector(`.story-card[data-story-id="${card.storyId}"]`);
            if (domEl) patchCard(domEl, item);
        }
    }
    _logEvent?.(`Changed color on ${n} card${n > 1 ? 's' : ''}`, ids);
    _preserveToolbar = true;
    _saveToStorage();
};

const bulkChangeStatus = (status) => {
    if (selection.clickedCards.length === 0) return;
    _pushUndo();
    const n = selection.clickedCards.length;
    const ids = getSelectedIds();
    for (const card of selection.clickedCards) {
        const item = getItemForCard(card);
        if (item) {
            item.status = status;
            const domEl = card.type === 'step'
                ? _dom.storyMap.querySelector(`.step[data-column-id="${card.columnId}"]`)
                : _dom.storyMap.querySelector(`.story-card[data-story-id="${card.storyId}"]`);
            if (domEl) patchCard(domEl, item);
        }
    }
    _logEvent?.(`Changed status on ${n} card${n > 1 ? 's' : ''}`, ids);
    _preserveToolbar = true;
    _saveToStorage();
};

const bulkAddTag = (tag) => {
    if (selection.clickedCards.length === 0 || !tag) return;
    const trimmed = tag.trim().toLowerCase();
    if (!trimmed) return;
    _pushUndo();
    const n = selection.clickedCards.length;
    const ids = getSelectedIds();
    for (const card of selection.clickedCards) {
        const item = getItemForCard(card);
        if (!item) continue;
        if (!item.tags) item.tags = [];
        if (!item.tags.includes(trimmed)) item.tags.push(trimmed);
    }
    _logEvent?.(`Tagged ${n} card${n > 1 ? 's' : ''}`, ids);
    _saveToStorage();
};

const bulkRemoveTag = (tag) => {
    if (selection.clickedCards.length === 0 || !tag) return;
    _pushUndo();
    const n = selection.clickedCards.length;
    const ids = getSelectedIds();
    for (const card of selection.clickedCards) {
        const item = getItemForCard(card);
        if (item?.tags) item.tags = item.tags.filter(t => t !== tag);
    }
    _logEvent?.(`Removed tag from ${n} card${n > 1 ? 's' : ''}`, ids);
    _saveToStorage();
};

// =============================================================================
// State Mutations
// =============================================================================

const focusLastElement = (selector, textareaClass) => {
    const elements = _dom.storyMap.querySelectorAll(selector);
    const last = elements[elements.length - 1];
    if (last) {
        _scrollElementIntoView(last);
        last.querySelector(textareaClass)?.focus();
    }
};

export const addColumn = (hidden = true) => {
    _pushUndo();
    const column = _createColumn('', null, null, hidden);
    _state.columns.push(column);
    _state.users[column.id] = [];
    _state.activities[column.id] = [];
    _state.slices.forEach(slice => slice.cards[column.id] = []);
    if (!hidden) _logEvent?.(`Added step${quoted(column.name)}`, [column.id]);
    _renderAndSave();

    requestAnimationFrame(() => {
        const newStep = _dom.storyMap.querySelector(`[data-column-id="${column.id}"]`);
        if (newStep) {
            _scrollElementIntoView(newStep);
            if (!hidden) {
                newStep.querySelector('.step-text')?.focus();
            }
        }
    });
};

export const addColumnAt = (index, hidden = false) => {
    _pushUndo();
    const column = _createColumn('', null, null, hidden);
    _state.columns.splice(index, 0, column);
    _state.users[column.id] = [];
    _state.activities[column.id] = [];
    _state.slices.forEach(slice => slice.cards[column.id] = []);
    if (!hidden) _logEvent?.(`Added step${quoted(column.name)}`, [column.id]);
    _renderAndSave();

    if (!hidden) {
        requestAnimationFrame(() => {
            const newStep = _dom.storyMap.querySelector(`[data-column-id="${column.id}"]`);
            if (newStep) {
                _scrollElementIntoView(newStep);
                newStep.querySelector('.step-text')?.focus();
            }
        });
    }
};

export const addStory = (columnId, sliceId, rowType = null, { skipFocus = false } = {}) => {
    if (!rowType && !_state.slices.some(s => s.id === sliceId)) return;
    _pushUndo();

    let cardsArray;
    let color;

    if (rowType === 'users') {
        _state.users[columnId] = _state.users[columnId] || [];
        color = null;
        _state.users[columnId].push(_createStory('', color));
        cardsArray = _state.users[columnId];
    } else if (rowType === 'activities') {
        _state.activities[columnId] = _state.activities[columnId] || [];
        color = null;
        _state.activities[columnId].push(_createStory('', color));
        cardsArray = _state.activities[columnId];
    } else {
        const slice = _state.slices.find(s => s.id === sliceId);
        slice.cards[columnId] = slice.cards[columnId] || [];
        color = DEFAULT_CARD_COLORS.story;
        slice.cards[columnId].push(_createStory('', color));
        cardsArray = slice.cards[columnId];
    }

    const newStory = cardsArray[cardsArray.length - 1];
    const addLabel = rowType === 'users' ? 'Added user card'
                   : rowType === 'activities' ? 'Added activity card'
                   : 'Added card';
    _logEvent?.(`${addLabel}${quoted(newStory.name)}`, [newStory.id]);
    _renderAndSave();

    const storyIndex = cardsArray.length - 1;
    const selector = rowType
        ? `.story-column[data-column-id="${columnId}"][data-row-type="${rowType}"]`
        : `.story-column[data-column-id="${columnId}"][data-slice-id="${sliceId}"]`;
    requestAnimationFrame(() => {
        const column = _dom.storyMap.querySelector(selector);
        const newCard = column?.querySelectorAll('.story-card')[storyIndex];
        if (newCard) {
            _scrollElementIntoView(newCard);
            if (!skipFocus) newCard.querySelector('.story-text')?.focus();
        }
    });

    return newStory;
};

export const addSlice = (afterIndex, { name = '', openDetails = true } = {}) => {
    _pushUndo();
    const slice = _createSlice(name);
    _state.slices.splice(afterIndex, 0, slice);
    _logEvent?.(`Added slice${quoted(slice.name)}`, [slice.id]);
    _renderAndSave();

    requestAnimationFrame(() => {
        const sliceElement = _dom.storyMap.querySelector(`[data-slice-id="${slice.id}"]`);
        if (!sliceElement) return;
        const label = sliceElement.querySelector('.slice-label');
        _scrollElementIntoView(label || sliceElement);
        // Open the details a frame later, after the scroll, which would otherwise close them
        if (label && openDetails) requestAnimationFrame(() => openSliceDetails(slice, label));
    });
    return slice;
};

export const deleteColumn = async (columnId) => {
    const col = _state.columns.find(c => c.id === columnId);
    if (!col) return;

    if (col.partialMapId) {
        // Check if this is the last reference to the partial
        const otherRefs = _state.columns.filter(c => c.partialMapId === col.partialMapId && c.id !== columnId);
        if (otherRefs.length === 0) {
            const pm = _state.partialMaps.find(p => p.id === col.partialMapId);
            const name = pm ? `"${pm.name || 'Untitled'}"` : 'this partial';
            if (!await showConfirm(`This will remove partial ${name} from the partials list. You can undo this.`)) return;
            if (_deletePartialMap) _deletePartialMap(col.partialMapId);
        } else {
            _pushUndo();
            // Transfer partialMapOrigin to a surviving ref if needed
            if (col.partialMapOrigin) otherRefs[0].partialMapOrigin = true;
            _state.columns = _state.columns.filter(c => c.id !== columnId);
            delete _state.users[columnId];
            delete _state.activities[columnId];
            _state.slices.forEach(slice => delete slice.cards[columnId]);
            _logEvent?.(`Deleted step${quoted(col.name)}`);
            _renderAndSave();
        }
        return;
    }

    if (_state.columns.filter(c => !c.partialMapId).length <= 1) {
        await showAlert('Cannot delete the last column.');
        return;
    }
    const index = _state.columns.indexOf(col);

    _pushUndo();
    _state.columns.splice(index, 1);
    delete _state.users[columnId];
    delete _state.activities[columnId];
    _state.slices.forEach(slice => delete slice.cards[columnId]);
    _logEvent?.(`Deleted step${quoted(col.name)}`);
    _renderAndSave();
};

export const deleteStory = (columnId, sliceId, storyId, rowType = null) => {
    let cards;
    if (rowType === 'users') {
        cards = _state.users[columnId];
    } else if (rowType === 'activities') {
        cards = _state.activities[columnId];
    } else {
        const slice = _state.slices.find(s => s.id === sliceId);
        cards = slice?.cards[columnId];
    }
    if (!cards) return;

    const index = cards.findIndex(s => s.id === storyId);
    if (index > -1) {
        _pushUndo();
        const story = cards[index];
        cards.splice(index, 1);
        _logEvent?.(`Deleted card${quoted(story.name)}`);
        _renderAndSave();
    }
};

const getCardsArray = (columnId, sliceId, rowType) => {
    if (rowType === 'users') return _state.users[columnId];
    if (rowType === 'activities') return _state.activities[columnId];
    const slice = _state.slices.find(s => s.id === sliceId);
    return slice?.cards[columnId];
};

const ensureCardsArray = (columnId, sliceId, rowType) => {
    if (rowType === 'users') {
        if (!_state.users[columnId]) _state.users[columnId] = [];
        return _state.users[columnId];
    }
    if (rowType === 'activities') {
        if (!_state.activities[columnId]) _state.activities[columnId] = [];
        return _state.activities[columnId];
    }
    const slice = _state.slices.find(s => s.id === sliceId);
    if (!slice) return null;
    if (!slice.cards[columnId]) slice.cards[columnId] = [];
    return slice.cards[columnId];
};

export const moveStory = (storyId, fromColumnId, fromSliceId, toColumnId, toSliceId, toIndex, fromRowType = null, toRowType = null) => {
    // Check both ends before changing anything: someone else may have deleted the card, or the
    // slice it was dropped in, during the drag. Redraw so the card the browser moved goes back.
    const fromCards = getCardsArray(fromColumnId, fromSliceId, fromRowType);
    const storyIndex = fromCards ? fromCards.findIndex(s => s.id === storyId) : -1;
    const targetExists = toRowType || _state.slices.some(s => s.id === toSliceId);
    if (storyIndex === -1 || !targetExists) {
        _renderAndSave();
        return;
    }

    _pushUndo();
    const [story] = fromCards.splice(storyIndex, 1);
    const toCards = ensureCardsArray(toColumnId, toSliceId, toRowType);
    toCards.splice(toIndex, 0, story);
    _logEvent?.(`Moved card${quoted(story.name)}`, [storyId]);
    _renderAndSave();
};

// Selected story card IDs, when the given card is part of a multi-card selection
export const getMultiDragIds = (storyId) => {
    const ids = selection.clickedCards.filter(c => c.type === 'story' && c.storyId).map(c => c.storyId);
    return ids.length > 1 && ids.includes(storyId) ? ids : null;
};

const findStoryLocation = (storyId) => {
    for (const rowType of ['users', 'activities']) {
        for (const [columnId, list] of Object.entries(_state[rowType] || {})) {
            const index = list.findIndex(s => s.id === storyId);
            if (index !== -1) return { story: list[index], list, index, columnId, sliceId: null, rowType };
        }
    }
    for (const slice of _state.slices) {
        for (const [columnId, list] of Object.entries(slice.cards || {})) {
            const index = list.findIndex(s => s.id === storyId);
            if (index !== -1) return { story: list[index], list, index, columnId, sliceId: slice.id, rowType: null };
        }
    }
    return null;
};

// Cards in the slices, picked from more than one column
const keepsColumns = (locations) => locations.every(l => l.sliceId) && new Set(locations.map(l => l.columnId)).size > 1;

// Move all selected cards to where the dragged card was dropped, stacked in map reading order
// (users, activities, then slices top to bottom; left to right within a row; top to bottom within a cell).
// Cards from several columns keep their columns instead, since a column is the step a card belongs to.
// In the dragged card's column they land at the drop point. In the others, landings gives the card
// each one goes above, as shown by the pale cards during the drag, and without one it goes to the bottom.
export const moveSelectedCards = (storyIds, droppedEl, toColumnId, toSliceId, toRowType = null, landings = {}) => {
    const locations = storyIds.map(findStoryLocation).filter(Boolean);
    if (locations.length < 2) return false;
    const toCards = ensureCardsArray(toColumnId, toSliceId, toRowType);
    if (!toCards) return false;

    // Sortable has already placed the dragged card; insert before the first unselected card after it
    const movingIds = new Set(locations.map(l => l.story.id));
    let beforeId = null;
    for (let sib = droppedEl.nextElementSibling; sib; sib = sib.nextElementSibling) {
        const id = sib.dataset?.storyId;
        if (id && !movingIds.has(id)) { beforeId = id; break; }
    }

    const rowOrder = (l) => l.rowType === 'users' ? 0 : l.rowType === 'activities' ? 1 : 2 + _state.slices.findIndex(s => s.id === l.sliceId);
    const colOrder = (l) => _state.columns.findIndex(c => c.id === l.columnId);
    locations.sort((a, b) => rowOrder(a) - rowOrder(b) || colOrder(a) - colOrder(b) || a.index - b.index);

    const acrossColumns = !toRowType && keepsColumns(locations);
    const landing = acrossColumns ? locations.filter(l => l.columnId === toColumnId) : locations;
    const following = acrossColumns ? locations.filter(l => l.columnId !== toColumnId) : [];

    _pushUndo();
    for (const l of [...landing, ...following]) l.list.splice(l.list.indexOf(l.story), 1);
    const beforeIndex = beforeId ? toCards.findIndex(s => s.id === beforeId) : -1;
    toCards.splice(beforeIndex === -1 ? toCards.length : beforeIndex, 0, ...landing.map(l => l.story));
    for (const l of following) {
        const column = ensureCardsArray(l.columnId, toSliceId, null);
        const above = column.findIndex(s => s.id === landings[l.story.id]);
        column.splice(above === -1 ? column.length : above, 0, l.story);
    }

    // Keep the moved cards selected in their new position
    const stepClicks = selection.clickedCards.filter(c => c.type === 'step');
    selection.clickedCards = [
        ...stepClicks,
        ...locations.map(l => ({ columnId: acrossColumns ? l.columnId : toColumnId, type: 'story', storyId: l.story.id, sliceId: toSliceId, rowType: toRowType })),
    ];
    selection.columnIds = [...new Set(selection.clickedCards.map(c => c.columnId))];
    selection.anchorId = toColumnId;

    _logEvent?.(`Moved ${locations.length} cards`, locations.map(l => l.story.id));
    _renderAndSave();
    return true;
};

export const deleteSlice = (sliceId) => {
    if (_state.slices.length <= 1) return;

    const index = _state.slices.findIndex(s => s.id === sliceId);
    if (index > -1) {
        _pushUndo();
        const slice = _state.slices[index];
        _state.slices.splice(index, 1);
        _logEvent?.(`Deleted slice${quoted(slice.name)}`);
        _renderAndSave();
    }
};
