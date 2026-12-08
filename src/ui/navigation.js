// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Navigation: zoom, pan, scroll, menu helpers

import { ZOOM_LEVELS } from '/src/core/constants.js';
import { fitMapTop, mapBody } from '/src/ui/map-top.js';
import { edgeScroll } from '/src/ui/edge-scroll.js';

let _dom = null;
let _state = null;
let _updateSelectionUI = null;
let _selection = null;
let _clearSelection = null;
let _isMapEditable = null;
let _addColumnAt = null;
let _deleteColumn = null;
let _duplicateColumns = null;
let _duplicateCards = null;
let _deleteSelectedColumns = null;
let _deleteSelectedCards = null;
let _insertPartialMapRef = null;
let _getSliceActions = null;
let _copyCardLink = null;
let _buildCard = null;
let _canBuildCard = null;

// Marquee state
let isMarquee = false;
let marqueeStartX = 0;
let marqueeStartY = 0;
let marqueeEl = null;
let marqueeRaf = null;
let marqueeScrollFrame = null;
let marqueePointer = { x: 0, y: 0 };
let mousedownTarget = null;
let didMarquee = false;
const MARQUEE_THRESHOLD = 5;

// Zoom state
export let zoomLevel = 1;
export let isPinching = false;
const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.1;
const FIT_FLOOR = 0.8;
// Fitting the map to the window never zooms out further than this: 80% on a desktop,
// where a wide story map fitted whole came out at 15% and could not be read, so it now opens
// readable and people scroll sideways or zoom out by hand; half size on a small screen, where
// people scroll sideways too; and 80% beside a lesson, so the cards stay readable in the
// narrower pane. A small screen is a phone, or a touch screen up to the width of a tablet held
// upright: fitted to that width a story map came out at 25%, too small to read, and the tour
// locks the zoom so it could not be changed.
// (The lesson module sets window.storymapsLesson beside a lesson; reading it keeps that module, and
// what it loads, out of this one.)
const inLesson = () => typeof window !== 'undefined' && !!window.storymapsLesson;
const touchScreen = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
const smallScreen = (width) => width < 600 || (width < 1000 && touchScreen());
// The tour on a phone goes no smaller than three quarters: at half size the cards it points at were
// 60px wide and too small to read, and the tour locks the zoom so it could not be changed.
// The docs screenshots set window.storymapsFitWhole, so a picture still shows the
// whole of a wide story map. Tests that drag across a whole story map set it too.
const fitWhole = () => typeof window !== 'undefined' && !!window.storymapsFitWhole;
const inTour = () => typeof document !== 'undefined' && document.body.classList.contains('tour-active');
const fitFloor = (width) => (inLesson() ? 0.8 : inTour() && width < 600 ? 0.75 : smallScreen(width) ? 0.5 : fitWhole() ? ZOOM_MIN : FIT_FLOOR);
const ZOOM_MAX = 3;

// Pan/drag state
export let isPanning = false;
let panStartX = 0;
let panStartY = 0;
let panScrollLeft = 0;
let panScrollTop = 0;

export const init = ({ state, updateSelectionUI, selection, clearSelection, isMapEditable, addColumnAt, deleteColumn, duplicateColumns, duplicateCards, deleteSelectedColumns, deleteSelectedCards, insertPartialMapRef, getSliceActions, copyCardLink, buildCard, canBuildCard }) => {
    _dom = {
        storyMap: document.getElementById('storyMap'),
        storyMapWrapper: document.getElementById('storyMapWrapper'),
        zoomReset: document.getElementById('zoomReset'),
        mainMenu: document.getElementById('mainMenu'),
        samplesSubmenu: document.getElementById('samplesSubmenu'),
        samplesSubmenuTrigger: document.getElementById('samplesSubmenuTrigger'),
        importSubmenu: document.getElementById('importSubmenu'),
        importSubmenuTrigger: document.getElementById('importSubmenuTrigger'),
        exportSubmenu: document.getElementById('exportSubmenu'),
        exportSubmenuTrigger: document.getElementById('exportSubmenuTrigger'),
    };
    _state = state;
    _updateSelectionUI = updateSelectionUI;
    _selection = selection;
    _clearSelection = clearSelection;
    _isMapEditable = isMapEditable;
    _addColumnAt = addColumnAt;
    _deleteColumn = deleteColumn;
    _duplicateColumns = duplicateColumns;
    _duplicateCards = duplicateCards;
    _deleteSelectedColumns = deleteSelectedColumns;
    _deleteSelectedCards = deleteSelectedCards;
    _insertPartialMapRef = insertPartialMapRef;
    _getSliceActions = getSliceActions;
    _copyCardLink = copyCardLink;
    _buildCard = buildCard;
    _canBuildCard = canBuildCard;
};

