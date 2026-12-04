// What the widget fetches after the page loads, each when first needed: the group's photometry, the ZTF DR, the
// sky plot's positions and the periodogram. Each loader stores what it got in the state and redraws what shows it.
// They follow the rule in state.js: what arrives for an object no longer shown is dropped.
import { state, drawnObjects, skyObjects, viewedPosition } from './state.js';
import { updateChart } from './charts.js';
import { drawSourcesSky, updateSkyEachKey } from './sky.js';
import {
    refreshStatus, updateChartStatus, updateVisibility, groupEnabled, syncDrAll, showMotion, updateSourcesCount,
} from './panel.js';
import { bandColor } from './style.js';

function apiUrl(path, params) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
        if (value != null && value !== '') query.set(name, value);
    }
    return `${state.data.apiUrl}${path}?${query}`;
}

// ─── Object group: fetch other objects' photometry on demand ─────────────────
// An object's photometry is fetched the first time it's drawn: when the group switch is turned on (the checked
// members), or when its checkbox is checked afterwards. A failure only leaves that object out of the chart.
export async function loadGroupPhotometry() {
    const s = state;
    const missing = (s.config.group_selected ?? []).filter(k => !s.members.phot.has(k) && !s.members.loading.has(k));
    if (!missing.length) return;
    missing.forEach(k => s.members.loading.add(k));
    updateChartStatus();
    try {
        const resp = await fetch(apiUrl('/htmx/group_photometry', { objects: missing.join(','), ...viewedPosition() }));
        if (!resp.ok) throw new Error(`group photometry: ${resp.status}`);
        const data = await resp.json();
        if (s !== state) return;
        for (const key of missing) s.members.phot.set(key, { detections: [], forcedPhotometry: [] });
        const keyOf = p => `${p.survey_id.toLowerCase()}:${p.oid}`;
        for (const d of data.detections)        s.members.phot.get(keyOf(d))?.detections.push(d);
        for (const f of data.forced_photometry) s.members.phot.get(keyOf(f))?.forcedPhotometry.push(f);
    } catch (e) {
        console.error('Failed to load the photometry of the group:', e);
    } finally {
        if (s === state) {
            missing.forEach(k => s.members.loading.delete(k));
            refreshStatus();
            updateChart();
        }
    }
}

// ─── ZTF DR: one search around this object, objects chosen in the panel ─────
// The release objects within 1.5″ of this object. Their rows are fetched when the panel "Other light curves" is first
// opened, their points when the first one is drawn; each once per object. A failure lets the next try fetch again.
export function loadDrDetections() {
    const s = state;
    if (s.dr.load) return s.dr.load;
    s.dr.load = fetch(apiUrl('/htmx/dr_detections', viewedPosition()))
        .then(resp => { if (!resp.ok) throw new Error(`ZTF DR detections: ${resp.status}`); return resp.json(); })
        .then(data => { if (s === state) s.dr.points = data; })
        .catch(e => {
            console.error('Failed to load ZTF DR detections:', e);
            if (s === state) s.dr.load = null;
        })
        .finally(() => {
            if (s === state) {
                refreshStatus();
                updateChart();
            }
        });
    updateChartStatus();
    return s.dr.load;
}

function loadDrList() {
    const s = state;
    if (!s.dr.list) {
        s.dr.list = fetch(apiUrl('/htmx/external_sources', {
            oid: s.config.oid, survey_id: s.config.survey_id, meanra: s.config.meanra, meandec: s.config.meandec,
        }))
            .then(resp => { if (!resp.ok) throw new Error(`ZTF DR rows: ${resp.status}`); return resp.text(); })
            .catch(e => {
                console.error('Failed to load the ZTF DR rows:', e);
                if (s === state) s.dr.list = null;
                return null;
            });
    }
    return s.dr.list;
}

// Shows the DR rows once the panel has been opened.
export async function showDrList() {
    const box = document.getElementById('dr-rows');
    if (!box || box.dataset.loaded) return;
    const s = state;
    const html = await loadDrList();
    if (s !== state) return;
    if (html == null) {
        box.innerHTML = '<span class="lc-muted">The ZTF Data Release could not be searched. Fold and open this panel to try again.</span>';
        return;
    }
    renderDrList(box, html);
}

