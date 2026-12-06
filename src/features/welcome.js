// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Welcome screen, counter, tutorial toast, new/copy/sample map creation

import { isLesson } from '/src/features/lesson.js';
import { dom } from '/src/ui/dom.js';
import { state, initState, hasContent } from '/src/core/state.js';
import { deserialize } from '/src/core/serialization.js';
import { shiftSliceDates } from '/src/core/constants.js';
import { closeMainMenu, zoomToFit } from '/src/ui/navigation.js';
import { clearPresence, clearCursors } from '/src/ui/presence.js';
import { clearLockSubscription, updateLockUI, lockState } from '/src/core/lock.js';
import { destroyYjs } from '/src/core/yjs.js';
import { showAlert, showConfirm } from '/src/core/modals.js';
import * as tour from '/src/features/tour.js';
import { closeSearch } from '/src/features/search.js';
import * as projects from '/src/features/projects.js';
import * as recentMaps from '/src/features/recent-maps.js';
import * as bookmarkNudge from '/src/features/bookmark-nudge.js';
import { MAX_PROJECT_MAPS, projectPath } from '/src/core/project-links.js';

let _deps = {};

export const init = (deps) => { _deps = deps; };

// Counter state
let counterLoaded = false;
let legendAutoOpened = false;
// A practice story map opened from a docs lesson (?lesson) leaves the Overview closed, so it doesn't
// cover the story map beside the lesson. Read before the app swaps /new or /sample/<name> for the
// link of the map.
const _lesson = new URLSearchParams(location.search).has('lesson');
let activeMappersInterval = null;

const setCounterValue = (count) => {
    if (!dom.welcomeCounter) return;
    dom.welcomeCounter.innerHTML = `\u{1f4ca} <span class="count">${count.toLocaleString()}</span> story maps created`;
    dom.welcomeCounter.classList.add('visible');
};

const updateActiveMappers = async () => {
    try {
        const res = await fetch('/api/stats');
        const data = await res.json();
        if (!counterLoaded) {
            const count = data.mapCount || 0;
            if (count > 0) {
                localStorage.setItem('mapCount', count);
                setCounterValue(count);
            }
            counterLoaded = true;
        }
        if (dom.activeMappers && document.body.classList.contains('welcome-visible')) {
            if (data.activeUsers > 0) {
                dom.activeMappers.textContent = `${data.activeUsers} ${data.activeUsers === 1 ? 'user' : 'users'} mapping now`;
                dom.activeMappers.classList.add('visible');
            } else {
                dom.activeMappers.classList.remove('visible');
            }
        }
    } catch {
        // Silently fail - counter is non-essential
    }
};

const subscribeToCounter = async () => {
    if (!dom.welcomeCounter || counterLoaded) return;

    const cached = localStorage.getItem('mapCount');
    if (cached) {
        setCounterValue(parseInt(cached));
    }

    await updateActiveMappers();
    activeMappersInterval = setInterval(updateActiveMappers, 5_000);
};

const unsubscribeFromCounter = () => {
    counterLoaded = false;
    dom.welcomeCounter?.classList.remove('visible');
    dom.activeMappers?.classList.remove('visible');
    if (activeMappersInterval) {
        clearInterval(activeMappersInterval);
        activeMappersInterval = null;
    }
};

export const showWelcomeScreen = () => {
    state.mapLoaded = false;
    document.body.classList.add('welcome-visible');
    dom.welcomeScreen.classList.add('visible');
    bookmarkNudge.stop();
    recentMaps.updateHomeLine();
    dom.storyMapWrapper.classList.remove('visible');
    dom.boardName.classList.add('hidden');
    dom.zoomControls.classList.add('hidden');
    dom.controlsRight?.classList.add('hidden');
    dom.controlsRight?.classList.remove('panel-open');
    dom.panelBody?.querySelectorAll('.panel-section').forEach(s => s.classList.remove('open'));
    document.querySelectorAll('.panel-tab').forEach(t => t.classList.remove('active'));
    closeSearch();
    clearPresence();
    clearCursors();
    clearLockSubscription();
    updateLockUI();
    subscribeToCounter();
};

