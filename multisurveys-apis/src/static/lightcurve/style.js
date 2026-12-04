// Colours, markers and fonts of the light curve widget's charts and side panel. No state, no DOM.
import customDark from '../echarts-theme/customDark.js';

const customDarkTheme = customDark();

// ECharts theme of the charts: the dark one when the page is dark (see isDark in charts.js).
export function chartTheme(dark) {
    return dark ? customDarkTheme : 'light';
}

// Color says the band and the marker says the survey (SURVEY_SYMBOLS), as in the experimental explorer: g is
// the same green in ZTF and LSST, so the two surveys of a band read as one curve.
export const BAND_COLORS = { u: '#56B4E9', g: '#009E73', r: '#D55E00', i: '#E69F00', z: '#CC79A7', y: '#0072B2' };

export function bandColor(band) {
    return BAND_COLORS[band] ?? '#888888';
}

// Same font as the Explorer and the side panel (static/lightcurve-panel.css)
export const CHART_FONT = 'Roboto, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';

export const NDL_SYMBOL =
    'path://M0,49.017c0-13.824,11.207-25.03,25.03-25.03h438.017c13.824,0,25.029,' +
    '11.207,25.029,25.03L262.81,455.745c0,0-18.772,18.773-37.545,0C206.494,436.973,0,49.017,0,49.017z';

// The shape is the survey and the fill the data type: detections filled, forced photometry hollow, in the
// survey's shape. Triangles are only for limiting magnitudes, whatever the survey. A new survey gets a shape of
// its own here (the next is 'diamond'), and its marker in the panel's legend (band_toggles.html.jinja).
// ZTF DR points are context, not the object's alerts: small, faint, filled ZTF squares.
export const SURVEY_SYMBOLS = { 'ztf': 'rect', 'lsst': 'circle', 'ztf dr': 'rect' };
export const HOLLOW = new Set(['f. phot']);

// Other objects of the group are drawn darker and translucent, so the object being viewed stands out.
export const MEMBER_DARKEN  = 0.7;
export const MEMBER_OPACITY = 0.5;

export function hexToRgb(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

export function darken(hex, factor) {
    return '#' + hexToRgb(hex).map(v => Math.round(v * factor).toString(16).padStart(2, '0')).join('');
}

// The sky plot's colour for the object being viewed (the Explorer's primary blue).
export const SKY_VIEWED = '#1976d2';

// "Each detection" on the sky plot: dots coloured by date on one blue ramp, older dots nearer the background, the
// newest strongest (light: steps 250 → 700, dark: 600 → 100 of the reference sequential blue).
export const SKY_TIME_RAMP = {
    light: ['#84b9f3', '#338ced', '#1b64be', '#0e3d7e'],
    dark:  ['#1757ac', '#257de0', '#6aabf1', '#cce3fd'],
};

export function rampColor(ramp, t) {
    const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(x));
    const [a, b] = [ramp[i], ramp[i + 1]].map(h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16)));
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * (x - i))).join(',')})`;
}
