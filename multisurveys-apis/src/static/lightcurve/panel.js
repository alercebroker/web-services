// What the widget shows around the charts, derived from the state: which parts are visible, the status lines and
// badges, locked toggles, and the panel "Other light curves"' checkboxes, count and motion line.
import { state, groupPoints, drawnObjects, hasPeriods, drLoadingNow, isNotCorrected } from './state.js';
import { initPeriodogram } from './charts.js';
import { pointValue } from './chart-options.js';

export function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// "this object and 2 other objects", or `alone` when `objects` is empty.
function objectsText(objects, alone) {
    return objects.length ? `this object and ${plural(objects.length, 'other object')}` : alone;
}

function sameObjects(a, b) {
    return a.length === b.length && a.every((key, i) => key === b[i]);
}

// ─── Visibility management ────────────────────────────────────────────────────
export function updateVisibility() {
    const { config, periodogram } = state;
    const warning        = document.getElementById('not-corrected-warning');
    const plotGrid       = document.getElementById('plot-grid');
    const pdContainer    = document.getElementById('periodogram-container');
    const noperiodMsg    = document.getElementById('no-period-message');
    const loadingMsg     = document.getElementById('periodogram-loading');
    const foldLoading    = document.getElementById('fold-loading');

    const showWarning  = config.total && isNotCorrected();
    warning?.classList.toggle('tw-hidden', !showWarning);
    plotGrid?.classList.toggle('tw-hidden', showWarning);

    const showPd       = config.fold && config.periodogram_enabled;

    // Plot-area spinner while we wait for the period to fold the lightcurve.
    const showFoldSpinner = config.fold && periodogram.loading && !hasPeriods();
    foldLoading?.classList.toggle('tw-hidden', !showFoldSpinner);

    // Enable/disable the periodogram toggle based on fold state.
    setToggleLocked(document.querySelector('[name="periodogram_enabled"]'), !config.fold,
        'Turn on Fold to see the periodogram.');

    refreshStatus();

    if (pdContainer) {
        pdContainer.classList.toggle('tw-hidden', !showPd);
        if (showPd) {
            // The periodogram chart shows whenever there are periods to plot (even for
            // non-periodic objects). The "no data" message only appears once a load has
            // completed and there are genuinely no periods.
            const emptyAfterLoad = !periodogram.loading && !hasPeriods() && periodogram.data?.periods != null;
            // Loading spinner has priority over the chart or the "no data" message.
            loadingMsg?.classList.toggle('tw-hidden', !periodogram.loading);
            document.getElementById('periodogram')?.classList.toggle('tw-hidden', !hasPeriods() || periodogram.loading);
            noperiodMsg?.classList.toggle('tw-hidden', !emptyAfterLoad || periodogram.loading);
            // Always rebuild against the current data whenever the scatter is shown,
            // rather than resizing a possibly-stale instance. initPeriodogram() is a
            // no-op flicker-wise (animation is off) and keeps the plot in sync.
            if (hasPeriods()) initPeriodogram();
        }
    }

    // The ZTF DR band row shows while ZTF DR objects are drawn.
    document.getElementById('ztf-dr-band-row')?.classList.toggle('tw-hidden', !(config.external_sources?.enabled));
    // The period box, its step buttons, the periodogram switch and the period source only matter while folded.
    for (const el of document.querySelectorAll('.lc-fold-detail')) el.classList.toggle('tw-hidden', !config.fold);
}

// ─── Status lines ─────────────────────────────────────────────────────────────
// The messages that depend on what is loaded and drawn: refreshed together whenever either changes.
export function refreshStatus() {
    updateFoldNoPeriod();
    updateTotalHiddenHint();
    updateGroupModeNote();
    updatePeriodSource();
    updateChartStatus();
}

