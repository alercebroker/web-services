/**
 * lightcurve-app.js
 *
 * Client-side lightcurve chart builder. Replaces the server-side /htmx/config_change
 * round-trip: all chart updates (band toggles, magnitude/flux, fold, period, offsets,
 * etc.) happen entirely in the browser without sending data back to the server.
 *
 * Reads initial data from window.__LC_DATA__ embedded by the layout template.
 */

// Derive static base URL from this module's own URL so no server-injected value needed.
const _BASE = new URL('.', import.meta.url).href;

const { default: customDark } = await import(`${_BASE}echarts-theme/customDark.js`);
const { jdToDate } = await import(`${_BASE}AstroDates.js`);

const customDarkTheme = customDark();

// ─── Data & initial config ────────────────────────────────────────────────────
// All per-object state lives in these module-level bindings. loadState() (re)reads
// them from window.__LC_DATA__ so the widget can be re-initialised in place when the
// parent app swaps in a new object via HTMX — see boot() at the bottom of this file.
let rawDetections, rawNonDetections, rawForcedPhotometry;
// Periodogram data – populated lazily the first time the user enables fold mode.
let rawPeriodogram;
// Mutable config driven by the config panel controls.
let config;
// True while the /htmx/periodogram fetch is in-flight.
let periodogramLoading = false;
// Outcome of the last periodogram fetch that brought no periods: 'empty' or 'failed'.
let periodogramStatus = null;
// True once the user has manually changed the period (input / step buttons / X2 / /2 /
// periodogram click). Once set, we stop overriding the period with the periodogram's
// best candidate.
let periodUserModified = false;
// Guard so programmatic period updates (applyBestCandidatePeriod) don't trip the
// user-modified flag via the form's input/change handlers.
let settingPeriodProgrammatically = false;
// ZTF Data Release, within 1.5″ of this object: its detections and the panel's rows are fetched once and kept, so
// turning the switch off and on is instant.
let drPoints = null;   // detections, once fetched
let drLoad   = null;   // promise of the detections' fetch
let drList   = null;   // promise of the panel's DR rows, HTML (null if it failed)
// The DR objects ticked in the panel "Other light curves", as strings. They start unticked: DR magnitudes are totals,
// so drawing them switches the view to Total, which nobody should get just by showing the associated objects.
let drSelected = new Set();
// The panel "Other light curves" starts folded; its DR rows are fetched the first time it's opened.
let sourcesOpened = false;
// Sky plot of the panel: the current DR search's cones and objects (from its rows), and the row under the pointer.
let skyData  = null;
let hoverKey = null;
// "Each detection" on the sky plot: where every detection of the objects listed was seen, instead of their mean
// positions, fetched the first time it's turned on: key "survey:oid" → [[mjd, ra, dec, band], ...], oldest first.
let skyEach          = false;
let skyPositions     = null;
let skyPositionsLoad = null;
let skyPositionsError = null;
// Object group (association): the members and nearby objects listed in the config panel, or null.
let groupInfo = null;
// Photometry of other objects of the group, fetched on demand: key "survey:oid" → { detections, forcedPhotometry }.
let groupPhot = new Map();
// Keys being fetched right now, so a second change doesn't fetch them twice.
let groupLoading = new Set();
// Other objects the current periodogram was searched on, besides the viewed one: their sorted keys. Compared with
// the objects drawn now to offer "Recompute" (updatePeriodSource).
let periodogramObjects = [];
// Incremented by loadState(): a fetch that finds it changed answers for an object that is no longer shown.
let loadGeneration = 0;

// Load (or reload) all per-object state from the data the layout template embedded.
// Called by boot() on first load and again on every HTMX swap of a new object.
function loadState() {
    const data = window.__LC_DATA__;
    rawDetections       = data.detections;
    rawNonDetections    = data.nonDetections;
    rawForcedPhotometry = data.forcedPhotometry;
    rawPeriodogram      = data.periodogram;
    config              = JSON.parse(JSON.stringify(data.config));
    // Reset interaction flags so a freshly-loaded object starts clean.
    periodogramLoading            = false;
    periodogramStatus             = null;
    periodUserModified            = false;
    settingPeriodProgrammatically = false;
    drPoints                      = null;
    drLoad                        = null;
    drList                        = null;
    drSelected                    = new Set();
    sourcesOpened                 = false;
    skyData                       = null;
    hoverKey                      = null;
    skyEach                       = false;
    skyPositions                  = null;
    skyPositionsLoad              = null;
    skyPositionsError             = null;
    groupInfo                     = data.group ?? null;
    groupPhot                     = new Map();
    groupLoading                  = new Set();
    periodogramObjects            = [];
    loadGeneration               += 1;
    // Nothing of the group is drawn until the user turns on "Show on the light curve".
    config.group_selected         = [];
}

// Bound to `document` exactly once per page (see init()); survives re-inits.
let documentListenersBound = false;

// ─── Visual constants ─────────────────────────────────────────────────────────
// Color says the band and the marker says the survey (SURVEY_SYMBOLS), as in the experimental explorer: g is
// the same green in ZTF and LSST, so the two surveys of a band read as one curve.
const BAND_COLORS = { u: '#56B4E9', g: '#009E73', r: '#D55E00', i: '#E69F00', z: '#CC79A7', y: '#0072B2' };

function bandColor(band) {
    return BAND_COLORS[band] ?? '#888888';
}

// Same font as the Explorer and the side panel (static/lightcurve-panel.css)
const CHART_FONT = 'Roboto, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif';

const NDL_SYMBOL =
    'path://M0,49.017c0-13.824,11.207-25.03,25.03-25.03h438.017c13.824,0,25.029,' +
    '11.207,25.029,25.03L262.81,455.745c0,0-18.772,18.773-37.545,0C206.494,436.973,0,49.017,0,49.017z';

// The shape is the survey and the fill the data type: detections filled, forced photometry hollow, in the
// survey's shape. Triangles are only for limiting magnitudes, whatever the survey. A new survey gets a shape of
// its own here (the next is 'diamond'), and its marker in the panel's legend (band_toggles.html.jinja).
// ZTF DR points are context, not the object's alerts: small, faint, filled ZTF squares.
const SURVEY_SYMBOLS = { 'ztf': 'rect', 'lsst': 'circle', 'ztf dr': 'rect' };
const HOLLOW = new Set(['f. phot']);

// Other objects of the group are drawn darker and translucent, so the object being viewed stands out.
const MEMBER_DARKEN  = 0.7;
const MEMBER_OPACITY = 0.5;

