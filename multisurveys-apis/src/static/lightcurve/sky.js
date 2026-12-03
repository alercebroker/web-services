// The sky plot of the panel "Other light curves" and its key (options in sky-options.js).
import { state, skyObjects } from './state.js';
import { buildSkyOptions, skyPositionsSpan, mjdDate } from './sky-options.js';
import { SKY_TIME_RAMP } from './style.js';
import { isDark, currentTheme } from './charts.js';

let skyChart = null;

export function drawSourcesSky() {
    const dom = document.getElementById('sources-sky');
    const { config, sky, dr } = state;
    if (!dom || !sky.opened || config.meanra == null || !dom.offsetWidth) return;
    skyChart ??= echarts.init(dom, currentTheme());

    const drawnGroup = new Set(config.group_selected ?? []);
    skyChart.setOption(buildSkyOptions({
        center:    { ra: config.meanra, dec: config.meandec },
        objects:   skyObjects().map(o => ({ ...o, drawn: o.key === 'self' || drawnGroup.has(o.key) })),
        dr:        (sky.data?.dr ?? []).map(d => ({
            ...d, key: `dr:${d.id}`, drawn: !!config.external_sources?.enabled && dr.selected.has(d.id),
        })),
        sky:       sky.data,
        positions: sky.each && sky.positions ? sky.positions : null,
        hoverKey:  sky.hoverKey,
        dark:      isDark(),
    }), true);
    updateSkyEachKey();
}

// The key's line for the dots: the date ramp, from the first detection's year to the last's. Redrawn with the sky plot,
// so it follows the theme.
export function updateSkyEachKey() {
    const key = document.getElementById('sky-each-key');
    if (!key) return;
    const { each, positions, error } = state.sky;
    key.classList.toggle('tw-hidden', !each);
    if (!each) return;
    const span = positions && skyPositionsSpan(skyObjects(), positions);
    const ramp = SKY_TIME_RAMP[isDark() ? 'dark' : 'light'];
    const bar = `<i class="lc-sky-ramp" style="background: linear-gradient(90deg, ${ramp.join(', ')})"></i>`;
    key.innerHTML = error ? error
        : !positions ? 'Loading the detections…'
        : !span ? 'No detections to show'
        : `each detection, ${mjdDate(span[0]).slice(0, 4)} ${bar} ${mjdDate(span[1]).slice(0, 4)}`;
}

export function resizeSky() {
    skyChart?.resize();
}

// Dropped on a theme change (rebuilt in the new theme by the next draw) and on an HTMX swap.
export function disposeSky() {
    skyChart?.dispose(); skyChart = null;
}
