// ECharts options of the light curve and the periodogram, built from the points to draw and the config. Pure: no
// state, no DOM; the caller (charts.js) passes everything in.
import { jdToDate } from '../AstroDates.js';
import {
    bandColor, darken, CHART_FONT, NDL_SYMBOL, SURVEY_SYMBOLS, HOLLOW, MEMBER_DARKEN, MEMBER_OPACITY,
} from './style.js';

function phase(mjd, period) {
    return (mjd % period) / period;
}

// ─── Fold times ───────────────────────────────────────────────────────────────
// The server sends each point's BJD_TDB (`bjd_tdb`): the time at the Solar System barycentre, on one clock and
// at mid-exposure, whatever the survey (core/periodogram/barycentric.py). Folding on the observed MJD instead
// blurs short periods by up to ±8.3 min over the year (Earth's orbit) and shifts ZTF from LSST by about 52 s;
// ZTF DR points come heliocentric already. The periodogram uses the same times. The fold uses BJD_TDB only when
// every point drawn has it, else the observed MJD for all: never a mix of the two.
function foldsOnBjd(cfg, points) {
    if (!cfg.fold) return false;
    return [...points.detections, ...points.forcedPhotometry].every(p => Number.isFinite(p.bjd_tdb));
}

function xValue(point, cfg, foldOnBjd) {
    return cfg.fold ? phase(foldOnBjd ? point.bjd_tdb : point.mjd, cfg.period) : point.mjd;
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
export function pointValue(item, cfg) {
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
// cfg.bands is keyed like the survey, with "_" for spaces: 'ztf dr' → ztf_dr (BandConfig in routes/htmx/parsers.py)
function bandShown(survey, band, cfg) {
    const shown = cfg.bands[survey.replace(' ', '_')];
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

function buildDetectionSeries(cfg, points, foldOnBjd) {
    if (!(cfg.data_types ?? ['detections']).includes('detections')) return [];
    return buildMeasurementSeries('det', points.detections, cfg, foldOnBjd);
}

function buildForcedPhotSeries(cfg, points, foldOnBjd) {
    if (!(cfg.data_types ?? ['forced_photometry']).includes('forced_photometry')) return [];
    return buildMeasurementSeries('f. phot', points.forcedPhotometry, cfg, foldOnBjd);
}

function buildNonDetectionSeries(cfg, points) {
    if (!(cfg.data_types ?? ['non_detections']).includes('non_detections')) return [];
    // Non-detections are limiting magnitudes, so they are only shown in magnitude view,
    // in difference mode (not total) and not when folded.
    if (cfg.flux || cfg.total || cfg.fold) return [];

    const pts = [];
    for (const nd of points.nonDetections) {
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

// `cfg` is read when the box is shown, not when the chart is built: pass the live config.
function buildTooltip(cfg, title) {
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
            const object = p.object ?? title;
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
/**
 * The light curve's options.
 * @param cfg    the widget's live config (the tooltip reads it when shown)
 * @param points { detections, forcedPhotometry, nonDetections }: everything drawn, of this object and of the others
 * @param title  the object's name (the ZTF name, or the oid)
 */
export function buildOptions(cfg, points, title) {
    const foldOnBjd = foldsOnBjd(cfg, points);
    const raw = [
        ...buildDetectionSeries(cfg, points, foldOnBjd),
        ...buildNonDetectionSeries(cfg, points),
        ...buildForcedPhotSeries(cfg, points, foldOnBjd),
    ];
    const offset  = applyOffsetBands(raw, cfg);
    const limits  = buildLimitSeries(offset.length ? offset : raw);
    const series  = [...offset, ...limits];

    return {
        title:  { show: true, text: title, textStyle: { fontSize: 15, fontWeight: 500 } },
        textStyle: { fontFamily: CHART_FONT },
        tooltip: buildTooltip(cfg, title),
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

export function buildPeriodogramOptions(p) {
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

    return {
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
}