function hexToRgb(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function darken(hex, factor) {
    return '#' + hexToRgb(hex).map(v => Math.round(v * factor).toString(16).padStart(2, '0')).join('');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function phase(mjd, period) {
    return (mjd % period) / period;
}

// ─── Fold times ───────────────────────────────────────────────────────────────
// The server sends each point's BJD_TDB (`bjd_tdb`): the time at the Solar System barycentre, on one clock and
// at mid-exposure, whatever the survey (core/periodogram/barycentric.py). Folding on the observed MJD instead
// blurs short periods by up to ±8.3 min over the year (Earth's orbit) and shifts ZTF from LSST by about 52 s;
// ZTF DR points come heliocentric already. The periodogram uses the same times. The fold uses BJD_TDB only when
// every point drawn has it, else the observed MJD for all: never a mix of the two.
function foldsOnBjd(cfg) {
    if (!cfg.fold) return false;
    return [...drawnDetections(cfg), ...drawnForcedPhotometry(cfg)].every(p => Number.isFinite(p.bjd_tdb));
}

function xValue(point, cfg, foldOnBjd) {
    return cfg.fold ? phase(foldOnBjd ? point.bjd_tdb : point.mjd, cfg.period) : point.mjd;
}

function isDark() {
    return document.getElementById('main-app')?.classList.contains('tw-dark') ?? false;
}

function currentTheme() {
    return isDark() ? customDarkTheme : 'light';
}

// ─── Photometry variant lookup ────────────────────────────────────────────────
// The flux<->magnitude conversion lives entirely in the Python models
// (see plot_variants() in models/, surfaced by *_plot_record in service.py). The
// server precomputes all four flux/total combinations per point, so here we only
// *select* the one matching the current toggles — no zero points or error
// propagation are reimplemented in JS, and nothing can drift out of sync.
function variantKey(cfg) {
    return `${cfg.flux ? 'flux' : 'mag'}_${cfg.total ? 'total' : 'diff'}`;
}

/**
 * Returns the precomputed { y, err, sign } for a detection or forced-photometry
 * point under the current config, or null if the point has no variants.
 */
function pointValue(item, cfg) {
    return item.variants?.[variantKey(cfg)] ?? null;
}

// ─── Validity filter ──────────────────────────────────────────────────────────
function validPoint(y, surveyId, cfg) {
    if (cfg.flux) {
        const lim = 99_999_999;
        return y > -lim && y < lim;
    }
    return y > 0 && y < 99;
}

// ─── ECharts series factories ─────────────────────────────────────────────────
// Each point is a data item { value: [x, y], point }, where `point` holds what the tooltip shows: its type
// (`kind`), survey, band and object, error, sign, observed MJD, BJD_TDB (only when the fold uses it),
// measurement id, field, and the band offset applied to y. Points of other objects of the group go in series
// of their own (`member`), drawn darker and translucent, with the same name as the viewed object's series of
// that survey, type and band, so the band offset and the legend treat them as one.
function seriesColor(band, member) {
    const color = bandColor(band);
    return member ? darken(color, MEMBER_DARKEN) : color;
}

function makeSeries(type, survey, band, data, member = false) {
    const sk     = survey.toLowerCase();
    const color  = seriesColor(band, member);
    const dr     = sk === 'ztf dr';
    const hollow = HOLLOW.has(type);
    return {
        name:       `${type} ${survey.toUpperCase()}: ${band}`,
        type:       'scatter',
        data,
        color,
        itemStyle:  {
            color:       hollow ? 'rgba(0,0,0,0)' : color,
            borderColor: color,
            borderWidth: hollow ? 1.5 : 0,
            opacity:     member ? MEMBER_OPACITY : dr ? 0.4 : 1,
        },
        symbol:       type === 'lim. mag' ? NDL_SYMBOL : SURVEY_SYMBOLS[sk] ?? 'circle',
        symbolSize:   dr ? 6 : 8,
        survey:       sk,
        z:            dr ? 2 : member ? 5 : 10,
        band,
        member,
    };
}

function makeErrorBarSeries(type, survey, band, errData, member = false) {
    const sk    = survey.toLowerCase();
    const color = seriesColor(band, member);
    const name  = `${type} ${survey.toUpperCase()}: ${band}`;

    let minPt = null, maxPt = null;
    for (const p of errData) {
        if (!minPt || p[1] < minPt[1]) minPt = [p[0], p[1]];
        if (!maxPt || p[2] > maxPt[1]) maxPt = [p[0], p[2]];
    }

    return {
        name,
        type:       'scatter',
        data:       errData.map(p => [p[0], (p[1] + p[2]) / 2]),
        silent:     true,
        symbolSize: 0,
        color,
        markLine: {
            data: errData.map(p => [
                { coord: [p[0], p[1]], symbol: 'none' },
                { coord: [p[0], p[2]], symbol: 'none' },
            ]),
            lineStyle: { color, type: 'solid', opacity: member ? MEMBER_OPACITY : 1 },
        },
        error_bar:      true,
        min_plot_error: minPt,
        max_plot_error: maxPt,
        survey:         sk,
        band,
        member,
    };
}

// ─── Point grouping ───────────────────────────────────────────────────────────
// One group per survey, band and whether the points are of another member of the group.
function groupByBand(points) {
    const g = {};
    for (const { survey, band, pt, member = false } of points) {
        (g[`${survey}|${band}|${member}`] ??= { survey, band, member, data: [] }).data.push(pt);
    }
    return Object.values(g);
}

function groupedToSeries(type, grouped, grouped_err) {
    return [
        ...grouped.map(g => makeSeries(type, g.survey, g.band, g.data, g.member)),
        ...grouped_err.map(g => makeErrorBarSeries(type, g.survey, g.band, g.data, g.member)),
    ];
}

// ─── Series builders ──────────────────────────────────────────────────────────
// Points of the other objects of the group that are switched on and already fetched.
function groupPoints(kind, cfg) {
    const out = [];
    for (const key of cfg.group_selected ?? []) {
        const phot = groupPhot.get(key);
        if (phot) out.push(...phot[kind]);
    }
    return out;
}

// Everything drawn of each type: the object's own points, the group's and the ZTF data release's.
function drawnDetections(cfg) {
    return [
        ...rawDetections,
        ...groupPoints('detections', cfg),
        ...(cfg.external_sources?.enabled ? drawnDr() : []),
    ];
}

function drawnDr() {
    return (drPoints ?? []).filter(d => drSelected.has(String(d.objectid)));
}

function drawnForcedPhotometry(cfg) {
    return [...rawForcedPhotometry, ...groupPoints('forcedPhotometry', cfg)];
}

const BAND_SETTINGS = { 'ztf': 'ztf', 'lsst': 'lsst', 'ztf dr': 'ztf_dr' };

function bandShown(survey, band, cfg) {
    const shown = cfg.bands[BAND_SETTINGS[survey]];
    return !shown || shown.includes(band);
}

// Detections and forced photometry: a point and an error bar per measurement, twice when folded (at the phase
// and one cycle later).
function buildMeasurementSeries(kind, items, cfg, foldOnBjd) {
    const maxErr = cfg.flux ? 99_999 : 1;
    const pts = [], errPts = [];

    for (const item of items) {
        const survey = item.survey_id.toLowerCase();
        if (!bandShown(survey, item.band, cfg)) continue;

        const v = pointValue(item, cfg);
        if (!v || !validPoint(v.y, survey, cfg)) continue;

        const x      = xValue(item, cfg, foldOnBjd);
        const err    = Math.min(v.err, maxErr);
        const member = item.oid != null;
        const point  = {
            kind, survey, band: item.band,
            object:        item.oid ?? item.objectid ?? null,
            err,
            sign:          v.sign ?? '+',
            mjd:           item.mjd,
            bjd:           foldOnBjd ? item.bjd_tdb : null,
            measurementId: item.measurement_id ?? null,
            field:         item.field ?? null,
        };
        for (const px of cfg.fold ? [x, x + 1] : [x]) {
            pts.push(   { survey: item.survey_id, band: item.band, member, pt: { value: [px, v.y], point } });
            errPts.push({ survey: item.survey_id, band: item.band, member, pt: [px, v.y - err, v.y + err] });
        }
    }

    return groupedToSeries(kind, groupByBand(pts), groupByBand(errPts));
}

function buildDetectionSeries(cfg, foldOnBjd) {
    if (!(cfg.data_types ?? ['detections']).includes('detections')) return [];
    return buildMeasurementSeries('det', drawnDetections(cfg), cfg, foldOnBjd);
}

function buildForcedPhotSeries(cfg, foldOnBjd) {
    if (!(cfg.data_types ?? ['forced_photometry']).includes('forced_photometry')) return [];
    return buildMeasurementSeries('f. phot', drawnForcedPhotometry(cfg), cfg, foldOnBjd);
}

function buildNonDetectionSeries(cfg) {
    if (!(cfg.data_types ?? ['non_detections']).includes('non_detections')) return [];
    // Non-detections are limiting magnitudes, so they are only shown in magnitude view,
    // in difference mode (not total) and not when folded.
    if (cfg.flux || cfg.total || cfg.fold) return [];

    const pts = [];
    for (const nd of rawNonDetections) {
        const survey = nd.survey_id.toLowerCase();
        if (!bandShown(survey, nd.band, cfg)) continue;

        const y = nd.mag;
        if (!validPoint(y, survey, cfg)) continue;

        const point = { kind: 'lim. mag', survey, band: nd.band, object: null, err: 0, sign: '+', mjd: nd.mjd, bjd: null };
        pts.push({ survey: nd.survey_id, band: nd.band, pt: { value: [nd.mjd, y], point } });
    }

    // Fainter than the detections (ECharts' default 0.8), as in alerce.online, which drew
    // them in a 50% transparent band color: 0.5 × 0.8.
    return groupByBand(pts).map(g => {
        const s = makeSeries('lim. mag', g.survey, g.band, g.data);
        return { ...s, itemStyle: { ...s.itemStyle, opacity: 0.4 } };
    });
}

// Invisible series that forces the Y-axis to include error-bar extremes.
function buildLimitSeries(series) {
    const limits = [];
    for (const s of series) {
        if (s.error_bar && s.min_plot_error) limits.push(s.min_plot_error);
        if (s.error_bar && s.max_plot_error) limits.push(s.max_plot_error);
    }
    if (!limits.length) return [];
    return [{
        name: '', type: 'scatter', data: limits,
        color: '#00CBFF', symbol: 'none', symbolSize: 0,
        survey: 'empty', band: 'empty',
    }];
}

// ─── Band offset ──────────────────────────────────────────────────────────────
function computeMetric(name, values) {
    if (!values.length) return 99_999;
    const s = [...values].sort((a, b) => a - b);
    const n = s.length;
    if (name === 'min')    return s[0];
    if (name === 'max')    return s[n - 1];
    if (name === 'avg')    return values.reduce((a, b) => a + b, 0) / n;
    if (name === 'median') return n % 2 ? s[Math.floor(n / 2)] : (s[n / 2 - 1] + s[n / 2]) / 2;
    return 99_999;
}

function applyOffsetBands(series, cfg) {
    if (!cfg.offset_bands) return series;

    const normal   = series.filter(s => !s.error_bar);
    // The viewed object's series and the other members' share a name: tell their error bars apart.
    const errKey   = s => `${s.name}|${!!s.member}`;
    const errBars  = Object.fromEntries(series.filter(s => s.error_bar).map(s => [errKey(s), s]));
    const groups   = {};

    for (const s of normal) {
        const key = `${s.survey}::${s.band}`;
        const g   = (groups[key] ??= { series: [], metric: 0 });
        g.series.push(s);
        g.metric = computeMetric(cfg.offset_metric, g.series.flatMap(x => x.data.map(d => d.value[1])));
    }

    const sorted  = Object.values(groups).sort((a, b) => a.metric - b.metric);
    const out     = [];

    sorted.forEach((group, i) => {
        const offset = i * cfg.offset_num;
        for (const s of group.series) {
            const newName = offset > 0 ? `${s.name} (+${offset})` : s.name;
            out.push({
                ...s, name: newName,
                data: s.data.map(d => ({ value: [d.value[0], d.value[1] + offset], point: { ...d.point, offset } })),
            });

            const eb = errBars[errKey(s)];
            if (eb) {
                out.push({
                    ...eb, name: newName,
                    data: eb.data.map(p => [p[0], p[1] + offset]),
                    markLine: {
                        ...eb.markLine,
                        data: eb.markLine.data.map(pair => [
                            { coord: [pair[0].coord[0], pair[0].coord[1] + offset], symbol: 'none' },
                            { coord: [pair[1].coord[0], pair[1].coord[1] + offset], symbol: 'none' },
                        ]),
                    },
                });
            }
        }
    });

    return out;
}

// ─── Legend ───────────────────────────────────────────────────────────────────
// The band and type toggles of the side panel carry each series' color and marker,
// so the chart has no legend of its own. It comes back with the band offset on,
// to show how much each band was shifted ("det LSST: g (+2)").
function buildLegend(cfg) {
    return {
        show: !!cfg.offset_bands,
        left: 'right', top: 'middle', height: '80%', orient: 'vertical',
        selectedMode: false, itemWidth: 20,
    };
}

// ─── Tooltip ──────────────────────────────────────────────────────────────────
const KIND_NAMES = { 'det': 'Detection', 'f. phot': 'Forced photometry', 'lim. mag': 'Upper limit' };

function buildTooltip(cfg) {
    return {
        trigger: 'item',
        formatter(params) {
            // Only measurement points carry a `point` (see buildMeasurementSeries); error bars and limits don't.
            const p = params.data?.point;
            if (!p) return '';
            const [x, y] = params.data.value;

            const bandLabel = `${p.band}${p.survey === 'ztf dr' ? ' DR' : ''}${p.offset ? ` (+${p.offset})` : ''}`;
            const sign      = p.sign === '-' ? '(-)' : '(+)';
            let dateStr = '';
            try { dateStr = jdToDate(p.mjd).toUTCString().slice(0, -3) + 'UTC'; } catch (_) {}

            // The point's object: another member of the group, a ZTF DR object, or else the object being viewed.
            const object = p.object ?? window.__LC_DATA__.objectName ?? cfg.oid;
            const box = document.createElement('div');
            box.style.cssText = 'font-size:12px;line-height:1.4';
            const head = document.createElement('div');
            head.style.cssText = 'font-weight:600;margin-bottom:3px';
            head.textContent = `${object} (${p.survey.toUpperCase()})`;
            box.appendChild(head);

            const rows = [
                ['Type', KIND_NAMES[p.kind]],
                [bandLabel, `${sign} ${Number(y).toFixed(3)} ± ${Number(p.err).toFixed(3)}`],
                ['MJD',  Number(p.mjd).toFixed(5)],
                ['Date', dateStr],
                cfg.fold ? ['Phase', Number(x % 1).toFixed(4)] : null,
                p.bjd != null ? ['BJD_TDB', Number(p.bjd).toFixed(6)] : null,
                p.measurementId != null ? ['Measurement id', p.measurementId] : null,
                p.field != null ? ['Field', p.field] : null,
            ].filter(Boolean);

            const grid = document.createElement('div');
            grid.style.cssText = 'display:grid;grid-template-columns:auto auto;column-gap:10px';
            for (const [label, val] of rows) {
                const lEl = document.createElement('span');
                lEl.style.opacity = '0.7';
                lEl.textContent = label;
                const vEl = document.createElement('span');
                vEl.style.fontWeight = '600';
                vEl.textContent = String(val);
                grid.append(lEl, vEl);
            }
            box.appendChild(grid);
            return box;
        },
        padding: [6, 10],
    };
}

// ─── Full ECharts options ─────────────────────────────────────────────────────
function buildOptions(cfg) {
    const foldOnBjd = foldsOnBjd(cfg);
    const raw = [
        ...buildDetectionSeries(cfg, foldOnBjd),
        ...buildNonDetectionSeries(cfg),
        ...buildForcedPhotSeries(cfg, foldOnBjd),
    ];
    const offset  = applyOffsetBands(raw, cfg);
    const limits  = buildLimitSeries(offset.length ? offset : raw);
    const series  = [...offset, ...limits];

    return {
        title:  { show: true, text: window.__LC_DATA__.objectName ?? cfg.oid, textStyle: { fontSize: 15, fontWeight: 500 } },
        textStyle: { fontFamily: CHART_FONT },
        tooltip: buildTooltip(cfg),
        grid:   { left: 70, right: cfg.offset_bands ? '25%' : 30, top: 60, bottom: 40 },
        legend: buildLegend(cfg),
        xAxis:  {
            type: 'value', scale: true, splitLine: false,
            name: cfg.fold ? (foldOnBjd ? 'Phase (BJD_TDB)' : 'Phase (MJD)') : 'MJD',
        },
        yAxis:  {
            type: 'value', name: cfg.flux ? 'Flux [nJy]' : 'Magnitude',
            scale: true, inverse: !cfg.flux,
            nameLocation: cfg.flux ? 'end' : 'start',
            splitLine: false,
        },
        series,
        animation: false,
        toolbox: {
            show: true, orient: 'horizontal',
            feature: { dataZoom: { show: true }, dataView: { show: false }, saveAsImage: { show: true } },
        },
    };
}

// ─── Periodogram options ──────────────────────────────────────────────────────
// The periodogram can have ~100k periods, far more than the chart has pixels, and ECharts
// draws a scatter that big a few hundred points per frame (10 s or more). Keep the highest
// score in each of PERIODOGRAM_BINS bins, even in log period like the axis: the peaks, and
// the periods a click on them picks, are unchanged. It stays under ECharts' progressive
// threshold (3000 points), so the scatter is drawn in one frame.
const PERIODOGRAM_BINS = 1500;

function buildPeriodogramOptions() {
    const p           = rawPeriodogram;
    const bestSet     = new Set(p.best_periods_index ?? []);
    const periods     = p.periods ?? [];
    const best        = [];
    const binned      = new Map();
    let lo = Infinity, hi = -Infinity;
    for (const period of periods) { lo = Math.min(lo, period); hi = Math.max(hi, period); }
    const logLo = Math.log(lo), binWidth = (Math.log(hi) - logLo) / PERIODOGRAM_BINS || 1;

    for (let i = 0; i < periods.length; i++) {
        if (bestSet.has(i)) { best.push([periods[i], p.scores[i]]); continue; }
        const bin = Math.floor((Math.log(periods[i]) - logLo) / binWidth);
        if (!(binned.get(bin)?.[1] >= p.scores[i])) binned.set(bin, [periods[i], p.scores[i]]);
    }
    const regular = [...binned.values()];

    const opts = {
        tooltip:  { axisPointer: { type: 'cross' }, formatter: params => `<b>Period:</b> ${params.data[0]} <b>Score:</b> ${params.data[1]}` },
        grid:     { left: 70, right: '25%', top: 60, bottom: 40 },
        legend:   { left: 'right', top: 'middle', height: '80%', orient: 'vertical' },
        textStyle: { fontFamily: CHART_FONT },
        xAxis:    { type: 'log', name: 'Period [days]', scale: true, splitLine: false, min: '0.05', max: '500' },
        yAxis:    { type: 'value', name: 'Score', scale: true, splitLine: false },
        series:   [
            { name: 'periods',      type: 'scatter', data: regular },
            { name: 'best periods', type: 'scatter', data: best, symbol: 'triangle', color: 'red' },
        ],
        animation: false,
    };
    return opts;
}

// ─── Corrected detection check ────────────────────────────────────────────────
// Computed server-side (see the /lightcurve route) using the same model conversion
// the plot relies on, so the browser doesn't reimplement the "is it corrected" rule.
function isNotCorrected() {
    return window.__LC_DATA__.notCorrected ?? false;
}

// ─── Chart instances ──────────────────────────────────────────────────────────
let myChart = null;
let pChart  = null;
// The periodogram's window-resize listener is bound once per page. initPeriodogram()
// can now run many times (every render), so guard it to avoid stacking listeners.
let pdResizeBound = false;

function initChart() {
    const dom = document.getElementById('chart');
    if (!dom) return;
    myChart?.dispose();
    myChart = echarts.init(dom, currentTheme());

    myChart.setOption(buildOptions(config));

    // Watch the chart's own box, not the plot grid: showing the periodogram shrinks the
    // light curve's container without changing the grid, and the canvas must follow it.
    new ResizeObserver(() => myChart?.resize()).observe(dom);

    document.getElementById('toggle-theme-lc')?.addEventListener('click', () => {
        myChart?.dispose();
        myChart = echarts.init(dom, currentTheme());
        myChart.setOption(buildOptions(config));
        // Rebuild the scatter so it picks up the new theme (and re-binds its click
        // handler — the single builder below guarantees the handler survives).
        initPeriodogram();
        skyChart?.dispose(); skyChart = null;
        drawSourcesSky();
    });
}

// Canonical periodogram builder. Safe to call repeatedly: every call disposes any
// existing instance and re-applies the current rawPeriodogram, so the scatter always
// reflects the freshly loaded data (and never keeps stale points or loses its click
// handler). Requires the container to be visible so ECharts can size it.
function initPeriodogram() {
    const dom = document.getElementById('periodogram');
    if (!dom || !(rawPeriodogram?.periods?.length)) return;
    pChart?.dispose();
    pChart = echarts.init(dom, currentTheme());
    pChart.setOption(buildPeriodogramOptions());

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

function updateChart() {
    if (!myChart) return;
    // When fold is requested but the periodogram (and thus the period) isn't ready
    // yet, don't render a fold at a meaningless period — leave the current chart in
    // place and let updateVisibility() show the "Computing period…" spinner. Once the
    // periodogram arrives, loadPeriodogram() calls updateChart() again and we render.
    // A period typed by the user is never meaningless, so it folds right away.
    const foldPending = config.fold && !(rawPeriodogram?.periods?.length) && !periodUserModified;
    if (foldPending) return;

    myChart.setOption(buildOptions(config), true);
}

// ─── Visibility management ────────────────────────────────────────────────────
function updateVisibility() {
    const warning        = document.getElementById('not-corrected-warning');
    const plotGrid       = document.getElementById('plot-grid');
    const pdContainer    = document.getElementById('periodogram-container');
    const noperiodMsg    = document.getElementById('no-period-message');
    const loadingMsg     = document.getElementById('periodogram-loading');
    const foldLoading    = document.getElementById('fold-loading');

    const showWarning  = config.total && isNotCorrected();
    warning?.classList.toggle('tw-hidden', !showWarning);
    plotGrid?.classList.toggle('tw-hidden', showWarning);

    const hasPeriods   = (rawPeriodogram?.periods?.length ?? 0) > 0;
    const showPd       = config.fold && config.periodogram_enabled;

    // Plot-area spinner while we wait for the period to fold the lightcurve.
    const showFoldSpinner = config.fold && periodogramLoading && !hasPeriods;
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
            const emptyAfterLoad = !periodogramLoading && hasPeriods === false && rawPeriodogram?.periods != null;
            // Loading spinner has priority over the chart or the "no data" message.
            loadingMsg?.classList.toggle('tw-hidden', !periodogramLoading);
            document.getElementById('periodogram')?.classList.toggle('tw-hidden', !hasPeriods || periodogramLoading);
            noperiodMsg?.classList.toggle('tw-hidden', !emptyAfterLoad || periodogramLoading);
            // Always rebuild against the current data whenever the scatter is shown,
            // rather than resizing a possibly-stale instance. initPeriodogram() is a
            // no-op flicker-wise (animation is off) and keeps the plot in sync.
            if (hasPeriods) initPeriodogram();
        }
    }

    // The ZTF DR band row shows while ZTF DR objects are drawn.
    document.getElementById('ztf-dr-band-row')?.classList.toggle('tw-hidden', !(config.external_sources?.enabled));
    // The period box, its step buttons, the periodogram switch and the period source only matter while folded.
    for (const el of document.querySelectorAll('.lc-fold-detail')) el.classList.toggle('tw-hidden', !config.fold);
}

// ─── Status lines ─────────────────────────────────────────────────────────────
// The messages that depend on what is loaded and drawn: refreshed together whenever either changes.
function refreshStatus() {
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
function updateFoldNoPeriod() {
    const box       = document.getElementById('fold-no-period');
    const text      = document.getElementById('fold-no-period-text');
    const container = document.getElementById('lightcurve-container');
    const hasPeriods = (rawPeriodogram?.periods?.length ?? 0) > 0;
    const show = config.fold && !hasPeriods && !periodogramLoading && periodogramStatus != null && !periodUserModified;

    if (show && text) {
        const manual = 'Type a period to fold the light curve manually.';
        if (periodogramStatus === 'failed') {
            text.textContent = `The period could not be computed. ${manual}`;
        } else {
            const survey = config.survey_id.toLowerCase();
            const n = rawDetections.filter(d => d.survey_id.toLowerCase() === survey && d.variants?.mag_total).length
                + periodogramObjects.reduce((sum, k) => sum + (groupPhot.get(k)?.detections ?? []).filter(d => d.variants?.mag_total).length, 0);
            const which = objectsText(periodogramObjects, 'this object');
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
    const hint = document.getElementById('total-hidden-hint');
    if (!hint) return;
    const parts = [];
    if (config.total && !isNotCorrected()) {
        for (const [items, type, label] of [
            [[...rawDetections, ...groupPoints('detections', config)],             'detections',        'detections'],
            [[...rawForcedPhotometry, ...groupPoints('forcedPhotometry', config)], 'forced_photometry', 'forced photometry points'],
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
function setToggleLocked(el, locked, reason) {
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

// ─── Diff/Total toggle ────────────────────────────────────────────────────────
// Fold and the ZTF DR only work with total magnitude, so while either is on the
// switch is forced to Total and locked. Turning both off restores the user's choice.
// The other objects of the group don't lock it: they are drawn in whatever the user chose,
// with a warning of what each choice means across surveys (updateGroupModeNote).
function syncTotalToggle(form) {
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
    const shown = (config.group_selected?.length ?? 0) > 0;
    note.dataset.tip = shown ? GROUP_MODE_NOTES[config.total ? 'total' : 'diff'] : '';
    note.classList.toggle('tw-hidden', !shown);
}

// ─── "Show on the light curve" ────────────────────────────────────────────────
// One switch for every other light curve, the group's and the ZTF DR's: while it's off the checkboxes are disabled
// and faded, keeping what the user ticked for when it's turned back on.
function groupEnabled(form) {
    return form.querySelector('[name="group.enabled"]')?.checked ?? false;
}

// ZTF DR points are drawn: the switch is on and some DR object is ticked.
function drDrawn(form) {
    return groupEnabled(form) && drSelected.size > 0;
}

function syncGroupPanel(form) {
    const on = groupEnabled(form);
    for (const el of form.querySelectorAll('[name="group.objects[]"], [name="dr.objects[]"]')) el.disabled = !on;
    syncDrAll();
    document.getElementById('sources-panel')?.classList.toggle('lc-group-off', !on);
}

// The ZTF DR heading's checkbox ticks every DR row: checked when all are, a dash when only some are.
function syncDrAll() {
    const all = document.getElementById('dr-all');
    if (!all) return;
    const rows = [...document.querySelectorAll('[name="dr.objects[]"]')];
    const ticked = rows.filter(el => drSelected.has(el.value)).length;
    all.checked = rows.length > 0 && ticked === rows.length;
    all.indeterminate = ticked > 0 && ticked < rows.length;
    all.disabled = !rows.length || !groupEnabled(document);
}

// A DR row or the heading's checkbox changed: what is ticked is kept by id, across searches.
function onDrTick(target) {
    if (target.id === 'dr-all') {
        for (const el of document.querySelectorAll('[name="dr.objects[]"]')) {
            el.checked = target.checked;
            if (target.checked) drSelected.add(el.value);
            else drSelected.delete(el.value);
        }
    } else if (target.checked) {
        drSelected.add(target.value);
    } else {
        drSelected.delete(target.value);
    }
    syncDrAll();
}

// ─── Non-detections toggle ────────────────────────────────────────────────────
// Non-detections are limiting magnitudes, so their checkbox is unavailable in flux view:
// unticked, greyed out and disabled. Going back to magnitude restores its previous state.
function syncNonDetectionsToggle(form) {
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
    if (groupInfo) {
        config.group_selected = groupEnabled(form)
            ? [...form.querySelectorAll('[name="group.objects[]"]:checked')].map(el => el.value)
            : [];
    }
}

// ─── Requests ─────────────────────────────────────────────────────────────────
function apiUrl(path, params) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
        if (value != null && value !== '') query.set(name, value);
    }
    return `${window.__LC_DATA__.apiUrl}${path}?${query}`;
}

// The viewed object's position, so every point's BJD_TDB, its own and the group's, uses the same one.
function viewedPosition() {
    return config.meanra != null ? { ra: config.meanra, dec: config.meandec } : {};
}

// ─── Object group: fetch other objects' photometry on demand ─────────────────
// An object's photometry is fetched the first time it's drawn: when the group switch is turned on (the checked
// members), or when its checkbox is checked afterwards. A failure only leaves that object out of the chart.
async function loadGroupPhotometry() {
    const missing = (config.group_selected ?? []).filter(k => !groupPhot.has(k) && !groupLoading.has(k));
    if (!missing.length) return;
    missing.forEach(k => groupLoading.add(k));
    updateChartStatus();
    const generation = loadGeneration;
    try {
        const resp = await fetch(apiUrl('/htmx/group_photometry', { objects: missing.join(','), ...viewedPosition() }));
        if (!resp.ok) throw new Error(`group photometry: ${resp.status}`);
        const data = await resp.json();
        if (generation !== loadGeneration) return;
        for (const key of missing) groupPhot.set(key, { detections: [], forcedPhotometry: [] });
        const keyOf = p => `${p.survey_id.toLowerCase()}:${p.oid}`;
        for (const d of data.detections)        groupPhot.get(keyOf(d))?.detections.push(d);
        for (const f of data.forced_photometry) groupPhot.get(keyOf(f))?.forcedPhotometry.push(f);
    } catch (e) {
        console.error('Failed to load the photometry of the group:', e);
    } finally {
        if (generation === loadGeneration) {
            missing.forEach(k => groupLoading.delete(k));
            refreshStatus();
            updateChart();
        }
    }
}

// ─── ZTF DR: one search around this object, objects chosen in the panel ─────
// The release objects within 1.5″ of this object. Their rows are fetched when the panel "Other light curves" is first
// opened, their points when the first one is drawn; each once per object. A failure lets the next try fetch again.
function drLoadingNow() {
    return drLoad != null && drPoints == null;
}

function loadDrDetections() {
    if (drLoad) return drLoad;
    const generation = loadGeneration;
    drLoad = fetch(apiUrl('/htmx/dr_detections', viewedPosition()))
        .then(resp => { if (!resp.ok) throw new Error(`ZTF DR detections: ${resp.status}`); return resp.json(); })
        .then(data => { if (generation === loadGeneration) drPoints = data; })
        .catch(e => {
            console.error('Failed to load ZTF DR detections:', e);
            if (generation === loadGeneration) drLoad = null;
        })
        .finally(() => {
            if (generation === loadGeneration) {
                refreshStatus();
                updateChart();
            }
        });
    updateChartStatus();
    return drLoad;
}

function loadDrList() {
    if (!drList) {
        const generation = loadGeneration;
        drList = fetch(apiUrl('/htmx/external_sources', {
            oid: config.oid, survey_id: config.survey_id, meanra: config.meanra, meandec: config.meandec,
        }))
            .then(resp => { if (!resp.ok) throw new Error(`ZTF DR rows: ${resp.status}`); return resp.text(); })
            .catch(e => {
                console.error('Failed to load the ZTF DR rows:', e);
                if (generation === loadGeneration) drList = null;
                return null;
            });
    }
    return drList;
}

// Shows the DR rows once the panel has been opened.
async function showDrList() {
    const box = document.getElementById('dr-rows');
    if (!box || box.dataset.loaded) return;
    const generation = loadGeneration;
    const html = await loadDrList();
    if (generation !== loadGeneration) return;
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
        el.checked = drSelected.has(el.value);
        el.disabled = !on;
    }
    for (const el of box.querySelectorAll('.lc-dr-band[data-band]')) el.style.color = bandColor(el.dataset.band);
    const raw = box.querySelector('#dr-sky-data')?.textContent;
    skyData = raw ? JSON.parse(raw) : null;
    syncDrAll();
    updateSourcesCount();
    showMotion();
    drawSourcesSky();
}

// This object's Gaia DR3 proper motion, under the sky plot, when the ZTF DR rows bring one (only when it moves enough
// to see: services/gaia_motion.py).
function showMotion() {
    const m = skyData?.motion;
    document.getElementById('sky-motion-key')?.classList.toggle('tw-hidden', !m);
    const el = document.getElementById('sources-motion');
    if (!el) return;
    el.classList.toggle('tw-hidden', !m);
    if (!m) return;
    // Short enough for one line; the Gaia id and the uncertainty are in the arrow's tooltip
    el.textContent = `Moves ${m.pm.toFixed(0)} mas/yr (Gaia DR3): ${m.drift.toFixed(1)}″ since 2016`;
}

// The panel's summary: how many objects of each kind it lists. The DR count comes once its rows are in.
function updateSourcesCount() {
    const el = document.getElementById('sources-count');
    if (!el) return;
    const parts = el.dataset.group ? [el.dataset.group] : [];
    if (skyData) parts.push(`${skyData.dr.length} ZTF DR`);
    el.textContent = parts.join(' · ');
}

// ─── "Other light curves": sky plot ───────────────────────────────────────────
// Offsets in arcseconds from the viewed object, east to the left as on the sky: this object (filled), the other
// objects listed in their survey's shape, the ZTF DR objects as small squares in their band's colour, and the 1.5″
// cones searched, which tell "around each one" from "around their centre" at a glance. What is not drawn on the light
// curve right now is faint. The row under the pointer is ringed. When this object is a star that moves (its Gaia DR3
// proper motion), an arrow draws its path from its Gaia position in 2016 to where it is today: its objects of other
// years lie along it.
let skyChart = null;
const SKY_VIEWED = '#1976d2';

function skyObjects() {
    const name = window.__LC_DATA__.objectName ?? config.oid;
    const survey = config.survey_id.toLowerCase();
    const self = {
        key: 'self', pos: groupInfo?.members[0]?.key ?? `${survey}:${name}`, label: name,
        survey, ra: config.meanra, dec: config.meandec,
    };
    const others = groupInfo ? [...groupInfo.members.slice(1), ...groupInfo.nearby] : [];
    return [self, ...others
        .filter(o => o.ra != null && o.dec != null)
        .map(o => ({
            key: o.key, pos: o.key, label: `${o.survey_id.toUpperCase()} ${o.oid}`, survey: o.survey_id, ra: o.ra, dec: o.dec,
        }))];
}

function drawSourcesSky() {
    const dom = document.getElementById('sources-sky');
    if (!dom || !sourcesOpened || config.meanra == null || !dom.offsetWidth) return;
    skyChart ??= echarts.init(dom, currentTheme());

    const ra0 = config.meanra, dec0 = config.meandec;
    const cosDec = Math.cos(dec0 * Math.PI / 180);
    const offset = p => [((((p.ra - ra0) + 540) % 360) - 180) * cosDec * 3600, (p.dec - dec0) * 3600];
    const drawnGroup = new Set(config.group_selected ?? []);
    const objects = skyObjects().map(o => ({ ...o, xy: offset(o), drawn: o.key === 'self' || drawnGroup.has(o.key) }));
    const dr = (skyData?.dr ?? []).map(d => ({
        ...d, key: `dr:${d.id}`, xy: offset(d), drawn: !!config.external_sources?.enabled && drSelected.has(d.id),
    }));
    const cones  = (skyData?.cones ?? []).map(offset);
    const radius = skyData?.radius ?? 1.5;
    // The star's path: its Gaia position (at the Gaia epoch) moved by its proper motion until today. pmra is already
    // eastward arcseconds on the sky (times cos(dec)), like the x offsets.
    const motion = skyData?.motion;
    const track = motion && (() => {
        const from  = offset(motion);
        const years = motion.until - motion.epoch;
        return [from, [from[0] + motion.pmra * years / 1000, from[1] + motion.pmdec * years / 1000]];
    })();

    // Same scale on both axes, around this object, wide enough for every cone and point; the box is square (CSS).
    const reach = [
        radius,
        ...cones.flatMap(([x, y]) => [Math.abs(x) + radius, Math.abs(y) + radius]),
        ...[...objects, ...dr].flatMap(p => p.xy.map(Math.abs)),
        ...(track ?? []).flatMap(xy => xy.map(Math.abs)),
    ];
    const halfFor = extra => Math.max(2, Math.ceil(2 * 1.1 * Math.max(...reach, ...extra)) / 2);
    let half = halfFor([]);
    // The arrowhead sits past the path's end by a gap that grows with the scale: widen the scale until it fits too,
    // or a long path's head falls off the plot.
    let head = track && arrowHead(track, half);
    for (let k = 0; track && k < 4; k++) {
        const wider = halfFor(head.map(Math.abs));
        if (wider === half) break;
        half = wider;
        head = arrowHead(track, half);
    }
    const circle = ([x, y]) => Array.from({ length: 65 }, (_, k) => {
        const t = 2 * Math.PI * k / 64;
        return [x + radius * Math.cos(t), y + radius * Math.sin(t)];
    });
    const away = p => `${Math.hypot(...p.xy).toFixed(2)}″ from this object`;
    const hovered = [...objects, ...dr].find(p => p.key === hoverKey);
    const each = skyEach && skyPositions ? detectionSeries(objects, offset) : null;

    const ink   = isDark() ? '#e0e0e0' : '#424242';
    const muted = isDark() ? '#9e9e9e' : '#757575';
    const text  = { fontSize: 10, color: muted, fontFamily: CHART_FONT };
    const axis  = (name, inverse, nameGap) => ({
        type: 'value', min: -half, max: half, inverse, name, nameLocation: 'middle', nameGap, nameTextStyle: text,
        splitNumber: 4, splitLine: { show: false }, axisLine: { lineStyle: { color: muted } },
        axisLabel: { ...text, showMinLabel: false, showMaxLabel: false },
    });

    skyChart.setOption({
        backgroundColor: 'transparent',
        animation: false,
        grid: { left: 28, right: 4, top: 4, bottom: 28 },
        xAxis: axis('← E   ΔRA (″)', true, 16),
        yAxis: axis('ΔDec (″)', false, 16),
        tooltip: {
            trigger: 'item', confine: true,
            textStyle: { fontSize: 12, fontFamily: CHART_FONT },
            extraCssText: 'white-space: normal; max-width: 200px; overflow-wrap: anywhere;',
            formatter: p => p.data.tip ? `${p.data.name}<br>${p.data.tip}` : p.data.name,
        },
        series: [
            ...cones.map(c => ({
                type: 'line', data: circle(c), showSymbol: false, silent: true, z: 1,
                lineStyle: { type: 'dashed', width: 1, color: muted },
            })),
            ...(track ? motionSeries(track, head, motion, ink) : []),
            {
                type: 'scatter', z: 2, symbol: 'rect', symbolSize: 6,
                data: dr.map(d => ({
                    value: d.xy, name: `ZTF DR ${d.id}${d.band ? ` (${d.band})` : ''}`, tip: away(d),
                    itemStyle: { color: bandColor(d.band), opacity: d.drawn ? 0.9 : 0.25 },
                })),
            },
            {
                type: 'scatter', z: 3,
                data: objects.map(o => ({
                    value: o.xy, name: o.key === 'self' ? `${o.label}, this object` : o.label,
                    tip: o.key === 'self' ? '' : away(o),
                    symbol: SURVEY_SYMBOLS[o.survey] ?? 'circle',
                    symbolSize: o.key === 'self' ? 11 : 9,
                    // With every detection shown, they carry the colour: this object's mean is an outline too
                    itemStyle: o.key === 'self'
                        ? (each ? { color: 'transparent', borderColor: ink, borderWidth: 2 }
                                : { color: SKY_VIEWED, borderColor: ink, borderWidth: 1 })
                        : { color: 'transparent', borderColor: ink, borderWidth: 1.5, opacity: o.drawn ? 1 : 0.35 },
                })),
            },
            ...(each ?? []),
            {
                type: 'scatter', z: 4, silent: true, symbol: 'circle', symbolSize: 20,
                data: hovered ? [hovered.xy] : [],
                itemStyle: { color: 'transparent', borderColor: SKY_VIEWED, borderWidth: 2 },
            },
        ],
    }, true);
    updateSkyEachKey();
}

// The star's path on the sky plot: a wide translucent band behind every marker, so the objects of other years are
// seen sitting on it, labelled 2016 where it starts, and an arrowhead just past today's end, above everything, that
// doesn't cover this object's marker. In the ink colour, not this object's blue, so it stands apart from its marker.
// Where the arrowhead goes: just past the path's end, by the same few pixels whatever the scale (``half``, arcsec).
function arrowHead([from, to], half) {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const length = Math.hypot(dx, dy);
    const gap = 0.09 * 2 * half;
    return [to[0] + dx / length * gap, to[1] + dy / length * gap];
}

function motionSeries([from, to], head, motion, ink) {
    const err  = motion.pm_error == null ? '' : ` ± ${motion.pm_error < 1 ? motion.pm_error.toFixed(1) : motion.pm_error.toFixed(0)}`;
    const name = `Moves ${motion.pm.toFixed(0)}${err} mas/yr`;
    const tip  = `Its path from ${motion.epoch | 0} to ${Math.floor(motion.until)}<br>Gaia DR3 ${motion.gaia_id}`;
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    // ECharts turns symbols counterclockwise on screen; east is to the left, so the screen direction is (-dx, dy)
    const rotate = Math.atan2(dx, dy) * 180 / Math.PI;
    return [
        {
            type: 'line', z: 1, data: [from, to], showSymbol: false, triggerLineEvent: true,
            lineStyle: { color: ink, width: 12, opacity: 0.4, cap: 'round' },
            tooltip: { formatter: () => `${name}<br>${tip}` },
        },
        {   // a solid core along the band: it still reads where markers cover parts of the band
            type: 'line', z: 1, data: [from, to], showSymbol: false, silent: true,
            lineStyle: { color: ink, width: 2, opacity: 0.9 },
        },
        {
            type: 'scatter', z: 5, data: [{ value: head, name, tip }],
            symbol: 'arrow', symbolSize: 15, symbolRotate: rotate,
            itemStyle: { color: ink },
        },
        {   // where it was in 2016: labelled, and a second place to hover for the tooltip
            type: 'scatter', z: 5, symbolSize: 12, itemStyle: { color: 'transparent' },
            data: [{ value: from, name, tip }],
            label: {
                show: true, formatter: String(motion.epoch | 0), position: 'top', distance: 8,
                fontSize: 12, fontWeight: 'bold', color: ink, fontFamily: CHART_FONT,
            },
        },
    ];
}

// ─── Sky plot: each detection ─────────────────────────────────────────────────
// Every detection where it was seen, in its survey's shape, coloured by date on one blue ramp: older dots nearer the
// background, the newest strongest (light: steps 250 → 700, dark: 600 → 100 of the reference sequential blue). A star
// that moves leaves a trail. Faint for objects not drawn on the light curve; the row under the pointer stands out.
const SKY_TIME_RAMP = {
    light: ['#84b9f3', '#338ced', '#1b64be', '#0e3d7e'],
    dark:  ['#1757ac', '#257de0', '#6aabf1', '#cce3fd'],
};

function rampColor(ramp, t) {
    const x = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(x));
    const [a, b] = [ramp[i], ramp[i + 1]].map(h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16)));
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * (x - i))).join(',')})`;
}

const mjdDate = mjd => new Date((mjd - 40587) * 864e5).toISOString().slice(0, 10);

// The span of dates the dots are coloured over, or null without detections.
function skyPositionsSpan(objects) {
    let lo = Infinity, hi = -Infinity;
    for (const o of objects) for (const [mjd] of skyPositions?.[o.pos] ?? []) { lo = Math.min(lo, mjd); hi = Math.max(hi, mjd); }
    return lo <= hi ? [lo, hi] : null;
}

function detectionSeries(objects, offset) {
    const span = skyPositionsSpan(objects);
    if (!span) return [];
    const ramp = SKY_TIME_RAMP[isDark() ? 'dark' : 'light'];
    const t = mjd => span[1] > span[0] ? (mjd - span[0]) / (span[1] - span[0]) : 1;
    return objects.map(o => ({
        type: 'scatter', z: 2, symbol: SURVEY_SYMBOLS[o.survey] ?? 'circle', symbolSize: 5,
        data: (skyPositions[o.pos] ?? []).map(([mjd, ra, dec, band]) => {
            const xy = offset({ ra, dec });
            return {
                value: xy, name: `${o.label}${band ? `, ${band}` : ''}`,
                tip: `${mjdDate(mjd)}<br>${Math.hypot(...xy).toFixed(2)}″ from this object's mean position`,
                itemStyle: {
                    color: rampColor(ramp, t(mjd)),
                    opacity: hoverKey && hoverKey !== o.key ? 0.15 : (o.drawn ? 0.9 : 0.45),
                },
            };
        }),
    }));
}