const updatePanMode = () => {
    const wrapper = _dom.storyMapWrapper;
    const hasOverflow = wrapper.scrollWidth > wrapper.clientWidth || wrapper.scrollHeight > wrapper.clientHeight;
    if (hasOverflow) {
        wrapper.classList.add('pan-enabled');
    } else {
        wrapper.classList.remove('pan-enabled');
    }
};

// The room to scroll above the map. Scrolling up stops just above the map, so it can't leave a
// big gap under the header. Zoomed out, a map that fits in the window can go anywhere in it, right
// down to the bottom edge. The view stays put when the room changes.
const MIN_TOP_ROOM = 20;
const updateMapTopRoom = () => {
    const map = _dom.storyMap;
    const wrapper = _dom.storyMapWrapper;
    const body = mapBody(map);
    if (!body) return;
    const height = body.getBoundingClientRect().bottom - map.getBoundingClientRect().top;
    const fit = zoomLevel < 1 ? Math.round(wrapper.clientHeight - height) : 0;
    const room = `${Math.max(MIN_TOP_ROOM, fit)}px`;
    if (map.style.getPropertyValue('--map-top-room') === room) return;
    const before = map.offsetTop;
    map.style.setProperty('--map-top-room', room);
    wrapper.scrollTop += map.offsetTop - before;
};

// transform: scale() with origin top-left extends content past the layout box,
// but scrollWidth is based on layout — so native scroll/pan can't reach the overflow.
// Expand right/bottom margins so the full scaled content is scrollable.
const updateZoomScrollBounds = () => {
    updateMapTopRoom();
    const map = _dom.storyMap;
    if (zoomLevel <= 1) {
        map.style.marginRight = '';
        map.style.marginBottom = '';
        return;
    }
    const extraW = Math.ceil(map.offsetWidth * (zoomLevel - 1));
    const extraH = Math.ceil(map.offsetHeight * (zoomLevel - 1));
    map.style.marginRight = `calc(150vw + ${extraW}px)`;
    map.style.marginBottom = `calc(100vh + ${extraH}px)`;
};

export const updateZoom = () => {
    _dom.storyMap.style.setProperty('--zoom', zoomLevel);
    fitMapTop(_dom.storyMap);
    _dom.zoomReset.textContent = `${Math.round(zoomLevel * 100)}%`;
    updateZoomScrollBounds();
    updatePanMode();
};

// Scroll to position content naturally in viewport
export const centerScroll = () => {
    const wrapper = _dom.storyMapWrapper;
    const map = _dom.storyMap;

    // Compute actual column content width (map has min-width: 100vw so offsetWidth is unreliable)
    const CARD_W = 180, LABEL_W = 80, GAP = 10;
    const cols = _state.columns.length;
    const contentW = (LABEL_W + cols * (CARD_W + GAP)) * zoomLevel;
    const slack = wrapper.clientWidth - contentW;

    if (slack > 0 && cols < 7) {
        // Align with header left edge (header is max-width:1400px, centered)
        const headerOffset = Math.max(0, (wrapper.clientWidth - 1400) / 2);
        wrapper.scrollLeft = map.offsetLeft - headerOffset;
    } else if (slack > 0) {
        // Wider map on large screen: offset 1/3 of gap to left
        wrapper.scrollLeft = map.offsetLeft - slack / 3;
    } else {
        // Map wider than the screen (e.g. phones): keep a small margin so the row labels and
        // slice gutter aren't flush against, or clipped by, the left edge
        wrapper.scrollLeft = Math.max(0, map.offsetLeft - 12);
    }

    // Vertically: start near the top with a small breathing offset
    wrapper.scrollTop = map.offsetTop - 20;
};

// Auto-fit zoom on window resize (preserves scroll position)
let lastWrapperWidth = 0;
export const resizeToFit = () => {
    const wrapper = _dom.storyMapWrapper;
    if (!wrapper || !_state.columns.length) return;
    const currentWidth = wrapper.clientWidth;
    if (currentWidth === lastWrapperWidth) return;
    lastWrapperWidth = currentWidth;

    const CARD_WIDTH = 180;
    const LABEL_WIDTH = 80;
    const GAP = 10;
    const PHANTOM_COUNT = 3;
    const BODY_PADDING = 48;

    const columnCount = _state.columns.length + PHANTOM_COUNT;
    const contentWidth = LABEL_WIDTH + (columnCount * CARD_WIDTH) + (columnCount * GAP);
    const availableWidth = currentWidth - BODY_PADDING;
    const fitZoom = Math.min(1, (availableWidth - 20) / contentWidth);
    zoomLevel = Math.max(fitFloor(currentWidth), Math.min(ZOOM_MAX, Math.floor(fitZoom * 20) / 20));
    updateZoom();
    centerScroll();
};

