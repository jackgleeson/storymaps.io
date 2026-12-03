// Storymaps.io -- AGPL-3.0 -- see LICENCE for details
// Import Modules -- GitHub Issues Import via server proxy

import { showConfirm } from '/src/core/modals.js';
import {
    readSSE, verifyConnection,
    renderImportPreview, updateImportCount, buildStorymapFromImport, showImportMode } from '/src/transfer/import-helpers.js';
import { githubRepository } from '/src/transfer/export-issues.js';

let dom = null;
let onImportComplete = null;

export const init = (deps) => {
    dom = new Proxy({}, {
        get: (cache, id) => cache[id] ??= document.getElementById(id)
    });
    onImportComplete = deps.onImportComplete;
};

// ==================== Groups ====================

// Repositories with issue statuses give each issue a status category. The import knows planned,
// in progress and done: a backlog issue is planned, as in the Linear import. The three closed
// categories (completed, not planned, duplicate) are done.
const STATUS_FROM_CATEGORY = { backlog: 'planned', planned: 'planned', started: 'in-progress', completed: 'done', not_planned: 'done', duplicate: 'done' };

// Group the issues by milestone, or by parent issue. By milestone, a parent issue is left out:
// its sub-issues stand for it. By parent issue, each top parent issue is a group. Issues
// that belong to no group come last, in a group with no key.
// "useStatuses" takes the card status from the GitHub status where an issue has one. Otherwise
// an open issue is planned and a closed one is done.
export const groupGithubIssues = (issues, milestones, mode, { useStatuses = true } = {}) => {
    const card = (issue) => ({
        key: issue.identifier,
        summary: issue.summary,
        description: issue.description,
        status: (useStatuses && STATUS_FROM_CATEGORY[issue.statusCategory]) || issue.status,
        labels: issue.labels || [],
    });
    const groups = new Map();
    const loose = [];
    // A parent issue counts only when a sub-issue of it is in this list. Sub-issues in another
    // repository are not imported, so their parent stays a plain card.
    const parentNumbers = new Set(issues.map(issue => issue.parentNumber).filter(Boolean));
    const isParent = (issue) => issue.hasChildren && parentNumbers.has(issue.number);
    if (mode === 'parent') {
        // Sub-issues can nest. The top parent issue is the group, and every issue under it, at
        // any depth, is a card in that group.
        const byNumber = new Map(issues.map(issue => [issue.number, issue]));
        const top = (issue) => {
            const seen = new Set();
            while (byNumber.has(issue.parentNumber) && !seen.has(issue.number)) {
                seen.add(issue.number);
                issue = byNumber.get(issue.parentNumber);
            }
            return issue;
        };
        issues.filter(issue => isParent(issue) && !byNumber.has(issue.parentNumber)).forEach(issue => {
            groups.set(issue.number, { ...card(issue), cards: [] });
        });
        issues.filter(issue => !groups.has(issue.number)).forEach(issue => {
            const group = groups.get(top(issue).number);
            (group ? group.cards : loose).push(card(issue));
        });
        const epics = [...groups.values()].map(({ labels, ...group }) => group);
        if (loose.length) epics.push({ key: null, summary: 'No parent issue', cards: loose });
        return epics;
    }
    milestones.forEach(milestone => {
        groups.set(milestone.number, { key: `milestone-${milestone.number}`, summary: milestone.title, cards: [] });
    });
    issues.filter(issue => !isParent(issue)).forEach(issue => {
        const group = groups.get(issue.milestoneNumber);
        (group ? group.cards : loose).push(card(issue));
    });
    const epics = [...groups.values()].filter(group => group.cards.length);
    if (loose.length) epics.push({ key: null, summary: 'No milestone', cards: loose });
    return epics;
};

// ==================== GitHub Import State ====================

const githubImportState = {
    epics: [],
    issues: [],
    milestones: [],
    repository: '',
    fetching: false,
    mappingMode: 'milestone', // 'milestone' | 'parent'
    useStatuses: true
};

const TITLE = 'Import from GitHub';

// ==================== Modal Lifecycle ====================