function loadSkyPositions() {
    if (!skyPositionsLoad) {
        const generation = loadGeneration;
        const objects = skyObjects().slice(0, 20).map(o => o.pos);  // the endpoint takes at most 20
        skyPositionsLoad = fetch(apiUrl('/htmx/sky_positions', { objects: objects.join(',') }))
            .then(resp => { if (!resp.ok) throw new Error(`Sky positions: ${resp.status}`); return resp.json(); })
            .then(data => {
                if (generation !== loadGeneration) return;
                skyPositions = data;
                drawSourcesSky();
            })
            .catch(e => {
                console.error('Failed to load the detections\' positions:', e);
                if (generation !== loadGeneration) return;
                skyPositionsLoad  = null;  // turning it off and on again retries
                skyPositionsError = 'The positions could not be loaded. Turn it off and on to try again.';
                updateSkyEachKey();
            });
    }
    return skyPositionsLoad;
}

function onSkyEachChange(input) {
    skyEach = input.checked;
    skyPositionsError = null;
    if (skyEach && !skyPositions) loadSkyPositions();
    drawSourcesSky();
}

// The key's line for the dots: the date ramp, from the first detection's year to the last's. Redrawn with the sky plot,
// so it follows the theme.
function updateSkyEachKey() {
    const key = document.getElementById('sky-each-key');
    if (!key) return;
    key.classList.toggle('tw-hidden', !skyEach);
    if (!skyEach) return;
    const span = skyPositions && skyPositionsSpan(skyObjects());
    const ramp = SKY_TIME_RAMP[isDark() ? 'dark' : 'light'];
    const bar = `<i class="lc-sky-ramp" style="background: linear-gradient(90deg, ${ramp.join(', ')})"></i>`;
    key.innerHTML = skyPositionsError ? skyPositionsError
        : !skyPositions ? 'Loading the detections…'
        : !span ? 'No detections to show'
        : `each detection, ${mjdDate(span[0]).slice(0, 4)} ${bar} ${mjdDate(span[1]).slice(0, 4)}`;
}