// The rows arrive unticked and disabled: tick the ones the user chose, unlock them if the switch is on, colour the
// band letters, and take the search's cones and DR positions for the sky plot.
function renderDrList(box, html) {
    box.innerHTML = html;
    box.dataset.loaded = 'true';
    const on = groupEnabled(document);
    for (const el of box.querySelectorAll('[name="dr.objects[]"]')) {
        el.checked = state.dr.selected.has(el.value);
        el.disabled = !on;
    }
    for (const el of box.querySelectorAll('.lc-dr-band[data-band]')) el.style.color = bandColor(el.dataset.band);
    const raw = box.querySelector('#dr-sky-data')?.textContent;
    state.sky.data = raw ? JSON.parse(raw) : null;
    syncDrAll();
    updateSourcesCount();
    showMotion();
    drawSourcesSky();
}

// ─── Sky plot: each detection ─────────────────────────────────────────────────
export function loadSkyPositions() {
    const s = state;
    if (!s.sky.load) {
        const objects = skyObjects().slice(0, 20).map(o => o.pos);  // the endpoint takes at most 20
        s.sky.load = fetch(apiUrl('/htmx/sky_positions', { objects: objects.join(',') }))
            .then(resp => { if (!resp.ok) throw new Error(`Sky positions: ${resp.status}`); return resp.json(); })
            .then(data => {
                if (s !== state) return;
                s.sky.positions = data;
                drawSourcesSky();
            })
            .catch(e => {
                console.error('Failed to load the detections\' positions:', e);
                if (s !== state) return;
                s.sky.load  = null;  // turning it off and on again retries
                s.sky.error = 'The positions could not be loaded. Turn it off and on to try again.';
                updateSkyEachKey();
            });
    }
    return s.sky.load;
}

// ─── Lazy periodogram loader ──────────────────────────────────────────────────
// The periodogram is searched on the detections of the viewed object and of the other objects drawn at that moment.
// Fetched once, when Fold (or the periodogram) is first turned on; again only when the user asks ("Recompute",
// after changing the objects drawn). A recompute keeps the current periodogram and fold on screen until the new
// one arrives, and then folds at its best period, even over a period the user typed.
export async function loadPeriodogram({ recompute = false } = {}) {
    const s = state;
    const pd = s.periodogram;
    if (pd.loading) return;
    if (!recompute && pd.data?.periods?.length) return;
    if (recompute) pd.userModified = false;
    pd.loading = true;
    const objects = drawnObjects();
    updateVisibility();
    try {
        const r = await fetch(apiUrl('/htmx/periodogram', {
            oid: s.config.oid, survey_id: s.config.survey_id, objects: objects.join(','), ...viewedPosition(),
        }));
        if (!r.ok) throw new Error(r.status);
        const data = await r.json();
        if (s !== state) return;
        pd.data = data;
        pd.objects = objects;
        pd.status = pd.data?.periods?.length ? null : 'empty';
        applyBestCandidatePeriod();
    } catch (e) {
        console.error('Periodogram load failed:', e);
        if (s === state) pd.status = 'failed';
    } finally {
        if (s === state) {
            pd.loading = false;
            updateVisibility();
            updateChart();
        }
    }
}

// ─── Best-candidate period adoption ───────────────────────────────────────────
// When fold is on and the user hasn't manually set a period, adopt the periodogram's
// best candidate (formal best, or top-scoring candidate for non-periodic objects).
// Setting the input's value fires no input or change event, so it doesn't count as the user's own period.
export function applyBestCandidatePeriod() {
    const { config, periodogram } = state;
    if (periodogram.data?.best_candidate_period == null) return;
    if (!config.fold || periodogram.userModified) return;

    config.period = periodogram.data.best_candidate_period;
    const periodEl = document.querySelector('[name="period"]');
    if (periodEl) periodEl.value = config.period;
}