// Auto-fit content to viewport width
export const zoomToFit = () => {
    const wrapper = _dom.storyMapWrapper;

    // Calculate content width based on column count + phantom buffer
    const CARD_WIDTH = 180;
    const LABEL_WIDTH = 80;
    const GAP = 10;
    const PHANTOM_COUNT = 3;
    const BODY_PADDING = 48;

    const columnCount = _state.columns.length + PHANTOM_COUNT;
    const contentWidth = LABEL_WIDTH + (columnCount * CARD_WIDTH) + (columnCount * GAP);

    const availableWidth = wrapper.clientWidth - BODY_PADDING;

    const fitZoom = Math.min(1, (availableWidth - 20) / contentWidth);

    zoomLevel = Math.max(fitFloor(wrapper.clientWidth), Math.min(ZOOM_MAX, Math.floor(fitZoom * 20) / 20));

    updateZoom();
    centerScroll();
    lastWrapperWidth = wrapper.clientWidth;
};

// Big enough to type on, scrolled back to the start of the story map: full size when the steps
// fit the window at that size, a little smaller when that brings them all into view, and never
// as small as a wide story map gets when it is fitted to the window. Does nothing when the
// story map is already at least that big.
const TYPING_ZOOM_MIN = 0.85;
export const zoomForTyping = () => {
    // Already big enough, perhaps because someone zoomed in: leave it as they set it
    if (zoomLevel >= TYPING_ZOOM_MIN) return;
    const wrapper = _dom.storyMapWrapper;
    const stepsWidth = 80 + _state.columns.length * 190;
    const fit = Math.floor(((wrapper.clientWidth - 68) / stepsWidth) * 20) / 20;
    zoomLevel = Math.max(TYPING_ZOOM_MIN, Math.min(1, fit));
    updateZoom();
    centerScroll();
};

// Scroll element into view with padding
export const scrollElementIntoView = (element) => {
    if (!element) return;
    const wrapper = _dom.storyMapWrapper;
    const rect = element.getBoundingClientRect();
    const wrapperRect = wrapper.getBoundingClientRect();
    const padding = 40;

    // Use viewport coordinates directly — no zoom division needed
    if (rect.right > wrapperRect.right - padding) {
        wrapper.scrollLeft += rect.right - wrapperRect.right + padding;
    }
    if (rect.left < wrapperRect.left + padding) {
        wrapper.scrollLeft -= wrapperRect.left + padding - rect.left;
    }
    if (rect.bottom > wrapperRect.bottom - padding) {
        wrapper.scrollTop += rect.bottom - wrapperRect.bottom + padding;
    }
};

// Context menu state
let contextMenuEl = null;
// The button that opened the menu, if a button did. Clicking it again closes the menu.
let contextMenuAnchor = null;
let panDidMove = false;

const resolveColumn = (target) => {
    const el = target.closest('.step, .story-column, .step-placeholder, .partial-map-ref, .partial-map-ref-cell');
    if (!el) return { columnId: null, columnIndex: null };
    const columnId = el.dataset.columnId;
    const columnIndex = _state.columns.findIndex(c => c.id === columnId);
    return { columnId, columnIndex: columnIndex >= 0 ? columnIndex : null };
};

const onDismissContextMenu = (e) => {
    if (contextMenuEl && contextMenuEl.contains(e.target)) return;
    if (contextMenuAnchor?.contains(e.target)) return;
    dismissContextMenu();
};

const onDismissContextMenuKey = (e) => {
    if (e.key === 'Escape') dismissContextMenu();
};

export const dismissContextMenu = () => {
    if (!contextMenuEl) return;
    contextMenuEl.remove();
    contextMenuEl = null;
    contextMenuAnchor = null;
    document.removeEventListener('mousedown', onDismissContextMenu, { capture: true });
    document.removeEventListener('keydown', onDismissContextMenuKey, { capture: true });
    _dom.storyMapWrapper.removeEventListener('scroll', onDismissContextMenu);
};

