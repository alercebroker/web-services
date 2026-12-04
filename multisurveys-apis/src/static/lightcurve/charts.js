// The light curve and the periodogram: their ECharts instances, built from the state (options in chart-options.js).
// `echarts` is the global the layout template loads.
import { state, drawnDetections, drawnForcedPhotometry, hasPeriods, title } from './state.js';
import { buildOptions, buildPeriodogramOptions } from './chart-options.js';
import { chartTheme } from './style.js';

let myChart = null;
let pChart  = null;
// The periodogram's window-resize listener is bound once per page. initPeriodogram()
// can run many times (every render), so guard it to avoid stacking listeners.
let pdResizeBound = false;

export function isDark() {
    return document.getElementById('main-app')?.classList.contains('tw-dark') ?? false;
}

export function currentTheme() {
    return chartTheme(isDark());
}

function lightcurveOptions() {
    const points = {
        detections:       drawnDetections(),
        forcedPhotometry: drawnForcedPhotometry(),
        nonDetections:    state.data.nonDetections,
    };
    return buildOptions(state.config, points, title());
}

export function initChart() {
    const dom = document.getElementById('chart');
    if (!dom) return;
    myChart?.dispose();
    myChart = echarts.init(dom, currentTheme());

    myChart.setOption(lightcurveOptions());

    // Watch the chart's own box, not the plot grid: showing the periodogram shrinks the
    // light curve's container without changing the grid, and the canvas must follow it.
    new ResizeObserver(() => myChart?.resize()).observe(dom);
}

// The page's theme changed: rebuild the light curve and the periodogram in the new theme. The periodogram's
// single builder below keeps its click handler.
export function rethemeCharts() {
    const dom = document.getElementById('chart');
    myChart?.dispose();
    myChart = echarts.init(dom, currentTheme());
    myChart.setOption(lightcurveOptions());
    initPeriodogram();
}

// Canonical periodogram builder. Safe to call repeatedly: every call disposes any
// existing instance and re-applies the current periodogram, so the scatter always
// reflects the freshly loaded data (and never keeps stale points or loses its click
// handler). Requires the container to be visible so ECharts can size it.
export function initPeriodogram() {
    const dom = document.getElementById('periodogram');
    if (!dom || !hasPeriods()) return;
    pChart?.dispose();
    pChart = echarts.init(dom, currentTheme());
    pChart.setOption(buildPeriodogramOptions(state.periodogram.data));

    pChart.on('click', params => {
        dom.dispatchEvent(new CustomEvent('periodogram:periodSelected', {
            detail: { period: params.data[0].toFixed(7) },
            bubbles: true,
        }));
    });
    if (!pdResizeBound) {
        pdResizeBound = true;
        window.addEventListener('resize', () => pChart?.resize());
    }
}

export function updateChart() {
    if (!myChart) return;
    // When fold is requested but the periodogram (and thus the period) isn't ready
    // yet, don't render a fold at a meaningless period — leave the current chart in
    // place and let updateVisibility() show the "Computing period…" spinner. Once the
    // periodogram arrives, loadPeriodogram() calls updateChart() again and we render.
    // A period typed by the user is never meaningless, so it folds right away.
    const foldPending = state.config.fold && !hasPeriods() && !state.periodogram.userModified;
    if (foldPending) return;

    myChart.setOption(lightcurveOptions(), true);
}

// An HTMX swap replaces the chart DOM nodes, so any existing instances are bound to detached nodes: dispose and
// clear them so the next init builds against the fresh DOM.
export function disposeCharts() {
    myChart?.dispose(); myChart = null;
    pChart?.dispose();  pChart  = null;
}