// ─── Fold without a period ────────────────────────────────────────────────────
// When the periodogram finds no period (or fails), the fold has nothing to use. Say so
// over the plot instead of leaving the previous chart on screen, until the user types
// a period of their own.
export function updateFoldNoPeriod() {
    const { config, periodogram } = state;
    const box       = document.getElementById('fold-no-period');
    const text      = document.getElementById('fold-no-period-text');
    const container = document.getElementById('lightcurve-container');
    const show = config.fold && !hasPeriods() && !periodogram.loading && periodogram.status != null && !periodogram.userModified;

    if (show && text) {
        const manual = 'Type a period to fold the light curve manually.';
        if (periodogram.status === 'failed') {
            text.textContent = `The period could not be computed. ${manual}`;
        } else {
            const survey = config.survey_id.toLowerCase();
            const n = state.data.detections.filter(d => d.survey_id.toLowerCase() === survey && d.variants?.mag_total).length
                + periodogram.objects.reduce((sum, k) => sum + (state.members.phot.get(k)?.detections ?? []).filter(d => d.variants?.mag_total).length, 0);
            const which = objectsText(periodogram.objects, 'this object');
            text.textContent = `No period found for ${which} (${plural(n, 'detection')} with total magnitude). ${manual}`;
        }
    }
    box?.classList.toggle('tw-hidden', !show);
    // Hide the previous (unfolded) chart behind the message rather than show it as if folded.
    container?.classList.toggle('tw-invisible', show);
}

// ─── Points without total magnitude ───────────────────────────────────────────
// In Total, points without a total magnitude (uncorrected ZTF) are left out of the chart.
// Say how many in a "?" next to the Diff/Total switch, shown only when some are hidden, so
// they don't silently disappear.
function updateTotalHiddenHint() {
    const { config, data } = state;
    const hint = document.getElementById('total-hidden-hint');
    if (!hint) return;
    const parts = [];
    if (config.total && !isNotCorrected()) {
        for (const [items, type, label] of [
            [[...data.detections, ...groupPoints('detections')],             'detections',        'detections'],
            [[...data.forcedPhotometry, ...groupPoints('forcedPhotometry')], 'forced_photometry', 'forced photometry points'],
        ]) {
            if (!(config.data_types ?? [type]).includes(type)) continue;
            const missing = items.filter(p => !pointValue(p, config)).length;
            if (missing) parts.push(`${missing} of ${items.length} ${label}`);
        }
    }
    hint.dataset.tip = parts.length ? `${parts.join(' and ')} have no total magnitude, so they are not shown.` : '';
    hint.classList.toggle('tw-hidden', !parts.length);
}

// ─── Locked toggles ───────────────────────────────────────────────────────────
// A disabled switch looks the same as an enabled one, so fade it, show a "not allowed"
// cursor and explain why on hover.
export function setToggleLocked(el, locked, reason) {
    if (!el) return;
    el.disabled = locked;
    const label = el.closest('label');
    if (!label) return;
    // Fade everything but the "?" help, so its tooltip stays readable.
    for (const child of label.children) {
        if (!child.classList.contains('tw-group')) child.classList.toggle('tw-opacity-50', locked);
    }
    label.classList.toggle('tw-cursor-pointer', !locked);
    label.classList.toggle('tw-cursor-not-allowed', locked);
    if (locked) label.dataset.tipLocked = reason;
    else delete label.dataset.tipLocked;
}

// ─── Object group: what Diff and Total mean across objects ────────────────────
// Neither view lines up exactly across surveys, so while other objects of the group are drawn, a "?" next to the
// switch says on hover what to expect from the current one.
const GROUP_MODE_NOTES = {
    diff:  'Diff: each survey, and each ZTF field, subtracts its own template, so constant offsets between '
         + 'objects are expected. This is the view for transients.',
    total: 'Total: each survey measures with a different PSF, which takes in a different amount of host-galaxy '
         + 'light, so steps between surveys are expected for AGN and extended sources. For transients, use Diff.',
};

function updateGroupModeNote() {
    const note = document.getElementById('group-mode-note');
    if (!note) return;
    const shown = (state.config.group_selected?.length ?? 0) > 0;
    note.dataset.tip = shown ? GROUP_MODE_NOTES[state.config.total ? 'total' : 'diff'] : '';
    note.classList.toggle('tw-hidden', !shown);
}

