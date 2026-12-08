// Storymaps.io — AGPL-3.0 — see LICENCE for details
// The guide that follows an issue tracker import. The cards arrive as one big pile, and the way to
// turn a pile into a story map is to build the backbone first: who it's for, what they're
// trying to do, and the steps they take. Only then do the cards have somewhere to go.
//
// It lights one thing at a time, like the tour, and uses the tour's spotlight to do it. It
// knows nothing about any one tracker: it reads the story map as it is, so it works after an
// import from any of them, by API or by file. To use it, call start() once the imported cards
// are on the story map.

import { state, createColumn, pushUndo } from '/src/core/state.js';
import { CARD_COLORS, el } from '/src/core/constants.js';
import { copyText } from '/src/core/clipboard.js';
import * as tour from '/src/features/tour.js';
import { zoomToFit, zoomForTyping } from '/src/ui/navigation.js';

export const IMPORTED_SLICE = 'Imported';
// The guide to the backbone, for people who arrive from an issue tracker without the idea
const BACKBONE_DOCS = '/docs/define-the-story-map-backbone';
const DELETE_SLICE_DOCS = '/docs/plan-releases-with-story-map-slices#delete-a-slice';
const AI_CHAT_DOCS = '/docs/make-a-story-map-with-an-ai-chat';

// What the story map already has. A part of the backbone that is named needs no step.
export const backboneNeeds = (map) => {
    const named = (cards) => (cards || []).some(card => (card.name || '').trim());
    const steps = map.columns.filter(column => !column.hidden && !column.partialMapId);
    const pile = map.slices.find(slice => slice.name === IMPORTED_SLICE);
    return {
        user: !Object.values(map.users).some(named),
        activity: !Object.values(map.activities).some(named),
        steps: steps.length > 0 && !steps.some(column => (column.name || '').trim()),
        cards: pile ? Object.values(pile.cards).reduce((n, cards) => n + cards.filter(card => (card.name || '').trim()).length, 0) : 0,
    };
};

const STEP_FIELDS = '.steps-row .step:not(.phantom-step) .step-text';
let _renderAndSave = null;   // redraws and saves the story map after the guide changes it

// A big import is fitted to the window, which leaves the cards too small to type on. So the
// backbone is shown big enough to type on, from the start of the story map, and the last step
// fits everything to the window again to show the pile. The zoom buttons stay in reach
// throughout, for anyone who wants it bigger or smaller.
const show = (zoom) => () => {
    zoom();
    tour.reposition();
};

const isStep = (column) => !column.hidden && !column.partialMapId;
const hasName = (item) => !!(item.name || '').trim();

// Add a blank step at the end of the backbone, so the journey can be as long as it needs to be
export const addStep = (map) => {
    const column = createColumn('');
    map.columns.push(column);
    map.users[column.id] = [];
    map.activities[column.id] = [];
    map.slices.forEach(slice => { slice.cards[column.id] = []; });
    return column;
};

// Make the backbone exactly the steps that were named. The import makes a column for every pile
// of cards, so there are usually spare ones. The unnamed steps go, and the pile is dealt again
// under the named ones, in the same order: where a card sits in the pile means nothing yet.
// Anything else under an unnamed step moves to the first named one, so nothing is lost.
// With no step named, or none spare, nothing changes. Returns whether anything did.
export const fitBackbone = (map) => {
    const steps = map.columns.filter(isStep);
    const named = steps.filter(hasName);
    const spare = steps.filter(step => !hasName(step));
    if (!named.length || !spare.length) return false;
    const first = named[0];

    // The pile, read as it was dealt: along each row from the left, then the next row down
    const pile = map.slices.find(slice => slice.name === IMPORTED_SLICE);
    if (pile) {
        const cells = steps.map(step => pile.cards[step.id] || []);
        const rows = Math.max(0, ...cells.map(cell => cell.length));
        const cards = [];
        for (let row = 0; row < rows; row++) cells.forEach(cell => { if (cell[row]) cards.push(cell[row]); });
        steps.forEach(step => { pile.cards[step.id] = []; });
        cards.forEach((card, i) => pile.cards[named[i % named.length].id].push(card));
    }

    spare.forEach(step => {
        // A user or an activity that was named under a spare step keeps its place at the start
        [map.users, map.activities].forEach(row => {
            (row[step.id] || []).filter(hasName).forEach(card => row[first.id].push(card));
            delete row[step.id];
        });
        map.slices.forEach(slice => {
            (slice.cards[step.id] || []).filter(hasName).forEach(card => slice.cards[first.id].push(card));
            delete slice.cards[step.id];
        });
    });
    map.columns = map.columns.filter(column => !spare.includes(column));
    return true;
};