// The row under the pointer rings its dot on the sky plot.
function onSourcesHover(e) {
    const key = e.type === 'mouseleave' ? null : e.target.closest?.('.lc-obj[data-key]')?.dataset.key ?? null;
    if (key === hoverKey) return;
    hoverKey = key;
    drawSourcesSky();
}

// The panel opened: search the ZTF DR (the first time), and draw the sky plot now that it has a size.
function onSourcesToggle(e) {
    if (!e.target.open) return;
    sourcesOpened = true;
    drawSourcesSky();
    showDrList();
}

// ─── Best-candidate period adoption ───────────────────────────────────────────
// When fold is on and the user hasn't manually set a period, adopt the periodogram's
// best candidate (formal best, or top-scoring candidate for non-periodic objects).
// Updates the form controls programmatically without tripping periodUserModified.
function applyBestCandidatePeriod() {
    if (rawPeriodogram?.best_candidate_period == null) return;
    if (!config.fold || periodUserModified) return;

    config.period = rawPeriodogram.best_candidate_period;
    settingPeriodProgrammatically = true;
    try {
        const periodEl = document.querySelector('[name="period"]');
        if (periodEl) periodEl.value = config.period;
    } finally {
        settingPeriodProgrammatically = false;
    }
}

// ─── Lazy periodogram loader ──────────────────────────────────────────────────
// The associated objects drawn now, sorted, as the periodogram request names them.
function drawnObjects() {
    return [...(config.group_selected ?? [])].sort();
}

