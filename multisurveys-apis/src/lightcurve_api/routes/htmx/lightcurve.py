from datetime import date

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from toolz import curry, pipe

from core.association import association_enabled, safe_lookup
from core.config.dependencies import db_dependency
from core.idmapper.idmapper import parse_oid, public_oid
from core.idmapper.survey_mapper import Survey
from core.periodogram.barycentric import bjd_tdb_times
from core.static_files import configure_templates, html_templates
from lightcurve_api.models.lightcurve import Lightcurve
from lightcurve_api.models.periodogram import NoPeriodError, Periodogram
from lightcurve_api.services.lightcurve_plot_service import (
    service as lightcurve_plot_service,
)
from lightcurve_api.services import gaia_motion, group_service, multi_object, ztf_dr
from lightcurve_api.services.jinja_tools import mjd_to_date
from lightcurve_api.services.lightcurve_plot_service.result import Result
from lightcurve_api.services.lightcurve_plot_service.service import get_periodogram_data
from lightcurve_api.services.parsers import parse_ztf_dr_detection

from .parsers import (
    ConfigState,
)

router = APIRouter(prefix="/htmx")

templates = html_templates("src/lightcurve_api/routes/htmx/templates")

configure_templates(templates, "http://localhost:8001")
templates.env.filters["mjd_date"] = mjd_to_date


@router.get("/lightcurve", response_class=HTMLResponse)
def lightcurve(request: Request, oid: str, survey_id: Survey, db: db_dependency):
    """Return a self-contained HTML widget.

    All chart interactions (band toggles, magnitude/flux, fold, period, offsets)
    are handled entirely in the browser via lightcurve-app.js.  The server only
    provides the raw data as JSON embedded in the page.
    """
    parse_oid(survey_id, oid)
    result = lightcurve_plot_service.get_lightcurve_data(oid, survey_id, db.session)

    config_data = result.config_state.model_dump(exclude={"detections", "non_detections", "forced_photometry"})

    detections = result.lightcurve.detections
    # "Total" (science) magnitude is only meaningful for corrected data. The server
    # decides this once, using the same model check the plot relies on, so the
    # browser doesn't need the raw photometry fields to make the call. An object is
    # only "not corrected" when none of its detections are: mixed objects show the
    # corrected ones.
    not_corrected = not any(d.has_total() for d in detections)

    forced_photometry = result.lightcurve.forced_photometry
    det_times, fp_times = bjd_tdb_times(
        detections, forced_photometry, result.config_state.meanra, result.config_state.meandec
    )
    group = _group_info(oid, survey_id, db.session)

    return templates.TemplateResponse(
        request=request,
        name="layout.html.jinja",
        context={
            "request": request,
            "detections": [lightcurve_plot_service.detection_plot_record(d, t) for d, t in zip(detections, det_times)],
            "non_detections": [
                lightcurve_plot_service.non_detection_plot_record(d) for d in result.lightcurve.non_detections
            ],
            "forced_photometry": [
                lightcurve_plot_service.forced_photometry_plot_record(d, t) for d, t in zip(forced_photometry, fp_times)
            ],
            "periodogram": result.periodogram.model_dump(),
            "config": config_data,
            "not_corrected": not_corrected,
            # Chart title: the ZTF name, also when the URL has the numeric id
            "object_name": public_oid(survey_id, oid),
            "group": group,
            "surveys": _surveys_listed(survey_id, group),
        },
    )


def _surveys_listed(survey_id: str, group: dict | None) -> set[str]:
    """The surveys of this object and of the other objects the panel lists: only their band rows are shown."""
    others = (group or {}).get("members", []) + (group or {}).get("nearby", [])
    return {survey_id.lower(), *(o["survey_id"] for o in others)}


def _group_info(oid: str, survey_id: str, session_factory) -> dict | None:
    """The object's group for the members panel, or None where groups aren't available or the lookup failed:
    the object's own light curve is shown either way."""
    if not association_enabled():
        return None
    info = safe_lookup(
        lambda: group_service.get_group_info(oid, survey_id, session_factory), None, f"the group of {survey_id} {oid}"
    )
    return info.to_dict() if info else None


@router.get("/group_photometry", response_class=JSONResponse)
def group_photometry(objects: str, db: db_dependency, ra: float | None = None, dec: float | None = None):
    """Detections and forced photometry of other objects, for the group panel of the light curve.

    ``objects`` is a comma-separated list of ``<survey>:<oid>`` (``ztf:ZTF19aaxlmra,lsst:313853798223069211``),
    at most 20. Each record carries ``oid``, the object it belongs to. Called by lightcurve-app.js for the
    members shown by default and for each nearby object the user turns on. ``ra``/``dec``, the viewed object's
    mean position, give the records' ``bjd_tdb`` the same sky position as the viewed object's own points.
    """
    return multi_object.get_group_photometry(objects, db.session, ra, dec)


@router.get("/sky_positions", response_class=JSONResponse)
def sky_positions(objects: str, db: db_dependency):
    """Where each detection of several objects was seen, for the sky plot of the panel "Other light curves" when it
    shows every detection instead of each object's mean position: ``{"<survey>:<oid>": [[mjd, ra, dec, band], ...]}``,
    oldest first. ``objects`` as in /htmx/group_photometry, at most 20. Called by lightcurve-app.js when the user
    turns "Each detection" on."""
    return multi_object.get_sky_positions(objects, db.session)