export const hideWelcomeScreen = () => {
    state.mapLoaded = true;
    document.body.classList.remove('welcome-visible');
    // The home page scrolls, the map page doesn't: start the map at the top
    window.scrollTo(0, 0);
    dom.welcomeScreen.classList.remove('visible');
    dom.storyMapWrapper.classList.add('visible');
    dom.boardName.classList.remove('hidden');
    dom.zoomControls.classList.remove('hidden');
    dom.controlsRight?.classList.remove('hidden');
    dom.searchBtn.style.display = '';
    dom.undoBtn.style.display = '';
    dom.redoBtn.style.display = '';
    dom.buildAiBtn.style.display = '';
    unsubscribeFromCounter();
    if (!legendAutoOpened && !_lesson && window.matchMedia('(pointer: fine)').matches) {
        _deps.switchPanelTab('legend');
        legendAutoOpened = true;
    }
};

const LOADING_TEXT = 'Loading map...';
export const SLOW_LOADING_TEXT = 'Still loading. The connection is slow.';

// "slow" changes the line under the spinner, for a story map that is taking a long time to arrive
export const showLoading = ({ slow = false } = {}) => {
    const line = dom.loadingIndicator.querySelector('span');
    if (line) line.textContent = slow === true ? SLOW_LOADING_TEXT : LOADING_TEXT;
    dom.loadingIndicator.classList.add('visible');
};

export const hideLoading = () => {
    dom.loadingIndicator.classList.remove('visible');
};

export const showTutorialToast = () => {
    // Beside a lesson, the bar above the practice story map carries these tips
    if (!window.matchMedia('(pointer: fine)').matches || isLesson()) return;
    const isMac = navigator.platform.includes('Mac') || navigator.userAgent.includes('Mac');
    const shortcutEl = dom.tutorialToast.querySelector('.reset-shortcut-key');
    if (isMac && shortcutEl) shortcutEl.textContent = 'Shift + 0';
    dom.tutorialToast.classList.add('visible');
    const dismiss = () => {
        dom.tutorialToast.classList.remove('visible');
        clearTimeout(timer);
    };
    const timer = setTimeout(dismiss, 5000);
    dom.tutorialToastClose.addEventListener('click', dismiss, { once: true });
};

export const startNewMap = async () => {
    hideWelcomeScreen();
    showLoading();
    initState();
    const mapId = await _deps.newMapId();
    state.mapId = mapId;
    history.replaceState({ mapId }, '', `/${mapId}`);
    dom.boardName.value = state.name;
    _deps.render();
    await _deps.createYjsDoc(mapId);
    _deps.subscribeToMap(mapId);
    hideLoading();
    requestAnimationFrame(zoomToFit);
    setTimeout(showTutorialToast, 800);
    _deps.saveToStorage();
};

// Fetch a sample map, with its slice dates moved so the first is two weeks from today
const fetchSample = async (name) => {
    const response = await fetch(`/samples/${name}.json`, { cache: 'no-cache' });
    if (!response.ok) throw new Error();
    const start = new Date();
    start.setDate(start.getDate() + 14);
    const pad = (n) => String(n).padStart(2, '0');
    return shiftSliceDates(await response.json(), `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`);
};

// A sample always opens as a new map, so it can never replace a map someone is working on.
// Opened from a map, it gets its own history entry, so Back returns to that map.
export const startWithSample = async (sampleName, { showToast = true } = {}) => {
    const fromMap = !!state.mapId;
    if (fromMap) _deps.saveToStorage();
    hideWelcomeScreen();
    showLoading();
    destroyYjs();
    initState();
    const mapId = await _deps.newMapId();
    state.mapId = mapId;
    history[fromMap ? 'pushState' : 'replaceState']({ mapId }, '', `/${mapId}`);

    try {
        deserialize(await fetchSample(sampleName));
    } catch {
        await showAlert('Failed to load sample');
    }
    dom.boardName.value = state.name;
    _deps.render();
    await _deps.createYjsDoc(mapId);
    _deps.subscribeToMap(mapId);
    hideLoading();
    requestAnimationFrame(zoomToFit);
    if (showToast) setTimeout(showTutorialToast, 800);
    _deps.saveToStorage();
};

export const newMap = async () => {
    _deps.saveToStorage();
    if (hasContent() && !await showConfirm('Create a new story map?\n\nYou can return to this map using the back button.')) {
        return;
    }
    destroyYjs();

    state.mapId = null;

    hideWelcomeScreen();

    initState();
    dom.boardName.value = '';
    _deps.render();
    requestAnimationFrame(zoomToFit);

    const mapId = await _deps.newMapId();
    state.mapId = mapId;
    history.pushState({ mapId }, '', `/${mapId}`);

    await _deps.createYjsDoc(mapId);
    _deps.subscribeToMap(mapId);
    _deps.saveToStorage();
};

