"""Several objects at once, named by ``<survey>:<oid>`` keys: their photometry and where they were seen.

The light curve draws other objects next to the one being viewed (its group, nearby objects), and the periodogram
can search them together. Those requests name the objects as users do, ``ztf:ZTF19aaxlmra,lsst:313853798223069211``:
the survey and that survey's id, the ZTF name or the LSST numeric id. Nothing here reads the association tables;
which objects belong together is ``group_service``'s business.
"""

from core.idmapper.idmapper import parse_oid, public_oid
from core.idmapper.survey_mapper import get_survey_id, get_survey_name
from core.periodogram.barycentric import bjd_tdb_times
from core.repository.queries import detections as detections_repository
from core.repository.queries.association import SessionFactory
from lightcurve_api.models.detections import LsstDetection, ztfDetection
from lightcurve_api.services import lightcurve_service
from lightcurve_api.services.lightcurve_plot_service.service import (
    detection_plot_record,
    forced_photometry_plot_record,
)

MAX_OBJECTS_PER_REQUEST = 20
SUPPORTED_SURVEYS = ("ztf", "lsst")
SUPPORTED_SIDS = tuple(get_survey_id(survey) for survey in SUPPORTED_SURVEYS)
# Both surveys number g, r, i alike; LSST adds z, y and u
BAND_NAMES = {**ztfDetection.model_fields["band_map"].default, **LsstDetection.model_fields["band_map"].default}


def public_oid_of(key: tuple[int, int]) -> str:
    """The id users know an object by (ZTF name, LSST numeric id as a string), from its stored (oid, sid)."""
    oid, sid = key
    return public_oid(get_survey_name(sid), oid)


def parse_object_keys(objects: str) -> dict[str, list[int]]:
    """Parse ``ztf:ZTF19aaxlmra,lsst:313853798223069211`` into the stored oids of each survey."""
    keys = [k.strip() for k in objects.split(",") if k.strip()]
    if len(keys) > MAX_OBJECTS_PER_REQUEST:
        raise ValueError(f"Too many objects: {len(keys)}, at most {MAX_OBJECTS_PER_REQUEST} per request.")
    by_survey: dict[str, list[int]] = {}
    for key in keys:
        survey, sep, oid = key.partition(":")
        survey = survey.lower()
        if not sep or survey not in SUPPORTED_SURVEYS:
            raise ValueError(f"Invalid object '{key}': expected <survey>:<oid>, with survey ztf or lsst.")
        by_survey.setdefault(survey, []).append(parse_oid(survey, oid))  # ValueError for an invalid id
    return by_survey


def get_sky_positions(objects: str, session_factory: SessionFactory) -> dict[str, list[list]]:
    """Where each detection of several objects (``objects`` as in parse_object_keys) was seen, for the sky plot of
    the panel "Other light curves": ``{"<survey>:<oid>": [[mjd, ra, dec, band], ...]}``, oldest first, keyed like
    GroupObject.key. A star that moves leaves a trail of them. One statement."""
    pairs = [(oid, get_survey_id(survey)) for survey, oids in parse_object_keys(objects).items() for oid in oids]
    positions: dict[str, list[list]] = {}
    for row in detections_repository.get_detection_positions(session_factory, pairs):
        key = f"{get_survey_name(row.sid)}:{public_oid_of((row.oid, row.sid))}"
        positions.setdefault(key, []).append([row.mjd, row.ra, row.dec, BAND_NAMES.get(row.band)])
    return positions


def load_photometry(
    objects: str, session_factory: SessionFactory, exclude: tuple[str, int] | None = None
) -> tuple[list, list]:
    """Detections and forced photometry of several objects (``objects`` as in parse_object_keys): two statements
    per survey. ``exclude``, a (survey, stored oid) pair, leaves out the object being viewed, whose photometry the
    caller already has."""
    detections, forced = [], []
    for survey, oids in parse_object_keys(objects).items():
        oids = [oid for oid in oids if (survey, oid) != exclude]
        if oids:
            detections += lightcurve_service.get_detections_by_list(oids, survey, session_factory)
            forced += lightcurve_service.get_forced_photometry_by_list(oids, survey, session_factory)
    return detections, forced


def get_group_photometry(
    objects: str, session_factory: SessionFactory, ra: float | None = None, dec: float | None = None
) -> dict:
    """Detections and forced photometry of several objects, as plot records tagged with their object.

    Non-detections are left out: limiting magnitudes of other objects would crowd the difference view, and the
    light curve only draws those of the object being viewed. Each record has its ``bjd_tdb``, from the sky position
    ``ra``/``dec`` (the viewed object's), else the mean of all these detections.
    """
    detections, forced = load_photometry(objects, session_factory)
    det_times, fp_times = bjd_tdb_times(detections, forced, ra, dec)
    return {
        "detections": [
            {**detection_plot_record(det, t), "oid": public_oid(det.survey_id, det.oid)}
            for det, t in zip(detections, det_times)
        ],
        "forced_photometry": [
            {**forced_photometry_plot_record(fp, t), "oid": public_oid(fp.survey_id, fp.oid)}
            for fp, t in zip(forced, fp_times)
        ],
    }
