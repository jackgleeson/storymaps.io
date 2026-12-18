// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Freeze the labels at the left (the slice names and the Users, Activities and Steps labels)
// while scrolling sideways. The choice is saved per browser, like the frozen rows, and never
// touches the map itself.
//
// The labels sit inside the zoomed parts of the map, where position: sticky drifts, so they are
// moved by the distance scrolled instead. Where the browser can tie an animation to the scroll
// position, that does the moving, in step with the scroll on every frame. Elsewhere a scroll
// listener sets the distance.

import { dom } from '/src/ui/dom.js';
import { mapBody } from '/src/ui/map-top.js';

const STORAGE_KEY = 'freezeLabels';

const scrollDriven = typeof CSS !== 'undefined'
    && CSS.supports('animation-timeline: --map-scroll-x')
    && CSS.supports('animation-range: 1px 2px');

let on = true;
// The scroll position where the labels reach the left edge, or null when they aren't frozen
let stickAt = null;
// How far the labels can travel before they reach the right end of the map, in screen pixels
let travel = 0;
let zoom = 1;
// The space the map area keeps at its left, as it does on a phone. The stuck labels keep it too.
let gutter = 0;

// On unless turned off, except on a phone or tablet, where the labels take up too much of a
// small screen: there it is off unless turned on
const startsOn = () => !window.matchMedia('(pointer: coarse)').matches;

const readOn = () => {
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch {}
    return saved === 'on' || (saved !== 'off' && startsOn());
};

export const isFreezeLabelsOn = () => on;

const onScroll = () => {
    if (stickAt === null) return;
    const wrapper = dom.storyMapWrapper;
    const moved = Math.min(Math.max(wrapper.scrollLeft - stickAt, 0), travel);
    wrapper.classList.toggle('labels-stuck', moved > 1);
    if (!scrollDriven) wrapper.style.setProperty('--freeze-labels-x', `${moved / zoom}px`);
};

const clear = (wrapper) => {
    stickAt = null;
    travel = 0;
    wrapper.classList.remove('freeze-labels', 'freeze-labels-scroll', 'labels-stuck');
    for (const name of ['from', 'to', 'max', 'x', 'gutter', 'room']) wrapper.style.removeProperty(`--freeze-labels-${name}`);
};

// Work out where the labels start to stick and how far they can go. Runs after every render,
// zoom and resize, never on scroll.
const update = () => {
    const map = dom.storyMap;
    const wrapper = dom.storyMapWrapper;
    if (!map || !wrapper) return;
    const body = on ? mapBody(map) : null;
    const label = body?.querySelector('.slice-label-container');
    if (!label) { clear(wrapper); return; }

    zoom = parseFloat(map.style.getPropertyValue('--zoom')) || 1;
    const view = wrapper.getBoundingClientRect();
    const rect = body.getBoundingClientRect();
    if (!rect.width) { clear(wrapper); return; }
    gutter = parseFloat(getComputedStyle(wrapper).paddingLeft) || 0;
    stickAt = wrapper.scrollLeft + rect.left - view.left - wrapper.clientLeft - gutter;
    // A slice can be wider than the part of the map that holds it, so measure the slice. Not the
    // scroll width, which grows as the labels move.
    travel = Math.max(0, (label.parentElement.offsetWidth - label.offsetWidth) * zoom);

    wrapper.classList.add('freeze-labels');
    wrapper.style.setProperty('--freeze-labels-gutter', `${gutter / zoom}px`);
    // The width left beside the stuck labels, for the banner of a complete slice
    wrapper.style.setProperty('--freeze-labels-room', `${Math.max(0, (wrapper.clientWidth - gutter) / zoom - label.offsetWidth)}px`);
    wrapper.classList.toggle('freeze-labels-scroll', scrollDriven);
    if (scrollDriven) {
        wrapper.style.setProperty('--freeze-labels-from', `${stickAt}px`);
        // A range with no length has no progress to give
        wrapper.style.setProperty('--freeze-labels-to', `${stickAt + Math.max(travel, 1)}px`);
        wrapper.style.setProperty('--freeze-labels-max', `${travel / zoom}px`);
    }
    onScroll();
};

// How much of the left of the map area the frozen labels cover once they stick, in screen pixels,
// so scrolling to a card can land it beside them
export const frozenLabelsWidth = () => {
    if (stickAt === null) return 0;
    const label = dom.storyMap.querySelector('.slice-label-container');
    return label ? gutter + label.offsetWidth * zoom : 0;
};

export const setFreezeLabels = (value) => {
    on = !!value;
    try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off'); } catch {}
    update();
};

export const init = () => {
    const map = dom.storyMap;
    const wrapper = dom.storyMapWrapper;
    if (!map || !wrapper) return;

    on = readOn();

    // Render replaces the rows, and zoom changes the map's inline style
    new MutationObserver(update).observe(map, { attributes: true, attributeFilter: ['style'] });
    new MutationObserver(update).observe(map, { childList: true, subtree: true });
    const resize = new ResizeObserver(update);
    resize.observe(map);
    resize.observe(wrapper);
    wrapper.addEventListener('scroll', onScroll, { passive: true });

    update();
};
