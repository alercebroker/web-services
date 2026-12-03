// The side panel's controls: reading the config form into the state, keeping its switches consistent (locks, the
// ZTF DR checkboxes), and what each control does when used. bindForm() and bindSourcesPanel() run on every boot,
// since an HTMX swap brings new elements.
import { state, groupPoints } from './state.js';
import { updateChart } from './charts.js';
import { drawSourcesSky, resizeSky } from './sky.js';
import {
    updateVisibility, updateFoldNoPeriod, updateChartStatus, setToggleLocked, groupEnabled, syncDrAll,
} from './panel.js';
import {
    loadGroupPhotometry, loadDrDetections, showDrList, loadSkyPositions, loadPeriodogram, applyBestCandidatePeriod,
} from './loaders.js';
import { bandColor, hexToRgb } from './style.js';

// ─── "Show on the light curve" ────────────────────────────────────────────────
// ZTF DR points are drawn: the switch is on and some DR object is ticked.
function drDrawn(form) {
    return groupEnabled(form) && state.dr.selected.size > 0;
}

function syncGroupPanel(form) {
    const on = groupEnabled(form);
    for (const el of form.querySelectorAll('[name="group.objects[]"], [name="dr.objects[]"]')) el.disabled = !on;
    syncDrAll();
    document.getElementById('sources-panel')?.classList.toggle('lc-group-off', !on);
}

// A DR row or the heading's checkbox changed: what is ticked is kept by id, across searches.
function onDrTick(target) {
    const selected = state.dr.selected;
    if (target.id === 'dr-all') {
        for (const el of document.querySelectorAll('[name="dr.objects[]"]')) {
            el.checked = target.checked;
            if (target.checked) selected.add(el.value);
            else selected.delete(el.value);
        }
    } else if (target.checked) {
        selected.add(target.value);
    } else {
        selected.delete(target.value);
    }
    syncDrAll();
}

// ─── Diff/Total toggle ────────────────────────────────────────────────────────
// Fold and the ZTF DR only work with total magnitude, so while either is on the
// switch is forced to Total and locked. Turning both off restores the user's choice.
// The other objects of the group don't lock it: they are drawn in whatever the user chose,
// with a warning of what each choice means across surveys (panel.js, updateGroupModeNote).
export function syncTotalToggle(form) {
    const el = form.querySelector('[name="total"]');
    if (!el) return;
    const needsTotal = (form.querySelector('[name="fold"]')?.checked ?? false) || drDrawn(form);

    if (needsTotal && !el.disabled) {
        el.dataset.checkedBeforeLock = String(el.checked);
        el.checked = true;
    } else if (!needsTotal && el.disabled) {
        el.checked = el.dataset.checkedBeforeLock !== 'false';
    }
    setToggleLocked(el, needsTotal,
        'Fold and ZTF DR use total magnitude. Turn off Fold and untick the ZTF DR objects to switch back to Diff.');
}

// ─── Non-detections toggle ────────────────────────────────────────────────────
// Non-detections are limiting magnitudes, so their checkbox is unavailable in flux view:
// unticked, greyed out and disabled. Going back to magnitude restores its previous state.
export function syncNonDetectionsToggle(form) {
    const el = form.querySelector('[name="data_types[]"][value="non_detections"]');
    if (!el) return;
    const fluxOn = form.querySelector('[name="flux"]')?.checked ?? false;

    if (fluxOn && !el.disabled) {
        el.dataset.checkedBeforeFlux = String(el.checked);
        el.checked  = false;
        el.disabled = true;
    } else if (!fluxOn && el.disabled) {
        el.checked  = el.dataset.checkedBeforeFlux !== 'false';
        el.disabled = false;
    }

    const label = el.closest('label');
    for (const node of [label, el]) {
        node?.classList.toggle('tw-cursor-pointer', !fluxOn);
        node?.classList.toggle('tw-cursor-not-allowed', fluxOn);
    }
    label?.classList.toggle('tw-opacity-50', fluxOn);
    if (label && fluxOn) label.dataset.tipLocked = 'Limiting magnitudes are only shown in magnitude view.';
    else if (label) delete label.dataset.tipLocked;
}