const makeMenuItem = (label, icon, action, destructive = false) => {
    const btn = document.createElement('button');
    if (destructive) btn.className = 'destructive';
    // The icon is fixed markup. The label can hold names from the map, so it goes in as text
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span></span>`;
    btn.querySelector('span').textContent = label;
    btn.addEventListener('click', () => { action(); dismissContextMenu(); });
    return btn;
};

const ICON_ADD_SPACER_BEFORE = '<line x1="13" y1="8" x2="3" y2="8"/><polyline points="7 4 3 8 7 12"/>';
const ICON_ADD_SPACER_AFTER = '<line x1="3" y1="8" x2="13" y2="8"/><polyline points="9 4 13 8 9 12"/>';
const ICON_ADD_STEP_BEFORE = '<rect x="9" y="3" width="5" height="10" rx="1"/><line x1="4.5" y1="5.5" x2="4.5" y2="10.5"/><line x1="2" y1="8" x2="7" y2="8"/>';
const ICON_ADD_STEP_AFTER = '<rect x="2" y="3" width="5" height="10" rx="1"/><line x1="11.5" y1="5.5" x2="11.5" y2="10.5"/><line x1="9" y1="8" x2="14" y2="8"/>';
const ICON_DELETE = '<polyline points="3 5 4 13 12 13 13 5"/><line x1="2" y1="5" x2="14" y2="5"/><line x1="6" y1="3" x2="10" y2="3"/>';
const ICON_DUPLICATE = '<rect x="3" y="3" width="8" height="10" rx="1.5"/><path d="M6 3V2.5A1.5 1.5 0 0 1 7.5 1H12a1.5 1.5 0 0 1 1.5 1.5V11A1.5 1.5 0 0 1 12 12.5H11"/>';
const ICON_INSERT_PARTIAL = '<rect x="2" y="2" width="5" height="5" rx="0.7" fill="#fef08a" stroke="#d4aa00" stroke-width="0.7"/><rect x="9" y="2" width="5" height="5" rx="0.7" fill="#fecdd3" stroke="#e88a9a" stroke-width="0.7"/><rect x="2" y="9" width="5" height="5" rx="0.7" fill="#a5f3fc" stroke="#67c5d6" stroke-width="0.7"/><rect x="9" y="9" width="5" height="5" rx="0.7" fill="#14b8a6" stroke="#0d9488" stroke-width="0.7"/>';

const ICON_BUILD = '<polygon points="9 2 3 9 8 9 7 14 13 7 8 7 9 2"/>';
const ICON_LINK = '<path d="M7 9a3 3 0 0 0 4.5.3l2-2a3 3 0 0 0-4.2-4.2l-1 1"/><path d="M9 7a3 3 0 0 0-4.5-.3l-2 2a3 3 0 0 0 4.2 4.2l1-1"/>';
const ICON_DETAILS = '<circle cx="8" cy="8" r="6"/><line x1="8" y1="7.5" x2="8" y2="11"/><line x1="8" y1="5" x2="8" y2="5.2"/>';
const ICON_REOPEN = '<polyline points="5 3 2 6 5 9"/><path d="M2 6h7a4 4 0 0 1 0 8H7"/>';
const ICON_COMPLETE = '<polyline points="3 8.5 6.5 12 13 4.5"/>';
const ICON_COLLAPSE = '<polyline points="4 6 8 10 12 6"/>';
const SLICE_ACTION_ICONS = { link: ICON_LINK, details: ICON_DETAILS, reopen: ICON_REOPEN, complete: ICON_COMPLETE, collapse: ICON_COLLAPSE, delete: ICON_DELETE };

const addSep = (menu) => {
    const sep = document.createElement('div');
    sep.className = 'context-menu-sep';
    menu.appendChild(sep);
};

const positionMenu = (menu, x, y) => {
    document.body.appendChild(menu);
    contextMenuEl = menu;

    const rect = menu.getBoundingClientRect();
    const overflowX = x + rect.width - window.innerWidth + 8;
    const overflowY = y + rect.height - window.innerHeight + 8;
    menu.style.left = (overflowX > 0 ? x - overflowX : x) + 'px';
    menu.style.top = (overflowY > 0 ? y - overflowY : y) + 'px';

    setTimeout(() => {
        document.addEventListener('mousedown', onDismissContextMenu, { capture: true });
        document.addEventListener('keydown', onDismissContextMenuKey, { capture: true });
        _dom.storyMapWrapper.addEventListener('scroll', onDismissContextMenu);
    });
};

// The cards shown when peeking into a closed slice take no pointer events, so a right-click lands
// on the row behind them. This finds the card under the pointer by where it is on screen.
const peekedCardAt = (x, y) => [..._dom.storyMap.querySelectorAll('.slice-peek-col .story-card[data-story-id]')].find((card) => {
    const box = card.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}) || null;

// cardOnly: show only the items for the card, as on a locked story map
const showContextMenu = (x, y, columnId, columnIndex, cardId = null, cardOnly = false) => {
    dismissContextMenu();
    const menu = document.createElement('div');
    menu.className = 'canvas-context-menu';

    // Copying a link to a card works in locked maps too, where it's the only item
    if (cardId && _copyCardLink) menu.appendChild(makeMenuItem('Copy link to card', ICON_LINK, () => _copyCardLink(cardId)));
    // So does building one card, which only reads the story map. Cards a prompt can't name don't get it.
    if (cardId && _canBuildCard?.(cardId)) menu.appendChild(makeMenuItem('Build with AI', ICON_BUILD, () => _buildCard(cardId)));
    if (cardOnly || !_isMapEditable() || _selection.columnIds.length > 0) {
        if (menu.childElementCount) positionMenu(menu, x, y);
        return;
    }

    if (columnIndex !== null) {
        if (menu.childElementCount) addSep(menu);
        menu.appendChild(makeMenuItem('Add step before', ICON_ADD_STEP_BEFORE, () => {
            _addColumnAt(columnIndex);
        }));
        menu.appendChild(makeMenuItem('Add step after', ICON_ADD_STEP_AFTER, () => {
            _addColumnAt(columnIndex + 1);
        }));
        addSep(menu);
        menu.appendChild(makeMenuItem('Add spacer column before', ICON_ADD_SPACER_BEFORE, () => {
            _addColumnAt(columnIndex, true);
        }));
        menu.appendChild(makeMenuItem('Add spacer column after', ICON_ADD_SPACER_AFTER, () => {
            _addColumnAt(columnIndex + 1, true);
        }));

        const col = _state.columns[columnIndex];
        if (!col.hidden && !col.partialMapId) {
            addSep(menu);
            menu.appendChild(makeMenuItem('Duplicate step', ICON_DUPLICATE, () => {
                _duplicateColumns([columnId]);
            }));
        }
    }

    // Insert partial map references (flyout submenu)
    if (_state.partialMaps.length > 0 && _insertPartialMapRef) {
        if (menu.childElementCount) addSep(menu);
        const wrapper = document.createElement('div');
        wrapper.className = 'ctx-submenu-wrapper';
        const trigger = document.createElement('button');
        trigger.className = 'ctx-submenu-trigger';
        trigger.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICON_INSERT_PARTIAL}</svg><span>Add partial step after</span><span class="ctx-submenu-arrow">›</span>`;
        const submenu = document.createElement('div');
        submenu.className = 'ctx-submenu canvas-context-menu';
        const insertIdx = columnIndex !== null ? columnIndex : _state.columns.length - 1;
        _state.partialMaps.forEach(pm => {
            submenu.appendChild(makeMenuItem(
                `${pm.name} (${pm.columns.length} step${pm.columns.length !== 1 ? 's' : ''})`,
                ICON_INSERT_PARTIAL,
                () => _insertPartialMapRef(pm.id, insertIdx)
            ));
        });
        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const show = !submenu.classList.contains('visible');
            submenu.classList.toggle('visible', show);
            trigger.classList.toggle('expanded', show);
            if (show) {
                requestAnimationFrame(() => {
                    const triggerRect = trigger.getBoundingClientRect();
                    const subRect = submenu.getBoundingClientRect();
                    // Horizontal: prefer right, fall back to left
                    const spaceRight = window.innerWidth - triggerRect.right - 8;
                    if (spaceRight >= subRect.width) {
                        submenu.style.left = '100%';
                        submenu.style.right = '';
                    } else {
                        submenu.style.right = '100%';
                        submenu.style.left = '';
                    }
                    // Vertical: align top with trigger, clamp to viewport
                    submenu.style.top = '0px';
                    const newRect = submenu.getBoundingClientRect();
                    const overflowY = newRect.bottom - window.innerHeight + 8;
                    if (overflowY > 0) {
                        submenu.style.top = -overflowY + 'px';
                    }
                });
            }
        });
        wrapper.appendChild(trigger);
        wrapper.appendChild(submenu);
        menu.appendChild(wrapper);
    }

    if (columnId) {
        const col = _state.columns.find(c => c.id === columnId);
        if (col) {
            addSep(menu);
            menu.appendChild(makeMenuItem('Delete column', ICON_DELETE, () => {
                _deleteColumn(columnId);
            }, true));
        }
    }

    if (!menu.childElementCount) return;
    positionMenu(menu, x, y);
};

