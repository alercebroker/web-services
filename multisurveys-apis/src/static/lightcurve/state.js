// The state of the object the widget shows, and what is derived from it. No DOM.
//
// One fresh object per viewed object: resetState() replaces it on the first load and on every HTMX swap, so nothing
// of the previous object can leak into the next. Importers read it through the live binding `state`.
//
// Rule for code that waits (fetches): take `const s = state` before the first `await`; after it, write only through
// `s`, and redraw or touch the DOM only if `s === state` (the user may have moved on to another object). Event
// handlers and timers that can outlive a swap read `state` when they run, never a copy taken when they were bound.

export let state = null;

export function resetState(data) {
    const config = JSON.parse(JSON.stringify(data.config));
    // Nothing of the group is drawn until the user turns on "Show on the light curve".
    config.group_selected = [];
    state = {
        // From the server, as the layout template embedded it (window.__LC_DATA__)
        data: {
            detections:       data.detections,
            nonDetections:    data.nonDetections,
            forcedPhotometry: data.forcedPhotometry,
            objectName:       data.objectName,
            notCorrected:     data.notCorrected,
            apiUrl:           data.apiUrl,
            // Object group (association): the members and nearby objects listed in the side panel, or null.
            group:            data.group ?? null,
        },
        // Mutable config driven by the config panel controls.
        config,
        periodogram: {
            // Periodogram data – populated lazily the first time the user enables fold mode.
            data:         data.periodogram,
            loading:      false,
            // Outcome of the last fetch that brought no periods: 'empty' or 'failed'.
            status:       null,
            // True once the user has changed the period (input, step buttons, ×2 / /2, periodogram click). Once set,
            // the period is no longer replaced by the periodogram's best candidate.
            userModified: false,
            // Other objects the current periodogram was searched on, besides the viewed one: their sorted keys.
            // Compared with the objects drawn now to offer "Recompute" (panel.js, updatePeriodSource).
            objects:      [],
        },
        // Photometry of other objects of the group, fetched on demand.
        members: {
            phot:    new Map(),   // key "survey:oid" → { detections, forcedPhotometry }
            loading: new Set(),   // keys being fetched right now, so a second change doesn't fetch them twice
        },
        // ZTF Data Release, within 1.5″ of this object: its detections and the panel's rows are fetched once and kept,
        // so turning the switch off and on is instant.
        dr: {
            points:   null,       // detections, once fetched
            load:     null,       // promise of the detections' fetch
            list:     null,       // promise of the panel's DR rows, HTML (null if it failed)
            // The DR objects ticked in the panel, as strings. They start unticked: DR magnitudes are totals, so
            // drawing them switches the view to Total, which nobody should get just by showing the associated objects.
            selected: new Set(),
        },
        // The panel "Other light curves" and its sky plot.
        sky: {
            opened:       false,  // the panel starts folded; its DR rows are fetched the first time it's opened
            data:         null,   // the DR search's cones and objects and the Gaia motion (from the DR rows)
            hoverKey:     null,   // the row under the pointer
            // "Each detection": where every detection of the objects listed was seen, fetched the first time it's
            // turned on: key "survey:oid" → [[mjd, ra, dec, band], ...], oldest first.
            each:         false,
            positions:    null,
            load:         null,
            error:        null,
        },
    };
}

// ─── Selectors ────────────────────────────────────────────────────────────────
// Points of the other objects of the group that are switched on and already fetched.
export function groupPoints(kind) {
    const out = [];
    for (const key of state.config.group_selected ?? []) {
        const phot = state.members.phot.get(key);
        if (phot) out.push(...phot[kind]);
    }
    return out;
}

export function drawnDr() {
    return (state.dr.points ?? []).filter(d => state.dr.selected.has(String(d.objectid)));
}

// Everything drawn of each type: the object's own points, the group's and the ZTF data release's.
export function drawnDetections() {
    return [
        ...state.data.detections,
        ...groupPoints('detections'),
        ...(state.config.external_sources?.enabled ? drawnDr() : []),
    ];
}

export function drawnForcedPhotometry() {
    return [...state.data.forcedPhotometry, ...groupPoints('forcedPhotometry')];
}

// The associated objects drawn now, sorted, as the periodogram request names them.
export function drawnObjects() {
    return [...(state.config.group_selected ?? [])].sort();
}

export function hasPeriods() {
    return (state.periodogram.data?.periods?.length ?? 0) > 0;
}

export function drLoadingNow() {
    return state.dr.load != null && state.dr.points == null;
}

// The chart's title and the hover box's object: the ZTF name, also when the URL has the numeric id.
export function title() {
    return state.data.objectName ?? state.config.oid;
}

// Computed server-side (see the /lightcurve route) using the same model conversion
// the plot relies on, so the browser doesn't reimplement the "is it corrected" rule.
export function isNotCorrected() {
    return state.data.notCorrected ?? false;
}

// The viewed object's position, so every point's BJD_TDB, its own and the group's, uses the same one.
export function viewedPosition() {
    return state.config.meanra != null ? { ra: state.config.meanra, dec: state.config.meandec } : {};
}

// This object and the other objects listed in the panel, with their mean positions, for the sky plot.
export function skyObjects() {
    const name = title();
    const survey = state.config.survey_id.toLowerCase();
    const group = state.data.group;
    const self = {
        key: 'self', pos: group?.members[0]?.key ?? `${survey}:${name}`, label: name,
        survey, ra: state.config.meanra, dec: state.config.meandec,
    };
    const others = group ? [...group.members.slice(1), ...group.nearby] : [];
    return [self, ...others
        .filter(o => o.ra != null && o.dec != null)
        .map(o => ({
            key: o.key, pos: o.key, label: `${o.survey_id.toUpperCase()} ${o.oid}`, survey: o.survey_id, ra: o.ra, dec: o.dec,
        }))];
}