// ─── Read config from form ────────────────────────────────────────────────────
function readConfigFromForm() {
    const form = document.getElementById('config-form');
    if (!form) return;
    const config = state.config;

    const bool = name => form.querySelector(`[name="${name}"]`)?.checked ?? false;

    syncGroupPanel(form);
    syncTotalToggle(form);
    config.flux               = bool('flux');
    config.total              = bool('total');
    config.fold               = bool('fold');
    config.offset_bands       = bool('offset_bands');
    config.periodogram_enabled = bool('periodogram_enabled');
    config.external_sources   ??= {};
    config.external_sources.enabled = drDrawn(form);

    const period = parseFloat(form.querySelector('[name="period"]')?.value);
    if (!isNaN(period)) config.period = period;

    const offsetNum = parseInt(form.querySelector('[name="offset_num"]')?.value);
    if (!isNaN(offsetNum)) config.offset_num = offsetNum;

    const offsetMetric = form.querySelector('[name="offset_metric"]')?.value;
    if (offsetMetric) config.offset_metric = offsetMetric;

    // A survey with nothing to draw has no band row (band_toggles.html.jinja): keep its bands as they were.
    for (const [setting, name] of [['ztf', 'bands.ztf[]'], ['lsst', 'bands.lsst[]'], ['ztf_dr', 'bands.ztf_dr[]']]) {
        if (!form.querySelector(`[name="${name}"]`)) continue;
        config.bands[setting] = [...form.querySelectorAll(`[name="${name}"]:checked`)].map(el => el.value);
    }
    syncNonDetectionsToggle(form);
    config.data_types   = [...form.querySelectorAll('[name="data_types[]"]:checked')]  .map(el => el.value);
    if (state.data.group) {
        config.group_selected = groupEnabled(form)
            ? [...form.querySelectorAll('[name="group.objects[]"]:checked')].map(el => el.value)
            : [];
    }
}