// Menu for a slice, from a right-click on its gutter or its ☰ button. Copying a link works in
// locked maps too.
const showSliceMenu = (sliceId, x, y, anchor) => {
    dismissContextMenu();
    const slice = _state.slices.find(s => s.id === sliceId);
    if (!slice || !_getSliceActions) return;
    const editable = _isMapEditable();
    const menu = document.createElement('div');
    menu.className = 'canvas-context-menu slice-context-menu';
    _getSliceActions(slice, anchor)
        .filter(action => editable || !action.editOnly)
        .forEach(action => {
            if (action.separator) addSep(menu);
            menu.appendChild(makeMenuItem(action.label, SLICE_ACTION_ICONS[action.key], action.run, action.destructive));
        });
    positionMenu(menu, x, y);
};

// The ☰ opens the same menu as a right-click, beside the button, so it looks the same at any zoom
export const toggleSliceMenu = (sliceId, button) => {
    if (contextMenuEl && contextMenuAnchor === button) {
        dismissContextMenu();
        return;
    }
    const rect = button.getBoundingClientRect();
    showSliceMenu(sliceId, rect.right + 4, rect.top, button);
    contextMenuAnchor = button;
};

export const initPan = () => {
    const wrapper = _dom.storyMapWrapper;

    // Cards added or removed, or a resized window, can change whether the map fits
    const topRoom = new ResizeObserver(updateMapTopRoom);
    topRoom.observe(_dom.storyMap);
    topRoom.observe(wrapper);

    // Suppress native browser context menu (custom menu shown on mouseup instead)
    wrapper.addEventListener('contextmenu', (e) => {
        e.preventDefault();
    });

    wrapper.addEventListener('mousedown', (e) => {
        if (e.button !== 2) return;
        e.preventDefault();
        dismissContextMenu();

        isPanning = true;
        panDidMove = false;
        panStartX = e.clientX;
        panStartY = e.clientY;
        panScrollLeft = wrapper.scrollLeft;
        panScrollTop = wrapper.scrollTop;
        wrapper.classList.add('panning');
    });

    document.addEventListener('mousemove', (e) => {
        if (!isPanning) return;
        e.preventDefault();
        panDidMove = true;
        wrapper.scrollLeft = panScrollLeft - (e.clientX - panStartX);
        wrapper.scrollTop = panScrollTop - (e.clientY - panStartY);
    });

    document.addEventListener('mouseup', (e) => {
        if (!isPanning) return;
        isPanning = false;
        wrapper.classList.remove('panning');

        if (!panDidMove && e.button === 2 && !window.matchMedia('(pointer: coarse)').matches) {
            const sliceGutter = e.target.closest('.slice-label-container');
            const card = e.target.closest('.story-card[data-story-id]');
            const peeked = !card && !sliceGutter ? peekedCardAt(e.clientX, e.clientY) : null;
            if (sliceGutter) {
                showSliceMenu(sliceGutter.dataset.sliceId, e.clientX, e.clientY, sliceGutter);
            } else if (peeked) {
                // A card in a closed slice can't be changed, so its menu has only what reads it
                showContextMenu(e.clientX, e.clientY, null, null, peeked.dataset.storyId, true);
            } else if (card || _isMapEditable()) {
                const { columnId, columnIndex } = resolveColumn(e.target);
                showContextMenu(e.clientX, e.clientY, columnId, columnIndex, card?.dataset.storyId);
            }
        }
    });
};