function sameObjects(a, b) {
    return a.length === b.length && a.every((key, i) => key === b[i]);
}

// "this object and 2 other objects", or `alone` when `objects` is empty.
function objectsText(objects, alone) {
    return objects.length ? `this object and ${plural(objects.length, 'other object')}` : alone;
}

// The periodogram is searched on the detections of the viewed object and of the other objects drawn at that moment.
// Fetched once, when Fold (or the periodogram) is first turned on; again only when the user asks ("Recompute",
// after changing the objects drawn). A recompute keeps the current periodogram and fold on screen until the new
// one arrives, and then folds at its best period, even over a period the user typed.
async function loadPeriodogram({ recompute = false } = {}) {
    if (periodogramLoading) return;
    if (!recompute && rawPeriodogram?.periods?.length) return;
    if (recompute) periodUserModified = false;
    periodogramLoading = true;
    const objects = drawnObjects();
    const generation = loadGeneration;
    updateVisibility();
    try {
        const r = await fetch(apiUrl('/htmx/periodogram', {
            oid: config.oid, survey_id: config.survey_id, objects: objects.join(','), ...viewedPosition(),
        }));
        if (!r.ok) throw new Error(r.status);
        const data = await r.json();
        if (generation !== loadGeneration) return;
        rawPeriodogram = data;
        periodogramObjects = objects;
        periodogramStatus = rawPeriodogram?.periods?.length ? null : 'empty';
        applyBestCandidatePeriod();
    } catch (e) {
        console.error('Periodogram load failed:', e);
        if (generation === loadGeneration) periodogramStatus = 'failed';
    } finally {
        if (generation === loadGeneration) {
            periodogramLoading = false;
            updateVisibility();
            updateChart();
        }
    }
}