export const showGithubImportModal = () => {
    Object.assign(githubImportState, { epics: [], issues: [], milestones: [], repository: '', fetching: false, mappingMode: 'milestone', useStatuses: true });
    dom.githubImportStage1.classList.remove('hidden');
    dom.githubImportStage2.classList.add('hidden');
    dom.githubImportTitle.textContent = TITLE;
    dom.githubImportProgress.classList.add('hidden');
    dom.githubImportProgressItems.innerHTML = '';
    dom.githubImportProgressBar.style.width = '0';
    dom.githubImportFetchBtn.disabled = false;
    dom.githubImportVerifyStatus.textContent = 'Optional - test before fetching';
    dom.githubImportVerifyStatus.className = 'export-verify-status';
    dom.githubImportVerifyBtn.disabled = false;
    dom.githubImportModal.classList.add('visible');
};

export const hideGithubImportModal = () => {
    dom.githubImportModal.classList.remove('visible');
    // Clear credentials from DOM
    dom.githubImportToken.value = '';
};

export const confirmCloseGithubImportModal = async () => {
    if (githubImportState.fetching) {
        if (await showConfirm('A fetch is in progress. Close anyway?')) {
            hideGithubImportModal();
        }
    } else if (await showConfirm('Close import dialog?')) {
        hideGithubImportModal();
    }
};

// ==================== Verify ====================

const credentials = () => ({
    repository: githubRepository(dom.githubImportRepository.value),
    token: dom.githubImportToken.value.trim(),
});

const showError = (text) => {
    dom.githubImportVerifyStatus.className = 'export-verify-status error';
    dom.githubImportVerifyStatus.textContent = text;
};

// The repository field takes a link too. One that names no repository gets its own message.
const missing = (body) => {
    if (!dom.githubImportRepository.value.trim() || !body.token) return 'Please fill in all fields';
    if (!body.repository) return 'Enter the repository as owner/name, or paste its link';
    return '';
};

export const verifyGithubImport = () => {
    const body = credentials();
    const problem = missing(body);
    if (problem) return showError(problem);
    verifyConnection('/api/export/github/verify', { ...body, forImport: true }, dom.githubImportVerifyStatus, dom.githubImportVerifyBtn);
};

// ==================== Fetch from GitHub ====================