// Menu helpers

export const closeMainMenu = () => {
    _dom.mainMenu.classList.remove('visible');
    _dom.samplesSubmenu.classList.remove('visible');
    _dom.samplesSubmenuTrigger.classList.remove('expanded');
    _dom.importSubmenu.classList.remove('visible');
    _dom.importSubmenuTrigger.classList.remove('expanded');
    _dom.exportSubmenu.classList.remove('visible');
    _dom.exportSubmenuTrigger.classList.remove('expanded');
    _dom.mainMenu.querySelectorAll('.integration-icon').forEach(i => i.classList.remove('active'));
    _dom.mainMenu.querySelectorAll('.integration-options').forEach(o => o.classList.remove('visible'));
    document.body.classList.remove('main-menu-open');
};

export const closeAllOptionsMenus = () => {
    document.querySelectorAll('.options-menu.visible').forEach(m => {
        m.classList.remove('visible');
        m.closest('.step, .story-card')?.classList.remove('menu-open');
        m.parentElement?.querySelector('.btn-options')?.setAttribute('aria-expanded', 'false');
    });
};

export const initWheelZoom = () => {
    _dom.storyMapWrapper.addEventListener('wheel', (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const wrapper = _dom.storyMapWrapper;
        const wrapperRect = wrapper.getBoundingClientRect();
        const oldZoom = zoomLevel;

        const delta = -e.deltaY * 0.0008;
        zoomLevel = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomLevel + delta));

        // Content-space coordinate under the cursor (relative to map origin)
        const mapLeft = _dom.storyMap.offsetLeft;
        const mapTop = _dom.storyMap.offsetTop;
        const cursorX = (e.clientX - wrapperRect.left + wrapper.scrollLeft - mapLeft) / oldZoom;
        const cursorY = (e.clientY - wrapperRect.top + wrapper.scrollTop - mapTop) / oldZoom;

        // Apply zoom + label directly (skip updatePanMode to avoid layout thrashing)
        _dom.storyMap.style.setProperty('--zoom', zoomLevel);
        fitMapTop(_dom.storyMap);
        _dom.zoomReset.textContent = `${Math.round(zoomLevel * 100)}%`;
        updateZoomScrollBounds();

        // Scroll so the same content point stays under the cursor
        wrapper.scrollLeft = mapLeft + cursorX * zoomLevel - (e.clientX - wrapperRect.left);
        wrapper.scrollTop = _dom.storyMap.offsetTop + cursorY * zoomLevel - (e.clientY - wrapperRect.top);

        // Defer pan mode update to next frame
        requestAnimationFrame(() => {
            updatePanMode();
        });
    }, { passive: false });
};