// The steps to show, for a story map that needs these parts
export const guideSteps = (needs) => {
    const count = needs.cards === 1 ? '1 imported card is' : `${needs.cards} imported cards are`;
    const first = `Your ${count} safe in the <strong>${IMPORTED_SLICE}</strong> slice. Before you move any, build the backbone: who it's for, what they're trying to do and the steps they take. `
        + `If you don't know what a backbone is, <a href="${BACKBONE_DOCS}" target="_blank" rel="noopener">catch up here</a>.<br><br>`;
    const backbone = [
        needs.user && {
            target: '.users-row .story-card',
            focus: '.users-row .story-card .story-text',
            onEnter: show(zoomForTyping),
            title: 'Who is it for?',
            body: 'Type a name on the red card, such as <strong>Customer</strong>.',
            icon: '\u{1F464}',
        },
        needs.activity && {
            target: '.activities-row .story-card',
            focus: '.activities-row .story-card .story-text',
            onEnter: show(zoomForTyping),
            title: 'What are they trying to do?',
            body: 'Type it on the blue card, such as <strong>Order a coffee</strong>.',
            icon: '\u{1F3AF}',
        },
        needs.steps && {
            target: '.steps-row',
            clipRight: '.step:not(.phantom-step)',
            focus: STEP_FIELDS,
            fields: STEP_FIELDS,
            onEnter: show(zoomForTyping),
            // Enter on the last step adds another; moving on keeps only the steps that were named
            addField: () => {
                addStep(state);
                _renderAndSave?.();
            },
            onLeave: () => {
                const steps = state.columns.filter(isStep);
                if (!steps.some(hasName) || steps.every(hasName)) return;
                pushUndo();
                fitBackbone(state);
                _renderAndSave?.();
            },
            title: 'What steps do they take?',
            body: 'Name the green cards from left to right, in the order the user takes them, such as <strong>Browse menu</strong>, <strong>Pay</strong>, <strong>Pick up order</strong>. Enter moves to the next one, and adds another after the last. Steps you leave blank are taken away when you move on.',
            icon: '\u{1F9ED}',
        },
    ].filter(Boolean);
    if (backbone.length) backbone[0] = { ...backbone[0], body: first + backbone[0].body };

    // The last step dims nothing: this is where the work starts, so cards can be dragged, opened and selected
    return [...backbone, {
        free: true,
        onEnter: show(zoomToFit),
        title: 'Now place the cards',
        body: `${backbone.length ? 'That is the backbone, so every card has somewhere to go. ' : 'The backbone is already here, so every card has somewhere to go. '}`
            + `Drag each card up out of <strong>${IMPORTED_SLICE}</strong> into a release, under the step it belongs to. Select several to move them together.<br><br>When the <strong>${IMPORTED_SLICE}</strong> slice is empty, <a href="${DELETE_SLICE_DOCS}" target="_blank" rel="noopener">delete it</a>.`,
        icon: '\u{1F4CB}',
    }];
};

// The slice the chat moves the cards it could not place into
export const UNUSED_SLICE = 'Unused';

// What to paste into a connected AI chat for a head start: the chat drafts the backbone from the
// imported cards and puts each one under its step, and the person corrects it. The cards stay in
// the Imported slice. The empty slice above it is for the guide, where the first release is
// dragged up into it, so here the chat deletes it. Every card for something a user does gets a
// step, however far off its release: said plainly, because a chat told only to set aside what
// does not fit picked an MVP and set half the backlog aside. Only chores and duplicates go in a
// slice of their own, and the notes get a summary to read later.
export const headStartPrompt = (link) => `This story map is a backlog imported from an issue tracker: ${link}. `
    + 'Work out the journey its users take, and name the users, activities and steps. '
    + `Then move each card in the ${IMPORTED_SLICE} slice under the step it belongs to, keeping it in that slice. `
    + 'Every card for something a user does belongs under a step, even one for a far-off release. '
    + 'When a group of cards has no step, add a step or an activity for them. '
    + 'A card that is ambitious, speculative or vague still goes under the step it is closest to. '
    + `Move only the cards that are not part of any user's journey, such as technical chores and duplicates, into a new slice named ${UNUSED_SLICE}, below ${IMPORTED_SLICE}, and tell me which they are. `
    + `Delete the empty slice with no name above ${IMPORTED_SLICE}. `
    + `To finish, write a short summary of the story map in its notes: who it is for, the journey they take, and which cards went to ${UNUSED_SLICE}.`;

const PEN_ICON = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const SPARK_ICON = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/><path d="M19 15v4"/><path d="M17 17h4"/></svg>';

