"""The Gaia DR3 proper motion of the object being viewed, for the sky plot of the panel "Other light curves".

A nearby star moves across the sky: its objects of different years and surveys sit along its path, and the ZTF DR
objects around it too, so their offsets come from the motion and not from being different sources. The sky plot
draws that path, from the star's Gaia position (epoch 2016.0) to where it is today, when it is long enough to see.
"""

from __future__ import annotations

import math
from datetime import date

from core.idmapper.idmapper import parse_oid
from core.idmapper.survey_mapper import get_survey_id
from core.repository.queries import gaia as gaia_repository
from core.repository.queries.gaia import SessionFactory

GAIA_EPOCH = 2016.0  # Gaia DR3's reference epoch (Julian year)
MIN_DRIFT_ARCSEC = 0.2  # shorter paths, from GAIA_EPOCH to today, aren't drawn: they hide under the markers
MIN_SIGNIFICANCE = 5.0  # nor motions under this many standard errors


def decimal_year(day: date) -> float:
    start = date(day.year, 1, 1)
    return day.year + (day - start).days / (date(day.year + 1, 1, 1) - start).days


def motion_from_row(row, today: date | None = None) -> dict | None:
    """The motion to draw from a Gaia DR3 row (see gaia_repository.get_gaia_dr3_match), or None when it is too
    small or too uncertain to matter.

    ``ra``/``dec`` are the star's position at ``epoch``; ``pmra``/``pmdec`` and ``pm`` (± ``pm_error``) are in
    mas/yr, ``pmra`` eastward on the sky (already times cos(dec)); ``until`` is today, as a decimal year, and
    ``drift`` the arcseconds it moved from ``epoch`` to ``until``.
    """
    if row is None or row.pmra is None or row.pmdec is None:
        return None
    pm = math.hypot(row.pmra, row.pmdec)
    if pm == 0:
        return None
    pm_error = None
    if row.pmra_error is not None and row.pmdec_error is not None:
        pm_error = math.hypot(row.pmra * row.pmra_error, row.pmdec * row.pmdec_error) / pm
    until = decimal_year(today or date.today())
    drift = pm / 1000 * (until - GAIA_EPOCH)
    if drift < MIN_DRIFT_ARCSEC or (pm_error is not None and pm < MIN_SIGNIFICANCE * pm_error):
        return None
    return {
        "gaia_id": str(row.oid_catalog),
        "ra": row.ra,
        "dec": row.dec,
        "epoch": GAIA_EPOCH,
        "until": round(until, 2),
        "pmra": row.pmra,
        "pmdec": row.pmdec,
        "pm": pm,
        "pm_error": pm_error,
        "drift": drift,
    }


def get_motion(oid: str, survey_id: str, session_factory: SessionFactory) -> dict | None:
    """The Gaia DR3 motion of the object, as motion_from_row gives it; None without a Gaia match. One statement."""
    row = gaia_repository.get_gaia_dr3_match(session_factory, parse_oid(survey_id, oid), get_survey_id(survey_id))
    return motion_from_row(row)