// ─── Side panel legend ────────────────────────────────────────────────────────
// The band chips stand in for the chart legend: each one gets the color of its
// series, from BAND_COLORS, so the colors live in one place. The text on a filled chip
// is dark or white, whichever reads better on that color.
export function paintBandChips() {
    for (const el of document.querySelectorAll('.lc-band[data-band]')) {
        const color = bandColor(el.dataset.band);
        const [r, g, b] = hexToRgb(color);
        el.style.setProperty('--lc-band', color);
        el.style.setProperty('--lc-band-fg', 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1e1e1e' : '#ffffff');
    }
}

// ─── Two-way choices (Mag | Flux, Diff | Total) ───────────────────────────────
// Each button sets its side of the hidden checkbox, then fires the form's usual
// `change`. A locked (disabled) checkbox ignores them.
function onSegmentClick(e) {
    const button = e.target.closest('.lc-seg [data-seg]');
    if (!button) return;
    const input = button.closest('.lc-seg')?.querySelector('input[type="checkbox"]');
    if (!input || input.disabled) return;
    const checked = button.dataset.seg === 'on';
    if (input.checked === checked) return;
    input.checked = checked;
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

// ─── Period steps ─────────────────────────────────────────────────────────────
// Folding is very sensitive to the period: an error dP shifts the phase by about T·dP/P² across a light
// curve that spans T days. So a step is a fraction of a cycle across the light curve, not a fraction of the
// period: dP = cycles·P²/T. ‹ › slide the fold 2% of a cycle, « » a tenth, at any period and time span.
function shownTimeSpan() {
    let min = Infinity, max = -Infinity;
    for (const list of [state.data.detections, state.data.forcedPhotometry,
                        groupPoints('detections'), groupPoints('forcedPhotometry')]) {
        for (const p of list ?? []) {
            if (p.mjd < min) min = p.mjd;
            if (p.mjd > max) max = p.mjd;
        }
    }
    return max > min ? max - min : 0;
}

function setPeriodFromControl(input, period) {
    if (!(period > 0)) return;
    input.value = String(Number(period.toPrecision(8)));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

function nudgePeriod(input, cycles) {
    const period = parseFloat(input.value);
    if (!(period > 0)) return;
    // Below one period of span, a cycle across the light curve is a cycle of the period itself.
    const span = Math.max(shownTimeSpan(), period);
    setPeriodFromControl(input, period + cycles * period * period / span);
}

function onPeriodButtonClick(e) {
    const button = e.target.closest('[data-period-step], [data-period-factor]');
    const input  = e.currentTarget.querySelector('[name="period"]');
    if (!button || !input) return;
    if (button.dataset.periodStep) nudgePeriod(input, parseFloat(button.dataset.periodStep));
    else setPeriodFromControl(input, parseFloat(input.value) * parseFloat(button.dataset.periodFactor));
}

function onPeriodKeydown(e) {
    if (e.target.name !== 'period' || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    nudgePeriod(e.target, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.02));
}

// A click on the periodogram picks its period: it counts as the user's own. Bound once per page on `document`, so it
// reads the state of the object shown when the click happens.
export function onPeriodSelected(e) {
    state.config.period = parseFloat(e.detail.period);
    state.periodogram.userModified = true;
    const periodEl = document.querySelector('[name="period"]');
    if (periodEl) periodEl.value = state.config.period;
    updateFoldNoPeriod();
    updateChart();
}

function onRecomputeClick(e) {
    if (!e.target.closest('#period-recompute')) return;
    loadPeriodogram({ recompute: true });
}

// ─── Group details ────────────────────────────────────────────────────────────
// "Details" shows a second line under each object: the pair's score and distance, and the object's detections.
function onGroupDetailsClick(e) {
    const button = e.target.closest('[data-group-details]');
    if (!button) return;
    const shown = document.getElementById('sources-panel')?.classList.toggle('lc-show-meta') ?? false;
    button.setAttribute('aria-expanded', String(shown));
}

// ─── "Other light curves" ─────────────────────────────────────────────────────
// "Each detection" only changes the sky plot (it isn't part of the light curve's config).
function onSkyEachChange(input) {
    state.sky.each = input.checked;
    state.sky.error = null;
    if (state.sky.each && !state.sky.positions) loadSkyPositions();
    drawSourcesSky();
}

// The row under the pointer rings its dot on the sky plot.
function onSourcesHover(e) {
    const key = e.type === 'mouseleave' ? null : e.target.closest?.('.lc-obj[data-key]')?.dataset.key ?? null;
    if (key === state.sky.hoverKey) return;
    state.sky.hoverKey = key;
    drawSourcesSky();
}

// The panel opened: search the ZTF DR (the first time), and draw the sky plot now that it has a size.
function onSourcesToggle(e) {
    if (!e.target.open) return;
    state.sky.opened = true;
    drawSourcesSky();
    showDrList();
}

// "Other light curves": its DR rows load when it's first opened ('toggle' doesn't bubble: bind on the panel), and the
// row under the pointer rings its dot on the sky plot.
export function bindSourcesPanel() {
    document.getElementById('sources-panel')?.addEventListener('toggle', onSourcesToggle);
    const list = document.getElementById('sources-list');
    list?.addEventListener('mouseover', onSourcesHover);
    list?.addEventListener('mouseleave', onSourcesHover);
    const sky = document.getElementById('sources-sky');
    if (sky) new ResizeObserver(resizeSky).observe(sky);
}

// ─── The form's events ────────────────────────────────────────────────────────
// Bound on every boot: the swap brings a new form, and what the handlers remember (the previous Fold and periodogram
// switches, the debounce timer) belongs to this object.
export function bindForm(form) {
    // Debounce continuous inputs (sliders) slightly to avoid rebuilding on every tick.
    let debounceTimer = null;
    let prevPeriodogramEnabled = state.config.periodogram_enabled;
    let prevFold             = state.config.fold;

    function onFormChange(e) {
        // The sky plot's "Each detection" only changes the sky plot
        if (e?.target?.id === 'sky-each') { onSkyEachChange(e.target); return; }
        // The period input fires a bubbling `change` for direct edits and for the
        // step and X2 / /2 buttons (which dispatch change on the input). Treat those as
        // manual period changes.
        if (e && e.target?.name === 'period') {
            state.periodogram.userModified = true;
        }
        // ZTF DR rows and their heading's checkbox
        if (e?.target?.name === 'dr.objects[]' || e?.target?.id === 'dr-all') onDrTick(e.target);

        readConfigFromForm();
        const config = state.config;

        // Fold path: fetch the periodogram exactly once, only on the OFF→ON
        // transition of the Fold toggle. Toggling fold back off and on won't refetch
        // (loadPeriodogram is one-shot guarded anyway), and other form changes while
        // fold stays on never trigger the endpoint.
        const foldNow = config.fold;
        if (foldNow && !prevFold) {
            if (!(state.periodogram.data?.periods?.length)) {
                // Not ready yet — kick off the (guarded) load. The spinner shows via
                // updateVisibility/updateChart; updateChart re-runs when data arrives.
                loadPeriodogram();
            } else {
                // Already have data — fold immediately at the best candidate.
                applyBestCandidatePeriod();
            }
        }
        prevFold = foldNow;

        updateVisibility();
        updateChart();

        // The periodogram chart still needs data when its toggle turns on. The
        // loadPeriodogram() guard makes this harmless if fold already triggered it.
        const pdNow = config.periodogram_enabled;
        if (pdNow && !prevPeriodogramEnabled) loadPeriodogram();
        prevPeriodogramEnabled = pdNow;

        // The DR points are fetched when the first DR object is drawn
        if (config.external_sources?.enabled) loadDrDetections();
        // The status badge also covers the DR: untick them all and its "Loading" goes, tick one and it comes back.
        updateChartStatus();

        if (e?.target?.name === 'group.objects[]' || e?.target?.name === 'group.enabled') loadGroupPhotometry();
        drawSourcesSky();
    }
    function onFormInput(e) {
        if (e.target.name === 'period' || e.target.name === 'offset_num') {
            // A user-driven period change pins the period — stop auto-adopting the
            // periodogram candidate.
            if (e.target.name === 'period') {
                state.periodogram.userModified = true;
            }
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => { readConfigFromForm(); updateFoldNoPeriod(); updateChart(); }, 80);
        }
    }

    // This form is purely client-side (no action/method). Pressing Enter in a text
    // field (e.g. the period box) would otherwise trigger the browser's implicit
    // submit — a GET navigation to the current URL without oid/survey_id, which 422s
    // and tears down the widget. Block it; the period change already applied via `change`.
    form.addEventListener('submit', e => e.preventDefault());

    form.addEventListener('change', onFormChange);
    form.addEventListener('input',  onFormInput);
    form.addEventListener('click',  onSegmentClick);
    form.addEventListener('click',  onPeriodButtonClick);
    form.addEventListener('click',  onGroupDetailsClick);
    form.addEventListener('click',  onRecomputeClick);
    form.addEventListener('keydown', onPeriodKeydown);
}
