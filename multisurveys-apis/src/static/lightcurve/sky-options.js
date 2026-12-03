// ECharts options of the sky plot of the panel "Other light curves". Pure: no state, no DOM; sky.js passes
// everything in.
//
// Offsets in arcseconds from the viewed object, east to the left as on the sky: this object (filled), the other
// objects listed in their survey's shape, the ZTF DR objects as small squares in their band's colour, and the 1.5″
// cones searched, which tell "around each one" from "around their centre" at a glance. What is not drawn on the light
// curve right now is faint. The row under the pointer is ringed. When this object is a star that moves (its Gaia DR3
// proper motion), an arrow draws its path from its Gaia position in 2016 to where it is today: its objects of other
// years lie along it.
import { bandColor, CHART_FONT, SURVEY_SYMBOLS, SKY_VIEWED, SKY_TIME_RAMP, rampColor } from './style.js';

export const mjdDate = mjd => new Date((mjd - 40587) * 864e5).toISOString().slice(0, 10);

// The span of dates the "Each detection" dots are coloured over, or null without detections.
// `positions`: "survey:oid" → [[mjd, ra, dec, band], ...], from /htmx/sky_positions.
export function skyPositionsSpan(objects, positions) {
    let lo = Infinity, hi = -Infinity;
    for (const o of objects) for (const [mjd] of positions?.[o.pos] ?? []) { lo = Math.min(lo, mjd); hi = Math.max(hi, mjd); }
    return lo <= hi ? [lo, hi] : null;
}

/**
 * The sky plot's options.
 * @param input.center    { ra, dec } of the viewed object, degrees
 * @param input.objects   this object and the others listed (state.js, skyObjects), each with `drawn`
 * @param input.dr        the ZTF DR objects found, each with `drawn`
 * @param input.sky       the DR search's cones, radius and the Gaia motion (from the panel's DR rows), or null
 * @param input.positions every detection's position, when "Each detection" is on and they are loaded, else null
 * @param input.hoverKey  the key of the row under the pointer, or null
 * @param input.dark      whether the page is dark
 */
export function buildSkyOptions({ center, objects: listed, dr: found, sky, positions, hoverKey, dark }) {
    const ra0 = center.ra, dec0 = center.dec;
    const cosDec = Math.cos(dec0 * Math.PI / 180);
    const offset = p => [((((p.ra - ra0) + 540) % 360) - 180) * cosDec * 3600, (p.dec - dec0) * 3600];
    const objects = listed.map(o => ({ ...o, xy: offset(o) }));
    const dr = found.map(d => ({ ...d, xy: offset(d) }));
    const cones  = (sky?.cones ?? []).map(offset);
    const radius = sky?.radius ?? 1.5;
    // The star's path: its Gaia position (at the Gaia epoch) moved by its proper motion until today. pmra is already
    // eastward arcseconds on the sky (times cos(dec)), like the x offsets.
    const motion = sky?.motion;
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
    const each = positions ? detectionSeries(objects, offset, positions, hoverKey, dark) : null;

    const ink   = dark ? '#e0e0e0' : '#424242';
    const muted = dark ? '#9e9e9e' : '#757575';
    const text  = { fontSize: 10, color: muted, fontFamily: CHART_FONT };
    const axis  = (name, inverse, nameGap) => ({
        type: 'value', min: -half, max: half, inverse, name, nameLocation: 'middle', nameGap, nameTextStyle: text,
        splitNumber: 4, splitLine: { show: false }, axisLine: { lineStyle: { color: muted } },
        axisLabel: { ...text, showMinLabel: false, showMaxLabel: false },
    });

    return {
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
    };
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

// ─── Each detection ───────────────────────────────────────────────────────────
// Every detection where it was seen, in its survey's shape, coloured by date (SKY_TIME_RAMP). A star that moves
// leaves a trail. Faint for objects not drawn on the light curve; the row under the pointer stands out.
function detectionSeries(objects, offset, positions, hoverKey, dark) {
    const span = skyPositionsSpan(objects, positions);
    if (!span) return [];
    const ramp = SKY_TIME_RAMP[dark ? 'dark' : 'light'];
    const t = mjd => span[1] > span[0] ? (mjd - span[0]) / (span[1] - span[0]) : 1;
    return objects.map(o => ({
        type: 'scatter', z: 2, symbol: SURVEY_SYMBOLS[o.survey] ?? 'circle', symbolSize: 5,
        data: (positions[o.pos] ?? []).map(([mjd, ra, dec, band]) => {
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