export const initPinchZoom = () => {
    const wrapper = _dom.storyMapWrapper;
    // Prevent browser pinch-zoom while allowing single-finger scroll
    wrapper.style.touchAction = 'pan-x pan-y';

    let startDist = 0;
    let startZoom = 1;

    const getTouchDist = (t1, t2) =>
        Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    wrapper.addEventListener('touchstart', (e) => {
        if (e.touches.length >= 2) {
            isPinching = true;
            startDist = getTouchDist(e.touches[0], e.touches[1]);
            startZoom = zoomLevel;
        }
    }, { passive: true });

    wrapper.addEventListener('touchmove', (e) => {
        if (!isPinching || e.touches.length < 2) return;
        e.preventDefault();

        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const newDist = getTouchDist(t0, t1);
        const newZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, startZoom * (newDist / startDist)));

        if (newZoom === zoomLevel) return;

        const wrapperRect = wrapper.getBoundingClientRect();
        const oldZoom = zoomLevel;

        // Midpoint of the two touches is the zoom anchor
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;

        // Content-space coordinate under the midpoint
        const mapLeft = _dom.storyMap.offsetLeft;
        const mapTop = _dom.storyMap.offsetTop;
        const contentX = (midX - wrapperRect.left + wrapper.scrollLeft - mapLeft) / oldZoom;
        const contentY = (midY - wrapperRect.top + wrapper.scrollTop - mapTop) / oldZoom;

        zoomLevel = newZoom;
        _dom.storyMap.style.setProperty('--zoom', zoomLevel);
        fitMapTop(_dom.storyMap);
        _dom.zoomReset.textContent = `${Math.round(zoomLevel * 100)}%`;
        updateZoomScrollBounds();

        // Keep the midpoint stable
        wrapper.scrollLeft = mapLeft + contentX * zoomLevel - (midX - wrapperRect.left);
        wrapper.scrollTop = _dom.storyMap.offsetTop + contentY * zoomLevel - (midY - wrapperRect.top);
    }, { passive: false });

    const onTouchEnd = (e) => {
        if (isPinching && e.touches.length < 2) {
            isPinching = false;
            requestAnimationFrame(() => updatePanMode());
        }
    };
    wrapper.addEventListener('touchend', onTouchEnd, { passive: true });
    wrapper.addEventListener('touchcancel', onTouchEnd, { passive: true });

    // Suppress Safari's native gesture zoom (proprietary events fire alongside touch*)
    wrapper.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
};

// Zoom keeping the viewport center stable
const zoomAroundCenter = (newZoom) => {
    const wrapper = _dom.storyMapWrapper;
    const oldZoom = zoomLevel;
    const mapLeft = _dom.storyMap.offsetLeft;
    const mapTop = _dom.storyMap.offsetTop;

    // Content-space coordinate at viewport center
    const cx = (wrapper.scrollLeft + wrapper.clientWidth / 2 - mapLeft) / oldZoom;
    const cy = (wrapper.scrollTop + wrapper.clientHeight / 2 - mapTop) / oldZoom;

    zoomLevel = newZoom;
    updateZoom();

    // Scroll so the same content point stays at viewport center
    wrapper.scrollLeft = mapLeft + cx * zoomLevel - wrapper.clientWidth / 2;
    wrapper.scrollTop = _dom.storyMap.offsetTop + cy * zoomLevel - wrapper.clientHeight / 2;
};

export const zoomIn = () => {
    zoomAroundCenter(Math.min(ZOOM_MAX, zoomLevel + ZOOM_STEP));
};

export const zoomOut = () => {
    zoomAroundCenter(Math.max(ZOOM_MIN, zoomLevel - ZOOM_STEP));
};

export const zoomCycle = () => {
    const currentIndex = ZOOM_LEVELS.indexOf(zoomLevel);
    zoomAroundCenter(ZOOM_LEVELS[(currentIndex + 1) % ZOOM_LEVELS.length]);
};

// Marquee (rectangle) selection

const MARQUEE_SKIP_SELECTORS = '.step, .story-card, textarea, button, a, input, .options-menu, .btn-add-story, .btn-add-slice, .selection-toolbar, .slice-label-container';

const rectsIntersect = (a, b) =>
    !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);

const highlightIntersecting = (marqueeRect) => {
    const cards = _dom.storyMap.querySelectorAll('.step, .story-card, .step-placeholder:not(.phantom-step)');
    for (const card of cards) {
        const cardRect = card.getBoundingClientRect();
        card.classList.toggle('marquee-preview', rectsIntersect(marqueeRect, cardRect));
    }
};

