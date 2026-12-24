// Falling snow for the home page at Christmas. A script in the page head sets html.christmas
// by the date; the styles do the rest, and show the snow on the home page only.

const flakes = (count, smallest, largest, opacity) => {
    let html = '';
    for (let i = 0; i < count; i++) {
        const size = smallest + Math.round(Math.random() * (largest - smallest));
        html += `<i style="left:${(Math.random() * 100).toFixed(1)}%;top:${(Math.random() * 100).toFixed(1)}%;width:${size}px;height:${size}px;opacity:${opacity}"></i>`;
    }
    // The same sheet twice, one screen apart: as one leaves the bottom the other takes its place
    return `<div class="snowfall-layer"><div class="snowfall-sheet">${html}</div><div class="snowfall-sheet">${html}</div></div>`;
};

export const init = () => {
    if (!document.documentElement.classList.contains('christmas')) return;
    // Fewer flakes on a narrow screen, so a phone is not crowded
    const share = Math.min(1, Math.max(0.4, window.innerWidth / 1440));
    const snow = document.createElement('div');
    snow.className = 'snowfall';
    snow.setAttribute('aria-hidden', 'true');
    snow.innerHTML = flakes(Math.round(36 * share), 3, 4, 0.75) + flakes(Math.round(18 * share), 5, 8, 0.85);
    document.body.appendChild(snow);
};