@router.get("/periodogram", response_class=JSONResponse)
def periodogram(
    oid: str,
    survey_id: Survey,
    db: db_dependency,
    ra: float | None = None,
    dec: float | None = None,
    objects: str = "",
):
    """Compute and return the periodogram for an object on demand.

    Called by lightcurve-app.js the first time the user enables fold mode, and again when the user asks to
    recompute it for the objects drawn. Keeping this out of the initial page-load request avoids the heavy
    computation on every view. It runs on the BJD_TDB times of the detections, from the object's mean
    position ``ra``/``dec`` (else the mean of its detections), the times the browser folds on.

    ``objects``, as in /htmx/group_photometry (``ztf:ZTF19aaxlmra,lsst:313853798223069211``), adds the detections
    of other objects of its group, the ones drawn on the light curve. Each survey's bands are separate bands of
    the periodogram.
    """
    viewed = (survey_id.lower(), parse_oid(survey_id, oid))
    members, members_fp = multi_object.load_photometry(objects, db.session, exclude=viewed)
    pd = get_periodogram_data(oid, survey_id, db.session, ra, dec, members, members_fp)
    payload = pd.model_dump()
    try:
        payload["best_candidate_period"] = pd.get_best_candidate_period()
    except NoPeriodError:
        payload["best_candidate_period"] = None
    return payload


@router.get("/external_sources", response_class=HTMLResponse)
def external_sources(
    request: Request, oid: str, survey_id: Survey, db: db_dependency, meanra: float = None, meandec: float = None
):
    """The ZTF DR rows of the panel "Other light curves": the release objects within 1.5″ of this object, with their
    positions for the panel's sky plot, and the object's Gaia DR3 proper motion when it moves enough to draw
    (gaia_motion). Fetched when the panel is first opened, so the motion's query isn't paid on every page."""
    if meanra is None or meandec is None:
        raise ValueError("meanra and meandec are required")  # answered as 400 by the central handler
    parse_oid(survey_id, oid)  # an invalid id is a 400, not a missing arrow
    found = ztf_dr.search(meanra, meandec)
    sky = ztf_dr.sky_map(meanra, meandec, found)
    sky["motion"] = safe_lookup(
        lambda: gaia_motion.get_motion(oid, survey_id, db.session), None, f"the Gaia motion of {survey_id} {oid}"
    )
    return templates.TemplateResponse(
        request=request,
        name="dr_rows.html.jinja",
        context={
            "request": request,
            "rows": ztf_dr.dr_rows(found),
            "sky": sky,
            "radius": ztf_dr.DR_RADIUS_ARCSEC,
        },
    )


@router.get("/dr_detections", response_class=JSONResponse)
def dr_detections(ra: float, dec: float, oids: str = ""):
    """Return ZTF DR detections as JSON for the release objects within 1.5″ of the given sky coordinates.

    Called by lightcurve-app.js when the first ZTF DR object is drawn. ``oids`` is a comma-separated list of ZTF DR
    object IDs to include; if empty, all objects within the search radius are returned.
    """
    selected = [o.strip() for o in oids.split(",") if o.strip()] if oids else []
    raw = [f.raw for f in ztf_dr.search(ra, dec)]
    detections = parse_ztf_dr_detection(raw, selected)
    # hmjd is already heliocentric: bjd_tdb_times adds only the Sun's offset from the barycentre
    times, _ = bjd_tdb_times(detections, [], ra, dec)
    return [lightcurve_plot_service.detection_plot_record(d, t) for d, t in zip(detections, times)]


@router.get(
    "/download",
    response_class=Response,
    responses={200: {"content": {"application/zip": {}}, "description": "The lightcurve as a ZIP of CSV files."}},
)
def download(oid: str, survey_id: Survey, db: db_dependency):
    """Download the lightcurve as a ZIP archive.

    ``oid`` is the survey's own id (the ZTF name, or the numeric LSST id). The rows
    are matched on the internal master id, but the file name and the CSVs keep the
    id the caller sent.
    """
    master_id = parse_oid(survey_id, oid)

    service_result = pipe(
        Result(
            {},
            Lightcurve(detections=[], non_detections=[], forced_photometry=[]),
            config_state=ConfigState(),
            periodogram=Periodogram(periods=[], scores=[], best_periods=[], best_periods_index=[]),
        ),
        curry(
            lightcurve_plot_service.get_lightcurve,
            oid=oid,
            survey_id=survey_id,
            session_factory=db.session,
        ),
    )

    zip_buffer = lightcurve_plot_service.zip_lightcurve(
        service_result.lightcurve.detections,
        service_result.lightcurve.non_detections,
        service_result.lightcurve.forced_photometry,
        master_id=master_id,
        catalog_oid=oid,
        survey_id=survey_id,
    )

    day = str(date.today()).replace("-", "")
    filename_str = f"{oid}_{day}.zip"

    return StreamingResponse(
        zip_buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={filename_str}"},
    )
