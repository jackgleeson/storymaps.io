// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Build with AI modal

import { dom } from '/src/ui/dom.js';
import { serialize } from '/src/core/serialization.js';
import { exportToYaml } from '/src/transfer/yaml.js';
import { showConfirm, showToast } from '/src/core/modals.js';

let _deps = {};

const _link = (url, label) => `<a href="https://${url}" target="_blank" rel="noopener noreferrer">${label || url}</a>`;

const buildAiInstructions = {
    lovable: `Paste this prompt at ${_link('lovable.dev')}`,
    v0: `Paste this prompt at ${_link('v0.app')}`,
    bolt: `Paste this prompt at ${_link('bolt.new')}`,
    replit: `Paste this prompt at ${_link('replit.com')}`,
    base44: `Paste this prompt at ${_link('base44.com')}`,
    chatgpt: `Paste this prompt at ${_link('chatgpt.com')}`,
    claude: `Paste this prompt at ${_link('claude.ai')}`,
    'claude-code': 'Paste this prompt into Claude Code in your terminal',
    codex: 'Paste this prompt into Codex CLI in your terminal',
    cursor: `Paste this prompt into Cursor composer (${/Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl'}+I)`,
    windsurf: `Paste this prompt into Windsurf Cascade (${/Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl'}+L)`,
    'github-copilot': 'Paste this prompt into GitHub Copilot agent chat',
    gemini: `Paste this prompt at ${_link('gemini.google.com')}`,
    'gemini-cli': 'Paste this prompt into Gemini CLI in your terminal',
};