const finalizeMarqueeSelection = () => {
    const entries = [];
    const spacerEntries = [];
    for (const elem of _dom.storyMap.querySelectorAll('.marquee-preview')) {
        elem.classList.remove('marquee-preview');
        const columnId = elem.dataset.columnId;
        if (elem.classList.contains('step')) {
            entries.push({ columnId, type: 'step' });
        } else if (elem.classList.contains('story-card')) {
            entries.push({ columnId, type: 'story', storyId: elem.dataset.storyId, sliceId: elem.dataset.sliceId });
        } else if (elem.classList.contains('step-placeholder')) {
            spacerEntries.push({ columnId, type: 'step' });
        }
    }
    // Use spacers only when no real cards are in the selection
    const result = entries.length > 0 ? entries : spacerEntries;
    if (result.length === 0) return;

    _selection.clickedCards = result;
    _selection.columnIds = [...new Set(result.map(e => e.columnId))];
    _selection.anchorId = _selection.columnIds[0];
    _updateSelectionUI();
};

export const initMarquee = () => {
    const wrapper = _dom.storyMapWrapper;

    wrapper.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (!_isMapEditable()) return;
        if (window.matchMedia('(pointer: coarse)').matches) return;
        if (e.target.closest(MARQUEE_SKIP_SELECTORS)) return;
        // The tour and the guides light one part at a time: nothing gets selected by a stray drag
        if (document.body.classList.contains('tour-active')) return;

        e.preventDefault();
        marqueeStartX = e.clientX + wrapper.scrollLeft;
        marqueeStartY = e.clientY + wrapper.scrollTop;
        marqueePointer = { x: e.clientX, y: e.clientY };
        mousedownTarget = e.target;
        didMarquee = false;
    });

    // The range starts at a place on the story map, not on the screen, so it stays put when the
    // story map scrolls under it
    const startOnScreen = () => ({ x: marqueeStartX - wrapper.scrollLeft, y: marqueeStartY - wrapper.scrollTop });

    const drawMarquee = () => {
        const start = startOnScreen();
        const left = Math.min(start.x, marqueePointer.x);
        const top = Math.min(start.y, marqueePointer.y);
        const width = Math.abs(marqueePointer.x - start.x);
        const height = Math.abs(marqueePointer.y - start.y);

        marqueeEl.style.left = left + 'px';
        marqueeEl.style.top = top + 'px';
        marqueeEl.style.width = width + 'px';
        marqueeEl.style.height = height + 'px';

        if (marqueeRaf) cancelAnimationFrame(marqueeRaf);
        marqueeRaf = requestAnimationFrame(() => {
            highlightIntersecting({ left, top, right: left + width, bottom: top + height });
        });
    };

    // Near an edge of the story map the range scrolls it, as dragging a card does
    const marqueeScrollTick = () => {
        if (!isMarquee) { marqueeScrollFrame = null; return; }
        marqueeScrollFrame = requestAnimationFrame(marqueeScrollTick);
        const { dx, dy } = edgeScroll(wrapper.getBoundingClientRect(), marqueePointer.x, marqueePointer.y);
        if (!dx && !dy) return;
        const before = { left: wrapper.scrollLeft, top: wrapper.scrollTop };
        wrapper.scrollLeft += dx;
        wrapper.scrollTop += dy;
        if (wrapper.scrollLeft !== before.left || wrapper.scrollTop !== before.top) drawMarquee();
    };

    document.addEventListener('mousemove', (e) => {
        if (mousedownTarget === null || isPanning) return;

        marqueePointer = { x: e.clientX, y: e.clientY };
        const start = startOnScreen();
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;

        if (!isMarquee && Math.abs(dx) < MARQUEE_THRESHOLD && Math.abs(dy) < MARQUEE_THRESHOLD) return;

        if (!isMarquee) {
            isMarquee = true;
            didMarquee = true;
            marqueeEl = document.createElement('div');
            marqueeEl.className = 'marquee-rect';
            document.body.appendChild(marqueeEl);
            wrapper.classList.add('marquee-active');
            _clearSelection();
            _updateSelectionUI();
            marqueeScrollFrame = requestAnimationFrame(marqueeScrollTick);
        }

        drawMarquee();
    });

    document.addEventListener('mouseup', (e) => {
        if (mousedownTarget === null) return;

        if (isMarquee) {
            finalizeMarqueeSelection();
            if (marqueeEl) marqueeEl.remove();
            marqueeEl = null;
            wrapper.classList.remove('marquee-active');
            isMarquee = false;
            if (marqueeRaf) { cancelAnimationFrame(marqueeRaf); marqueeRaf = null; }
            if (marqueeScrollFrame) { cancelAnimationFrame(marqueeScrollFrame); marqueeScrollFrame = null; }
            // Suppress the click event that follows mouseup so it doesn't clear the selection
            document.addEventListener('click', (ev) => ev.stopPropagation(), { capture: true, once: true });
        } else if (!e.target.closest(MARQUEE_SKIP_SELECTORS)) {
            _clearSelection();
            _updateSelectionUI();
        }

        mousedownTarget = null;
    });
};