// A new map from the Add map panel of a project, made in the page, as a copy is. Loading
// /p/<project>/new instead would end full screen, as any page load does. Beside a lesson the page
// stays as it is, so the new map still ticks the tasks of the lesson around it.
export const newMapInProject = async (projectId) => {
    const problem = await projects.roomForNewMap(projectId);
    if (problem) {
        await showAlert(problem.message);
        return;
    }
    _deps.saveToStorage();
    destroyYjs();
    state.mapId = null;
    initState();
    dom.boardName.value = state.name;
    _deps.render();
    requestAnimationFrame(zoomToFit);

    const mapId = await _deps.newMapId();
    state.mapId = mapId;
    projects.expectNew(projectId, mapId);
    history.pushState({ mapId }, '', projectPath(projectId, mapId));

    await _deps.createYjsDoc(mapId);
    _deps.subscribeToMap(mapId);
    await projects.joinNew(projectId);
    _deps.saveToStorage();
};

// A copy of a map shown in a project goes in the project too, next to the original
export const copyMap = async () => {
    _deps.saveToStorage();
    const project = projects.current();
    const original = state.mapId;
    // A locked project takes nothing new, so a copy made from it stays outside it
    const joins = project && !project.locked && project.mapCount < MAX_PROJECT_MAPS;
    const aCopy = lockState.isLocked ? 'An unlocked copy' : 'A copy';
    let message = `Copy this map?\n\n${aCopy} will be created with a new URL.`;
    if (joins) message = `Copy this map?\n\n${aCopy} will be created with a new URL, and added to ${project.name} ${lockState.isLocked ? 'as a new tab ' : ''}next to this map.`;
    else if (project?.locked) message += ` ${project.name} is locked, so the copy won't be in it.`;
    else if (project) message += ` ${project.name} already has ${MAX_PROJECT_MAPS} maps, the most a project can hold, so the copy won't be in it.`;
    if (!await showConfirm(message)) {
        return;
    }
    destroyYjs();

    const currentName = dom.boardName.value || 'Untitled';
    state.name = `${currentName} (Copy)`;
    dom.boardName.value = state.name;

    const mapId = await _deps.newMapId();
    state.mapId = mapId;
    history.pushState({ mapId }, '', `/${mapId}`);

    await _deps.createYjsDoc(mapId);
    _deps.subscribeToMap(mapId);
    if (joins) await projects.joinNew(project.id, original);
    _deps.saveToStorage();
};

export const initListeners = () => {
    dom.welcomeNewBtn.addEventListener('click', startNewMap);

    const launchTour = async () => {
        closeMainMenu();
        if (state.mapId && hasContent() && !await showConfirm('Load the tour sample?\n\nYou can return to this map using the back button.')) {
            return;
        }
        await startWithSample('tour', { showToast: false });
        // Close legend panel so tour starts clean
        dom.controlsRight?.classList.remove('panel-open');
        dom.panelBody?.querySelectorAll('.panel-section').forEach(s => s.classList.remove('open'));
        document.querySelectorAll('.panel-tab').forEach(t => t.classList.remove('active'));
        tour.startTour();
    };
    dom.welcomeTourBtn.addEventListener('click', launchTour);
    dom.tourMenuBtn.addEventListener('click', launchTour);

    document.querySelector('.welcome-samples-list')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-sample');
        if (btn?.dataset.sample) {
            e.stopPropagation();
            startWithSample(btn.dataset.sample);
        }
    });

    // The sample named in the text below the welcome area
    document.querySelector('.welcome-about-sample')?.addEventListener('click', (e) => {
        startWithSample(e.currentTarget.dataset.sample);
    });

    initCursors();
};