// Asked once, when an import lands on a story map with no backbone: copy a prompt for an AI chat
// to draft it, which comes first, or build it by hand with the guide. Resolves 'guide' or null.
const chooseStart = (cards) => new Promise((resolve) => {
    const count = cards === 1 ? '1 card' : `${cards} cards`;
    const overlay = el('div', 'modal-overlay visible import-start-overlay');
    const modal = el('div', 'modal import-start', { html: `
<h2 id="importStartTitle">${count} imported. Now make ${cards === 1 ? 'it' : 'them'} a story map</h2>
<p class="import-start-lead">${cards === 1 ? 'It is' : 'They are'} safe in the <strong>${IMPORTED_SLICE}</strong> slice. ${cards === 1 ? 'It needs' : 'They need'} a backbone before ${cards === 1 ? 'it has' : 'they have'} somewhere to go. Pick how to start.</p>
<div class="import-start-options">
<div class="import-start-option">${SPARK_ICON}
<h3>Get a head start with AI</h3>
<p>A prompt is an instruction to paste into an AI chat. Copy this one and send it in a chat that is connected to Storymaps.io. The chat drafts the backbone and puts each card under its step. Cards it cannot place go in a slice named <strong>${UNUSED_SLICE}</strong>. You correct what it gets wrong. <a href="${AI_CHAT_DOCS}" target="_blank" rel="noopener">How to connect a chat</a></p>
<button type="button" class="btn import-start-ai">Copy the prompt</button>
<p class="import-start-next" role="status" hidden></p>
<textarea class="import-start-prompt" readonly hidden rows="7" aria-label="Prompt for an AI chat"></textarea>
</div>
<div class="import-start-option">${PEN_ICON}
<h3>Build the backbone yourself</h3>
<p>Name who it is for, what they are trying to do and the steps they take. A short guide shows you how.</p>
<button type="button" class="btn btn-secondary import-start-guide">Start the guide</button>
</div>
</div>
<button type="button" class="import-start-later">Not now</button>` });
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'importStartTitle');
    overlay.appendChild(modal);

    const close = (choice) => {
        overlay.remove();
        resolve(choice);
    };
    const later = modal.querySelector('.import-start-later');
    const ai = modal.querySelector('.import-start-ai');
    modal.querySelector('.import-start-guide').addEventListener('click', () => close('guide'));
    later.addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
    ai.addEventListener('click', async () => {
        const prompt = headStartPrompt(`${window.location.origin}${window.location.pathname}`);
        later.textContent = 'Done';
        const next = modal.querySelector('.import-start-next');
        next.hidden = false;
        if (await copyText(prompt)) {
            ai.textContent = 'Copied';
            next.textContent = 'Now paste it into your AI chat and send it.';
            return;
        }
        // Nothing can copy here, so the prompt is shown to copy by hand. The dialog stays open.
        const field = modal.querySelector('.import-start-prompt');
        field.value = prompt;
        field.hidden = false;
        ai.hidden = true;
        field.focus();
        field.select();
        field.scrollTop = 0;
        next.textContent = 'Copy the prompt, then paste it into your AI chat and send it.';
    });

    document.body.appendChild(overlay);
    ai.focus();
});

const dialogOpen = () => !!document.querySelector('.modal-overlay.visible');

// Start the guide for the story map that is open. Does nothing when no imported cards are
// waiting, or while the tour or another guide is running. A dialog that opens with the story
// map, such as the one that asks for a name, goes first: the guide waits for it to close.
export const start = ({ renderAndSave } = {}) => {
    _renderAndSave = renderAndSave || null;
    const mapId = state.mapId;
    if (!backboneNeeds(state).cards || tour.isActive()) return;
    let tries = 0;
    const begin = () => {
        if (state.mapId !== mapId || tour.isActive()) return;
        if (dialogOpen()) {
            if (++tries < 240) setTimeout(begin, 500);   // up to two minutes
            return;
        }
        // Read the story map again: it may have changed while a dialog was open
        const needs = backboneNeeds(state);
        if (!needs.cards) return;
        const run = () => tour.runSteps(guideSteps(needs), { typing: true, placement: 'right', skipLabel: 'Skip the guide', finishLabel: 'Got it' });
        // With a backbone already there, the guide goes straight to placing the cards
        if (!(needs.user || needs.activity || needs.steps)) return run();
        chooseStart(needs.cards).then((choice) => {
            if (choice === 'guide' && state.mapId === mapId && !tour.isActive()) run();
        });
    };
    // The import has only just been drawn and fitted to the window; let that settle first
    setTimeout(begin, 400);
};