const shellEscape = (s) => s.replace(/["\\`$]/g, '\\$&');

const chatTargets = new Set(['chatgpt', 'gemini']);
const promptSuffixTargets = new Set(['chatgpt', 'gemini', 'claude']);

const cliCommands = {
    'claude-code': 'claude',
    codex: 'codex',
    'gemini-cli': 'gemini',
};

// These work where the code is, so they're the ones that can add to an app that already exists
const codingAgents = new Set([...Object.keys(cliCommands), 'cursor', 'windsurf', 'github-copilot']);

// Add to Existing App is only offered to coding agents. Removing the option while it's picked
// puts the list back on Prototype.
const syncBuildModes = (isAgent) => {
    const modes = dom.buildAiModeSelect;
    const existing = modes.querySelector('option[value="existing"]');
    if (isAgent && !existing) modes.add(new Option('Add to Existing App', 'existing'));
    if (!isAgent && existing) existing.remove();
};

// The cards of a slice that a prompt can name, each with its step, in the order of the steps.
// Cards with no name are left out, and so are the steps of a partial, whose cards live in the partial.
const sliceCards = (slice) => _deps.state.columns.flatMap(step => step.partialMapId ? []
    : (slice.cards?.[step.id] || []).filter(card => oneLine(card.name)).map(card => ({ card, step })));

const oneLine = (text) => (text || '').replace(/\s+/g, ' ').trim();

// The Card list for the slice picked: every card in it under its step, after "All cards"
const fillCards = () => {
    const sel = dom.buildAiCard;
    const slice = _deps.state.slices[dom.buildAiSlice.value];
    sel.innerHTML = '';
    sel.add(new Option('All cards', ''));
    let group = null;
    let groupStep = null;
    (slice ? sliceCards(slice) : []).forEach(({ card, step }) => {
        if (step !== groupStep) {
            group = document.createElement('optgroup');
            group.label = oneLine(step.name) || 'Unnamed step';
            sel.appendChild(group);
            groupStep = step;
        }
        group.appendChild(new Option(oneLine(card.name), card.id));
    });
    sel.disabled = sel.options.length === 1;
};

const allTargetGrids = () => [dom.buildAiTargets, dom.buildAiTargets2, dom.buildAiTargets3];

const getSelectedTarget = () => {
    for (const grid of allTargetGrids()) {
        const sel = grid.querySelector('.selected');
        if (sel) return sel;
    }
    return null;
};

let _lastTargetId = null;

function updateBuildPrompt() {
    const { state } = _deps;
    const target = getSelectedTarget();
    const targetId = target?.dataset.target || 'lovable';
    const kind = target?.dataset.kind || 'builder';
    const isCli = targetId in cliCommands;
    const targetChanged = targetId !== _lastTargetId;
    _lastTargetId = targetId;
    const sel = dom.buildAiSlice;
    const sliceVal = sel.value;
    // The name alone: the list adds (closed) after a closed slice, which isn't part of its name
    const picking = sel.options[sel.selectedIndex];
    const sliceName = picking?.dataset.name || picking?.text || 'Slice 1';
    const extra = dom.buildAiInstructionsInput.value.trim();
    const isChat = chatTargets.has(targetId);
    const hasPromptSuffix = promptSuffixTargets.has(targetId);
    dom.buildAiCliToggleRow.style.display = isCli ? '' : 'none';
    if (!isCli) dom.buildAiCliToggle.checked = false;
    // Reset toggles when switching targets
    if (targetChanged) {
        dom.buildAiCliToggle.checked = isCli;
        dom.buildAiFetchToggle.checked = !isChat;
    }
    // Chat targets can't fetch URLs, so the map goes in the prompt. Terminal tools always fetch
    // or pull it: YAML doesn't survive being squeezed into a quoted shell command
    dom.buildAiFetchToggleRow.style.display = isChat || isCli ? 'none' : '';
    if (isChat) dom.buildAiFetchToggle.checked = false;
    if (isCli) dom.buildAiFetchToggle.checked = true;
    const useCli = isCli && dom.buildAiCliToggle.checked;
    const useFetch = dom.buildAiFetchToggle.checked;
    syncBuildModes(codingAgents.has(targetId));
    const mode = dom.buildAiModeSelect.value;
    const isPrototype = mode === 'prototype';
    const qualifier = isPrototype ? 'functional prototype' : 'full app';
    const slice = sliceVal === 'all' ? null : state.slices[sliceVal];
    // One card picked in the Card list: the prompt names it, its step and its slice, as the YAML has no card IDs
    const picked = slice && sliceCards(slice).find(c => c.card.id === dom.buildAiCard.value);
    const existingRules = "Read the existing code first, keep what's already there working, and follow its conventions.";
    const task = (where, q = '"') => {
        if (!picked) return mode === 'existing'
            ? `add the features listed in ${where} to the existing app in this project. ${existingRules}`
            : `build a ${qualifier} of the features listed in ${where}.`;
        const named = (text) => `${q}${isCli ? shellEscape(oneLine(text)) : oneLine(text)}${q}`;
        const step = oneLine(picked.step.name) ? `, under the ${named(picked.step.name)} step` : '';
        const place = `It is in ${where}${step}. Use the rest of the story map to see where it fits.`;
        return mode === 'existing'
            ? `add only the ${named(picked.card.name)} card to the existing app in this project. ${place} ${existingRules}`
            : `build a ${qualifier} of only the ${named(picked.card.name)} card. ${place}`;
    };
    // A slice with no name shows as "Slice 1" here, but the map has no slice by that name: point at it by position
    const sliceRef = (q) => !slice ? 'the full map'
        : slice.name ? `the ${q}${sliceName}${q} slice`
        : `slice ${+sliceVal + 1} in the slices list (it has no name)`;
    const scope = sliceRef('"');
    // The map on the site this app is served from, so a self-hosted copy points at itself
    const mapUrl = `${window.location.origin}/${encodeURIComponent(state.mapId)}`;
    // In a project, the link the agent reads is the project link to the map, as the address bar shows it.
    // The pull keeps the plain link: with a project link the CLI asks a question and writes into storymaps/
    const project = _deps.project?.();
    const yamlUrl = `${project ? `${window.location.origin}/p/${encodeURIComponent(project.id)}/${encodeURIComponent(state.mapId)}` : mapUrl}.yaml`;
    let prompt;
    if (isCli) {
        const cmd = cliCommands[targetId];
        const cliScope = slice?.name ? `the '${sliceName.replace(/'/g, "\\'")}' slice` : sliceRef();
        if (useCli) {
            const fileRef = targetId === 'codex' ? 'storymap.yml' : '@storymap.yml';
            let inner = `The storymap file ${fileRef} describes a product plan in user story map format. Use it as a structured specification. Your task: ${task(cliScope, "'")}`;
            if (extra) inner += ` ${shellEscape(extra)}`;
            prompt = `npx storymaps pull --force ${mapUrl} && ${cmd} "${inner}"`;
        } else {
            let inner = `The YAML at ${yamlUrl} describes a product plan in user story map format. Use it as a structured specification. Your task: ${task(cliScope, "'")}`;
            if (extra) inner += ` ${shellEscape(extra)}`;
            prompt = `${cmd} "${inner}"`;
        }
    } else if (useFetch) {
        let instructions = `The YAML at the URL below describes a product plan in user story map format.\nUse it as a structured specification. Your task: ${task(scope)}`;
        if (hasPromptSuffix && isPrototype) instructions += ' Output a single self-contained HTML file with inline CSS and JavaScript. Do not use frameworks that require a build step.';
        if (hasPromptSuffix && !isPrototype) instructions += ' Pick the tech stack yourself and provide the code.';
        if (extra) instructions += ` ${extra}`;
        prompt = `${instructions}\n\n${yamlUrl}`;
    } else {
        let instructions = `The YAML below describes a product plan in user story map format.\nUse it as a structured specification. Your task: ${task(scope)}`;
        if (hasPromptSuffix && isPrototype) instructions += ' Output a single self-contained HTML file with inline CSS and JavaScript. Do not use frameworks that require a build step.';
        if (hasPromptSuffix && !isPrototype) instructions += ' Pick the tech stack yourself and provide the code.';
        if (extra) instructions += ` ${extra}`;
        prompt = `${instructions}\n\n${exportToYaml(serialize())}`;
    }
    dom.buildAiPrompt.value = prompt;
    // A prompt for one card runs longer, so it gets the room to show in full
    dom.buildAiPrompt.rows = (useFetch || useCli) ? (picked ? 5 : 3) : Math.min(12, prompt.split('\n').length + 1);
    dom.buildAiInstructions.innerHTML = isCli
        ? 'Run this command in your terminal'
        : buildAiInstructions[targetId];
    dom.buildAiInstructionsInput.placeholder = kind === 'builder'
        ? 'Look and feel, key features, target audience...'
        : isCli || ['cursor', 'windsurf', 'github-copilot'].includes(targetId)
            ? 'Framework preferences, coding guidelines, testing strategy...'
            : 'Tech stack, look and feel, target audience...';
    dom.buildAiCopy.querySelector('span').textContent = isCli ? 'Copy Command' : 'Copy Prompt';
}

// Open the window on the first slice and the first tool, as it is each time
const openWindow = () => {
    const { state } = _deps;
    const sel = dom.buildAiSlice;
    sel.innerHTML = '';
    state.slices.forEach((s, i) => {
        const opt = document.createElement('option');
        const name = s.name || `Slice ${i + 1}`;
        const closed = closedState(s);
        opt.value = i;
        opt.dataset.name = name;
        opt.textContent = closed ? `${name} (${closed})` : name;
        // A complete slice is built already, so it is listed and can't be picked. A closed one
        // is only folded away, and can.
        opt.disabled = closed === 'complete';
        sel.appendChild(opt);
    });
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All Slices';
    sel.appendChild(allOpt);
    // Start on the first slice that can be picked
    const first = [...sel.options].find(opt => !opt.disabled);
    sel.value = first.value;
    allTargetGrids().forEach(g => g.querySelectorAll('.build-ai-target').forEach(b => b.classList.remove('selected')));
    dom.buildAiTargets.querySelector('.build-ai-target').classList.add('selected');
    _lastTargetId = null;
    dom.buildAiInstructionsInput.value = '';
    fillCards();
    updateBuildPrompt();
    dom.buildAiModal.classList.add('visible');
};

// "complete" or "closed" for a slice that is closed, as the story map shows it
const closedState = (slice) => (slice.collapsed ? (slice.closedReason === 'closed' ? 'closed' : 'complete') : null);

// Where a card sits in the slices, if a prompt can name it. Not in a complete slice, which can't be built.
const findSliceCard = (cardId) => {
    const { state } = _deps;
    for (let sliceIdx = 0; sliceIdx < state.slices.length; sliceIdx++) {
        if (closedState(state.slices[sliceIdx]) === 'complete') continue;
        if (sliceCards(state.slices[sliceIdx]).some(c => c.card.id === cardId)) return sliceIdx;
    }
    return -1;
};

export const canBuildCard = (cardId) => findSliceCard(cardId) >= 0;

// Build with AI from a card menu: the window opens with the slice and the card already picked
export const openForCard = (cardId) => {
    const sliceIdx = findSliceCard(cardId);
    if (sliceIdx < 0) {
        showToast('Name the card to build it on its own');
        return;
    }
    openWindow();
    dom.buildAiSlice.value = String(sliceIdx);
    fillCards();
    dom.buildAiCard.value = cardId;
    updateBuildPrompt();
};

export const closeModal = () => dom.buildAiModal.classList.remove('visible');

export const confirmClose = async () => {
    if (!dom.buildAiModal.classList.contains('visible')) return;
    if (await showConfirm('Close Build with AI?')) closeModal();
};

export const init = (deps) => {
    _deps = deps;
    const { showPrompt } = deps;

    dom.buildAiBtn.addEventListener('click', openWindow);

    const handleTargetClick = (e) => {
        const btn = e.target.closest('.build-ai-target');
        if (!btn) return;
        allTargetGrids().forEach(g => g.querySelectorAll('.build-ai-target').forEach(b => b.classList.remove('selected')));
        btn.classList.add('selected');
        updateBuildPrompt();
    };
    dom.buildAiTargets.addEventListener('click', handleTargetClick);
    dom.buildAiTargets2.addEventListener('click', handleTargetClick);
    dom.buildAiTargets3.addEventListener('click', handleTargetClick);
    dom.buildAiSlice.addEventListener('change', () => { fillCards(); updateBuildPrompt(); });
    dom.buildAiCard.addEventListener('change', updateBuildPrompt);
    dom.buildAiFetchToggle.addEventListener('change', updateBuildPrompt);
    dom.buildAiCliToggle.addEventListener('change', updateBuildPrompt);
    dom.buildAiModeSelect?.addEventListener('change', updateBuildPrompt);
    dom.buildAiInstructionsInput.addEventListener('input', updateBuildPrompt);
    dom.buildAiCopy.addEventListener('click', async () => {
        const label = dom.buildAiCopy.querySelector('span');
        try {
            await navigator.clipboard.writeText(dom.buildAiPrompt.value);
            const prev = label.textContent;
            label.textContent = 'Copied!';
            setTimeout(() => label.textContent = prev, 2000);
        } catch {
            await showPrompt('Copy this AI build prompt:', dom.buildAiPrompt.value);
        }
    });
    dom.buildAiModalClose.addEventListener('click', closeModal);
    dom.buildAiModal.addEventListener('click', (e) => { if (e.target === dom.buildAiModal) confirmClose(); });
};