function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// ─── Period source ────────────────────────────────────────────────────────────
// With a group, a line under the periodogram switch says which objects the period was searched on, and offers
// "Recompute" once the objects drawn differ from those.
function updatePeriodSource() {
    const row = document.getElementById('period-source-row');
    if (!row) return;
    const text   = document.getElementById('period-source');
    const button = document.getElementById('period-recompute');
    const hasPeriods = (rawPeriodogram?.periods?.length ?? 0) > 0;
    const searched   = periodogramLoading || hasPeriods || periodogramStatus != null;
    const hasOthers  = (groupInfo?.members?.length ?? 0) > 1 || (groupInfo?.nearby?.length ?? 0) > 0;
    const show = Boolean(config.fold && hasOthers && searched);
    row.classList.toggle('tw-hidden', !show);
    if (!show) return;

    const drawn = drawnObjects();
    if (periodogramLoading) {
        text.textContent = `Searching the period on ${objectsText(drawn, 'this object')}…`;
    } else {
        const failed = periodogramStatus === 'failed' ? ' (recompute failed)' : '';
        text.textContent = `Period from ${objectsText(periodogramObjects, 'this object only')}${failed}`;
    }
    text.classList.toggle('lc-pulse', periodogramLoading);
    // Offered when the objects drawn changed, or to retry after a failure
    const stale = !sameObjects(drawn, periodogramObjects) || periodogramStatus === 'failed';
    button.classList.toggle('tw-hidden', periodogramLoading || !stale);
}