export const fetchFromGithub = async () => {
    const body = credentials();
    const problem = missing(body);
    if (problem) return showError(problem);

    githubImportState.fetching = true;
    dom.githubImportFetchBtn.disabled = true;
    dom.githubImportProgress.classList.remove('hidden');
    dom.githubImportProgressItems.innerHTML = '';
    dom.githubImportProgressBar.style.width = '0';
    dom.githubImportProgressBar.classList.add('indeterminate');

    const addLine = (text, cls) => {
        const line = document.createElement('div');
        line.className = 'import-progress-line' + (cls ? ' ' + cls : '');
        line.textContent = text;
        dom.githubImportProgressItems.append(line);
        dom.githubImportProgressItems.scrollTop = dom.githubImportProgressItems.scrollHeight;
    };
    const stop = (text) => {
        addLine(text, 'error');
        dom.githubImportProgressBar.classList.remove('indeterminate');
        githubImportState.fetching = false;
        dom.githubImportFetchBtn.disabled = false;
    };

    addLine('Connecting to GitHub...');

    let response;
    try {
        response = await fetch('/api/import/github', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } catch (e) {
        stop(`Connection failed: ${e.message}`);
        return;
    }

    if (!response.ok) {
        try {
            const err = await response.json();
            stop(err.error || `HTTP ${response.status}`);
        } catch {
            stop(`HTTP ${response.status}`);
        }
        return;
    }

    await readSSE(response,
        (eventType, data) => {
            if (data.phase === 'issues' && data.total) addLine(`Fetching issues... ${data.fetched} of ${data.total}`);
        },
        (data) => {
            dom.githubImportProgressBar.classList.remove('indeterminate');
            dom.githubImportProgressBar.style.width = '100%';
            githubImportState.issues = data.issues || [];
            githubImportState.milestones = data.milestones || [];
            githubImportState.repository = data.repository || body.repository;
            githubImportState.fetching = false;
            if (!githubImportState.issues.length) {
                stop('No issues found in this repository');
                return;
            }
            addLine(`Found ${githubImportState.issues.length} issues`, 'success');
            // Milestones when there are some to choose between, parent issues otherwise
            githubImportState.mappingMode = githubImportState.milestones.length >= 2 ? 'milestone' : 'parent';
            regroup();
            showGithubImportStage2();
        },
        (data) => stop(data.error || 'Unknown error from GitHub')
    );

    // If stream ended without done event
    if (githubImportState.fetching) {
        githubImportState.fetching = false;
        dom.githubImportFetchBtn.disabled = false;
    }
};

// ==================== Stage Navigation ====================

export const showGithubImportStage1 = () => {
    dom.githubImportStage2.classList.add('hidden');
    dom.githubImportStage1.classList.remove('hidden');
    dom.githubImportFetchBtn.disabled = false;
    dom.githubImportTitle.textContent = TITLE;
};

const githubPreviewDomRefs = () => ({
    previewHeader: dom.githubImportPreviewHeader,
    mode: dom.githubImportMode,
    preview: dom.githubImportPreview
});

// GitHub issues are open or closed. Repositories with issue statuses say more.
const githubWords = () => ({
    ...(githubImportState.mappingMode === 'milestone'
        ? { group: ['milestone', 'milestones'], entityName: 'milestone' }
        : { group: ['parent issue', 'parent issues'], entityName: 'parent' }),
    item: ['issue', 'issues'],
    statusNames: githubImportState.useStatuses
        ? { planned: 'Not started', 'in-progress': 'In progress', done: 'Closed' }
        : { planned: 'Open', done: 'Closed' },
});

const regroup = () => {
    githubImportState.epics = groupGithubIssues(githubImportState.issues, githubImportState.milestones,
        githubImportState.mappingMode, { useStatuses: githubImportState.useStatuses });
};

const githubUpdateCount = () => updateImportCount(githubImportState.epics, dom.githubImportCount, githubWords());

const renderGithubPreview = () => {
    renderImportPreview(githubImportState.epics, githubImportState.repository, githubPreviewDomRefs(), githubUpdateCount, githubWords());
    githubUpdateCount();
};

const showGithubImportStage2 = () => {
    dom.githubImportStage1.classList.add('hidden');
    dom.githubImportStage2.classList.remove('hidden');
    dom.githubImportTitle.textContent = 'Review Import';
    showImportMode(dom.githubImportMode);
    const radios = dom.githubImportMappingMode.querySelectorAll('input[name="githubMappingMode"]');
    for (const r of radios) r.checked = (r.value === githubImportState.mappingMode);
    const sources = dom.githubImportStatusSource.querySelectorAll('input[name="githubStatusSource"]');
    for (const r of sources) r.checked = (r.value === (githubImportState.useStatuses ? 'status' : 'state'));
    renderGithubPreview();
};

// ==================== Mapping Mode Toggle ====================

export const handleGithubMappingModeChange = (value) => {
    if (value === githubImportState.mappingMode) return;
    githubImportState.mappingMode = value;
    regroup();
    renderGithubPreview();
};

// The card status: from the GitHub status where an issue has one, or from open and closed only
export const handleGithubStatusSourceChange = (value) => {
    const useStatuses = value === 'status';
    if (useStatuses === githubImportState.useStatuses) return;
    githubImportState.useStatuses = useStatuses;
    regroup();
    renderGithubPreview();
};

// ==================== Confirm Import ====================

export const confirmGithubImport = () => {
    const links = new Map([
        ...githubImportState.issues.map(issue => [issue.identifier, issue.url]),
        ...githubImportState.milestones.map(milestone => [`milestone-${milestone.number}`, milestone.url]),
    ]);
    const data = buildStorymapFromImport(
        githubImportState.epics,
        githubImportState.repository,
        (key) => links.get(key) || '',
        githubWords()
    );
    if (data.steps.length === 0) return;
    const mode = dom.githubImportMode?.querySelector('input:checked')?.value || 'replace';
    hideGithubImportModal();
    onImportComplete(data, { mode });
};