// Simulated collaboration cursors on hero screenshot
function initCursors() {
    const container = document.querySelector('.welcome-visual');
    if (!container) return;

    function mulberry32(a) {
        return function() {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            var t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }

    const rngs = [mulberry32(12345), mulberry32(67890), mulberry32(24680), mulberry32(13579), mulberry32(97531), mulberry32(86420)];

    const waypoints = [
        // Jessica - top half, backbone and upper cards
        [
            { x: 12, y: 14, pause: 500 },
            { x: 28, y: 18, pause: 1600 },
            { x: 48, y: 15, pause: 300 },
            { x: 72, y: 18, pause: 1800 },
            { x: 85, y: 22, pause: 400 },
            { x: 78, y: 38, pause: 2200 },
            { x: 55, y: 42, pause: 350 },
            { x: 35, y: 36, pause: 1400 },
            { x: 18, y: 32, pause: 800 },
            { x: 10, y: 20, pause: 600 },
            { x: 42, y: 25, pause: 1900 },
            { x: 65, y: 30, pause: 250 },
        ],
        // Alex - left-to-center, card rows
        [
            { x: 8, y: 45, pause: 1000 },
            { x: 15, y: 55, pause: 2200 },
            { x: 30, y: 50, pause: 400 },
            { x: 48, y: 58, pause: 1600 },
            { x: 62, y: 52, pause: 300 },
            { x: 45, y: 68, pause: 2000 },
            { x: 25, y: 72, pause: 500 },
            { x: 12, y: 65, pause: 1800 },
            { x: 35, y: 60, pause: 150 },
            { x: 55, y: 45, pause: 1200 },
            { x: 40, y: 40, pause: 700 },
            { x: 20, y: 48, pause: 900 },
        ],
        // Moska - right half and bottom
        [
            { x: 88, y: 30, pause: 700 },
            { x: 75, y: 42, pause: 1500 },
            { x: 60, y: 50, pause: 400 },
            { x: 50, y: 65, pause: 2400 },
            { x: 70, y: 72, pause: 300 },
            { x: 85, y: 68, pause: 1800 },
            { x: 90, y: 50, pause: 500 },
            { x: 78, y: 35, pause: 1200 },
            { x: 65, y: 28, pause: 2000 },
            { x: 55, y: 38, pause: 350 },
            { x: 72, y: 55, pause: 1600 },
            { x: 82, y: 45, pause: 250 },
        ],
        // The AI chats take turns, one on screen at a time, and keep to the lower half
        // Claude - across the lower middle
        [
            { x: 40, y: 58, pause: 1500 },
            { x: 54, y: 66, pause: 2200 },
            { x: 46, y: 78, pause: 900 },
            { x: 62, y: 84, pause: 2400 },
            { x: 70, y: 70, pause: 1200 },
            { x: 52, y: 60, pause: 1900 },
        ],
        // ChatGPT - the lower left
        [
            { x: 14, y: 80, pause: 1800 },
            { x: 26, y: 68, pause: 1100 },
            { x: 38, y: 82, pause: 2300 },
            { x: 30, y: 60, pause: 1600 },
            { x: 18, y: 72, pause: 1300 },
            { x: 42, y: 88, pause: 2000 },
        ],
        // Gemini - the lower right
        [
            { x: 88, y: 60, pause: 1400 },
            { x: 76, y: 68, pause: 2200 },
            { x: 86, y: 80, pause: 1000 },
            { x: 66, y: 86, pause: 2100 },
            { x: 78, y: 76, pause: 1700 },
            { x: 70, y: 62, pause: 1200 },
        ]
    ];

    const cursorEls = [
        document.getElementById('cursor-jessica'),
        document.getElementById('cursor-alex'),
        document.getElementById('cursor-priya'),
        document.getElementById('cursor-claude'),
        document.getElementById('cursor-chatgpt'),
        document.getElementById('cursor-gemini')
    ];

    const states = cursorEls.map((el, i) => {
        const wp = waypoints[i];
        const startIdx = Math.floor(rngs[i]() * wp.length);
        return {
            el, waypoints: wp, rng: rngs[i],
            // The chats move a little slower than the people
            slow: el.classList.contains('sim-cursor-ai') ? 1.5 : 1,
            x: wp[startIdx].x, y: wp[startIdx].y,
            targetIdx: startIdx, phase: 'pause', phaseStart: 0,
            phaseDuration: 800 + rngs[i]() * 1200,
            fromX: wp[startIdx].x, fromY: wp[startIdx].y,
            toX: wp[startIdx].x, toY: wp[startIdx].y,
            cpX: 0, cpY: 0, jitterSeed: rngs[i]() * 1000,
        };
    });

    let started = false, globalStart = 0, rafId = 0;
    const aiEls = cursorEls.filter(el => el.classList.contains('sim-cursor-ai'));
    const AI_TURN = 7000, AI_GAP = 900;
    let aiShowing = -1;

    function calcControlPoint(fx, fy, tx, ty, rng) {
        const mx = (fx + tx) / 2, my = (fy + ty) / 2;
        const dx = tx - fx, dy = ty - fy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const offset = (rng() - 0.5) * dist * 0.5;
        const nx = -dy / (dist || 1), ny = dx / (dist || 1);
        return { x: mx + nx * offset, y: my + ny * offset };
    }

    function bezier(a, cp, b, t) {
        const mt = 1 - t;
        return mt * mt * a + 2 * mt * t * cp + t * t * b;
    }

    function humanEase(t) {
        if (t < 0.15) return t * t * 22.22;
        const nt = (t - 0.15) / 0.85;
        return 0.5 + 0.5 * (1 - Math.pow(1 - nt, 3));
    }

    function noise(seed, t, scale) {
        const v = Math.sin(seed + t * 0.7) * 0.5
              + Math.sin(seed * 1.7 + t * 1.3) * 0.3
              + Math.sin(seed * 0.3 + t * 2.1) * 0.2;
        return v * scale;
    }

    function pickNextTarget(s) {
        const total = s.waypoints.length;
        const advance = s.rng() < 0.7 ? 1 : (s.rng() < 0.5 ? 2 : -1);
        return (s.targetIdx + advance + total) % total;
    }

    function moveDuration(fx, fy, tx, ty, rng) {
        const dist = Math.sqrt((tx - fx) * (tx - fx) + (ty - fy) * (ty - fy));
        return (350 + dist * 18) * (0.7 + rng() * 0.6);
    }

    function tick(now) {
        if (!globalStart) globalStart = now;
        const t = now - globalStart;

        states.forEach(s => {
            const elapsed = now - s.phaseStart;
            const progress = Math.max(0, Math.min(elapsed / s.phaseDuration, 1));

            if (s.phase === 'pause') {
                const driftX = noise(s.jitterSeed, t * 0.001, 0.3);
                const driftY = noise(s.jitterSeed + 50, t * 0.001, 0.25);
                s.x = s.fromX + driftX;
                s.y = s.fromY + driftY;

                if (progress >= 1) {
                    const nextIdx = pickNextTarget(s);
                    const wp = s.waypoints[nextIdx];
                    s.targetIdx = nextIdx;
                    s.fromX = s.x; s.fromY = s.y;
                    s.toX = wp.x + (s.rng() - 0.5) * 3;
                    s.toY = wp.y + (s.rng() - 0.5) * 2;
                    const cp = calcControlPoint(s.fromX, s.fromY, s.toX, s.toY, s.rng);
                    s.cpX = cp.x; s.cpY = cp.y;
                    s.phase = 'moving';
                    s.phaseStart = now;
                    s.phaseDuration = moveDuration(s.fromX, s.fromY, s.toX, s.toY, s.rng) * s.slow;
                }
            } else if (s.phase === 'moving') {
                const eased = humanEase(progress);
                s.x = bezier(s.fromX, s.cpX, s.toX, eased);
                s.y = bezier(s.fromY, s.cpY, s.toY, eased);
                const jitterScale = (1 - progress) * 0.4;
                s.x += noise(s.jitterSeed + 100, t * 0.003, jitterScale);
                s.y += noise(s.jitterSeed + 200, t * 0.003, jitterScale);

                if (progress >= 1) {
                    s.fromX = s.toX; s.fromY = s.toY;
                    s.x = s.toX; s.y = s.toY;
                    s.phase = 'pause';
                    s.phaseStart = now;
                    s.phaseDuration = s.waypoints[s.targetIdx].pause * (0.6 + s.rng() * 0.8);
                }
            }

            s.el.style.left = s.x + '%';
            s.el.style.top = s.y + '%';
        });

        // One chat shows at a time: each has a turn, with a short gap before the next
        const turn = Math.floor(t / AI_TURN) % aiEls.length;
        const showing = t % AI_TURN < AI_TURN - AI_GAP ? turn : -1;
        if (showing !== aiShowing) {
            aiShowing = showing;
            aiEls.forEach((el, i) => el.classList.toggle('sim-cursor-on', i === showing));
        }

        rafId = requestAnimationFrame(tick);
    }

    const obs = new IntersectionObserver(entries => {
        if (entries[0].isIntersecting && !started) {
            started = true;
            const now = performance.now();
            states.forEach((s, i) => { s.phaseStart = now + i * 600; });
            setTimeout(() => container.classList.add('cursors-visible'), 300);
            rafId = requestAnimationFrame(tick);
        } else if (!entries[0].isIntersecting && started) {
            cancelAnimationFrame(rafId);
            started = false;
            globalStart = 0;
            aiShowing = -1;
            aiEls.forEach(el => el.classList.remove('sim-cursor-on'));
            container.classList.remove('cursors-visible');
        }
    }, { threshold: 0.3 });
    obs.observe(container);
}