// ─── Chart status ─────────────────────────────────────────────────────────────
// A small badge over the chart while something it will draw is on its way: the photometry of other objects, or a
// recomputed period (a first period has the full "Computing period…" overlay instead).
function updateChartStatus() {
    const el = document.getElementById('chart-status');
    if (!el) return;
    const messages = [];
    if (groupLoading.size) messages.push(`Loading ${plural(groupLoading.size, 'other object')}…`);
    if (config.external_sources?.enabled && drLoadingNow()) messages.push('Loading ZTF DR…');
    if (config.fold && periodogramLoading && rawPeriodogram?.periods?.length) messages.push('Recomputing the period…');
    el.textContent = messages.join(' · ');
    el.classList.toggle('tw-hidden', !messages.length);
}

function onRecomputeClick(e) {
    if (!e.target.closest('#period-recompute')) return;
    loadPeriodogram({ recompute: true });
}

// ─── Side panel legend ────────────────────────────────────────────────────────
// The band chips stand in for the chart legend: each one gets the color of its
// series, from BAND_COLORS, so the colors live in one place. The text on a filled chip
// is dark or white, whichever reads better on that color.
function paintBandChips() {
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
    for (const list of [rawDetections, rawForcedPhotometry,
                        groupPoints('detections', config), groupPoints('forcedPhotometry', config)]) {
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

// ─── Group details ────────────────────────────────────────────────────────────
// "Details" shows a second line under each object: the pair's score and distance, and the object's detections.
function onGroupDetailsClick(e) {
    const button = e.target.closest('[data-group-details]');
    if (!button) return;
    const shown = document.getElementById('sources-panel')?.classList.toggle('lc-show-meta') ?? false;
    button.setAttribute('aria-expanded', String(shown));
}

// ─── Help tooltips ────────────────────────────────────────────────────────────
// Any [data-tip] in the widget shows its text in one floating box on <body>, so
// the scrolling side panel never clips it. A locked control shows why instead
// (data-tip-locked, see setToggleLocked).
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

// ─── Init ─────────────────────────────────────────────────────────────────────
function init() {
    paintBandChips();
    initChart();
    updateVisibility();

    const form = document.getElementById('config-form');
    if (!form) return;
    syncNonDetectionsToggle(form);
    syncTotalToggle(form);

    // Debounce continuous inputs (sliders) slightly to avoid rebuilding on every tick.
    let debounceTimer = null;
    let prevPeriodogramEnabled = config.periodogram_enabled;
    let prevFold             = config.fold;

    function onFormChange(e) {
        // The sky plot's "Each detection" only changes the sky plot
        if (e?.target?.id === 'sky-each') { onSkyEachChange(e.target); return; }
        // The period input fires a bubbling `change` for direct edits and for the
        // step and X2 / /2 buttons (which dispatch change on the input). Treat those as
        // manual period changes — unless we set the value programmatically.
        if (e && e.target?.name === 'period' && !settingPeriodProgrammatically) {
            periodUserModified = true;
        }
        // ZTF DR rows and their heading's checkbox
        if (e?.target?.name === 'dr.objects[]' || e?.target?.id === 'dr-all') onDrTick(e.target);

        readConfigFromForm();

        // Fold path: fetch the periodogram exactly once, only on the OFF→ON
        // transition of the Fold toggle. Toggling fold back off and on won't refetch
        // (loadPeriodogram is one-shot guarded anyway), and other form changes while
        // fold stays on never trigger the endpoint.
        const foldNow = config.fold;
        if (foldNow && !prevFold) {
            if (!(rawPeriodogram?.periods?.length)) {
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
            // periodogram candidate. Programmatic updates set a guard so they don't.
            if (e.target.name === 'period' && !settingPeriodProgrammatically) {
                periodUserModified = true;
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

    // "Other light curves": its DR rows load when it's first opened ('toggle' doesn't bubble: bind on the panel),
    // and the row under the pointer rings its dot on the sky plot.
    document.getElementById('sources-panel')?.addEventListener('toggle', onSourcesToggle);
    const list = document.getElementById('sources-list');
    list?.addEventListener('mouseover', onSourcesHover);
    list?.addEventListener('mouseleave', onSourcesHover);
    const sky = document.getElementById('sources-sky');
    if (sky) new ResizeObserver(() => skyChart?.resize()).observe(sky);

    // Period selection from periodogram click — counts as a manual change.
    // Bound on `document` once per page: init() runs again on every HTMX swap, but
    // this listener (unlike the form listeners above, whose elements are replaced by
    // the swap) would otherwise stack up an extra copy per object change.
    if (!documentListenersBound) {
        documentListenersBound = true;
        bindTooltips();
        document.addEventListener('periodogram:periodSelected', e => {
            config.period = parseFloat(e.detail.period);
            periodUserModified = true;
            settingPeriodProgrammatically = true;
            try {
                const periodEl = document.querySelector('[name="period"]');
                if (periodEl) periodEl.value = config.period;
            } finally {
                settingPeriodProgrammatically = false;
            }
            updateFoldNoPeriod();
            updateChart();
        });
    }
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
// (Re)initialise the whole widget from the current window.__LC_DATA__. Exposed
// globally so the layout's inline script can re-run it after an HTMX swap brings in
// a new object — the browser evaluates this ES module only once per page load, so
// without this hook a swapped-in object would never get its chart initialised.
function boot() {
    // An HTMX swap replaces the chart DOM nodes, so any existing ECharts instances are
    // bound to detached nodes. Dispose and clear them both so init() (for the main
    // chart) and updateVisibility() (for the lazily-built periodogram) rebuild against
    // the fresh DOM. Without this the periodogram's `!pChart` guard would keep resizing
    // the stale instance and never render on the new node.
    myChart?.dispose(); myChart = null;
    pChart?.dispose();  pChart  = null;
    skyChart?.dispose(); skyChart = null;
    loadState();
    init();
}
window.__lcBoot = boot;
boot();
