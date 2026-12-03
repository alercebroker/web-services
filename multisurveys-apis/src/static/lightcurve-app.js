/**
 * lightcurve-app.js
 *
 * Entry point of the light curve widget. The chart is built in the browser: band toggles, magnitude/flux, fold,
 * period and offsets change it without a request to the server. Reads its data from window.__LC_DATA__, embedded by
 * the layout template, and boots again after every HTMX swap (window.__lcBoot).
 *
 * The modules, in lightcurve/ (each imports only from the ones above it):
 *   style.js          colours, markers, fonts
 *   chart-options.js  ECharts options of the light curve and the periodogram (pure)
 *   sky-options.js    ECharts options of the sky plot (pure)
 *   state.js          the state of the object shown, and what is derived from it
 *   charts.js         the light curve and periodogram instances
 *   sky.js            the sky plot instance and its key
 *   panel.js          visibility, status lines and badges, locked toggles
 *   loaders.js        what is fetched on demand: group photometry, ZTF DR, sky positions, periodogram
 *   form.js           the config form: reading it, keeping it consistent, its events
 *
 * Every module is imported here, not only the ones this file calls, so the browser requests them all at once instead
 * of discovering them one import at a time.
 */
import './lightcurve/style.js';
import './lightcurve/chart-options.js';
import './lightcurve/sky-options.js';
import { resetState } from './lightcurve/state.js';
import { initChart, rethemeCharts, disposeCharts } from './lightcurve/charts.js';
import { drawSourcesSky, disposeSky } from './lightcurve/sky.js';
import { updateVisibility } from './lightcurve/panel.js';
import './lightcurve/loaders.js';
import {
    bindForm, bindSourcesPanel, onPeriodSelected, paintBandChips, syncNonDetectionsToggle, syncTotalToggle,
} from './lightcurve/form.js';

// Bound to `document` exactly once per page (see init()); survives re-inits.
let documentListenersBound = false;

// ─── Help tooltips ────────────────────────────────────────────────────────────
// Any [data-tip] in the widget shows its text in one floating box on <body>, so
// the scrolling side panel never clips it. A locked control shows why instead
// (data-tip-locked, see panel.js, setToggleLocked).
function bindTooltips() {
    let box = document.getElementById('lc-tip');
    if (!box) {
        box = document.createElement('div');
        box.id = 'lc-tip';
        box.setAttribute('role', 'tooltip');
        document.body.appendChild(box);
    }
    const show = e => {
        const el = e.target.closest?.('#main-app [data-tip], #main-app [data-tip-locked]');
        const text = el && (el.dataset.tipLocked || el.dataset.tip);
        if (!text) { box.style.display = 'none'; return; }
        box.textContent = text;
        box.style.display = 'block';
        const r = el.getBoundingClientRect();
        const w = box.offsetWidth, h = box.offsetHeight;
        const below = r.bottom + 6 + h <= window.innerHeight;
        box.style.top  = `${below ? r.bottom + 6 : Math.max(4, r.top - 6 - h)}px`;
        box.style.left = `${Math.min(Math.max(4, r.left), window.innerWidth - w - 4)}px`;
    };
    const hide = () => { box.style.display = 'none'; };
    document.addEventListener('mouseover', show);
    document.addEventListener('focusin', show);
    document.addEventListener('mouseout', e => {
        if (!e.relatedTarget || !e.target.closest?.('[data-tip], [data-tip-locked]')?.contains(e.relatedTarget)) hide();
    });
    document.addEventListener('focusout', hide);
    document.addEventListener('scroll', hide, true);
}

// The page's theme changed (the Explorer clicks this hidden button): rebuild the three charts in the new theme.
// Bound on every boot, since the button comes with the swapped widget.
function onThemeToggle() {
    rethemeCharts();
    disposeSky();
    drawSourcesSky();
}

// ─── Init ─────────────────────────────────────────────────────────────────────
function init() {
    paintBandChips();
    initChart();
    if (document.getElementById('chart')) {
        document.getElementById('toggle-theme-lc')?.addEventListener('click', onThemeToggle);
    }
    updateVisibility();

    const form = document.getElementById('config-form');
    if (!form) return;
    syncNonDetectionsToggle(form);
    syncTotalToggle(form);
    bindForm(form);
    bindSourcesPanel();

    // Period selection from periodogram click — counts as a manual change.
    // Bound on `document` once per page: init() runs again on every HTMX swap, but
    // this listener (unlike the form listeners above, whose elements are replaced by
    // the swap) would otherwise stack up an extra copy per object change.
    if (!documentListenersBound) {
        documentListenersBound = true;
        bindTooltips();
        document.addEventListener('periodogram:periodSelected', onPeriodSelected);
    }
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
// (Re)initialise the whole widget from the current window.__LC_DATA__. Exposed
// globally so the layout's inline script can re-run it after an HTMX swap brings in
// a new object — the browser evaluates this ES module only once per page load, so
// without this hook a swapped-in object would never get its chart initialised.
function boot() {
    // An HTMX swap replaces the chart DOM nodes, so any existing ECharts instances are
    // bound to detached nodes. Dispose and clear them so init() and updateVisibility()
    // (for the lazily-built periodogram) rebuild against the fresh DOM.
    disposeCharts();
    disposeSky();
    resetState(window.__LC_DATA__);
    init();
}
window.__lcBoot = boot;
boot();