// ─── Period source ────────────────────────────────────────────────────────────
// With a group, a line under the periodogram switch says which objects the period was searched on, and offers
// "Recompute" once the objects drawn differ from those.
function updatePeriodSource() {
    const row = document.getElementById('period-source-row');
    if (!row) return;
    const { config, periodogram } = state;
    const group = state.data.group;
    const text   = document.getElementById('period-source');
    const button = document.getElementById('period-recompute');
    const searched   = periodogram.loading || hasPeriods() || periodogram.status != null;
    const hasOthers  = (group?.members?.length ?? 0) > 1 || (group?.nearby?.length ?? 0) > 0;
    const show = Boolean(config.fold && hasOthers && searched);
    row.classList.toggle('tw-hidden', !show);
    if (!show) return;

    const drawn = drawnObjects();
    if (periodogram.loading) {
        text.textContent = `Searching the period on ${objectsText(drawn, 'this object')}…`;
    } else {
        const failed = periodogram.status === 'failed' ? ' (recompute failed)' : '';
        text.textContent = `Period from ${objectsText(periodogram.objects, 'this object only')}${failed}`;
    }
    text.classList.toggle('lc-pulse', periodogram.loading);
    // Offered when the objects drawn changed, or to retry after a failure
    const stale = !sameObjects(drawn, periodogram.objects) || periodogram.status === 'failed';
    button.classList.toggle('tw-hidden', periodogram.loading || !stale);
}

// ─── Chart status ─────────────────────────────────────────────────────────────
// A small badge over the chart while something it will draw is on its way: the photometry of other objects, or a
// recomputed period (a first period has the full "Computing period…" overlay instead).
export function updateChartStatus() {
    const el = document.getElementById('chart-status');
    if (!el) return;
    const { config, periodogram } = state;
    const messages = [];
    if (state.members.loading.size) messages.push(`Loading ${plural(state.members.loading.size, 'other object')}…`);
    if (config.external_sources?.enabled && drLoadingNow()) messages.push('Loading ZTF DR…');
    if (config.fold && periodogram.loading && hasPeriods()) messages.push('Recomputing the period…');
    el.textContent = messages.join(' · ');
    el.classList.toggle('tw-hidden', !messages.length);
}

// ─── "Other light curves": switch, ZTF DR checkboxes, count, motion ──────────
// One switch for every other light curve, the group's and the ZTF DR's: while it's off the checkboxes are disabled
// and faded, keeping what the user ticked for when it's turned back on.
export function groupEnabled(form) {
    return form.querySelector('[name="group.enabled"]')?.checked ?? false;
}

// The ZTF DR heading's checkbox ticks every DR row: checked when all are, a dash when only some are.
export function syncDrAll() {
    const all = document.getElementById('dr-all');
    if (!all) return;
    const rows = [...document.querySelectorAll('[name="dr.objects[]"]')];
    const ticked = rows.filter(el => state.dr.selected.has(el.value)).length;
    all.checked = rows.length > 0 && ticked === rows.length;
    all.indeterminate = ticked > 0 && ticked < rows.length;
    all.disabled = !rows.length || !groupEnabled(document);
}

// This object's Gaia DR3 proper motion, under the sky plot, when the ZTF DR rows bring one (only when it moves enough
// to see: services/gaia_motion.py).
export function showMotion() {
    const m = state.sky.data?.motion;
    document.getElementById('sky-motion-key')?.classList.toggle('tw-hidden', !m);
    const el = document.getElementById('sources-motion');
    if (!el) return;
    el.classList.toggle('tw-hidden', !m);
    if (!m) return;
    // Short enough for one line; the Gaia id and the uncertainty are in the arrow's tooltip
    el.textContent = `Moves ${m.pm.toFixed(0)} mas/yr (Gaia DR3): ${m.drift.toFixed(1)}″ since 2016`;
}

// The panel's summary: how many objects of each kind it lists. The DR count comes once its rows are in.
export function updateSourcesCount() {
    const el = document.getElementById('sources-count');
    if (!el) return;
    const parts = el.dataset.group ? [el.dataset.group] : [];
    if (state.sky.data) parts.push(`${state.sky.data.dr.length} ZTF DR`);
    el.textContent = parts.join(' · ');
}
