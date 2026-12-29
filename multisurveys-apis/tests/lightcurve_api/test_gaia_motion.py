"""When the panel "Other light curves" draws the Gaia DR3 proper motion of the object (no database)."""

from datetime import date
from types import SimpleNamespace

import pytest

from lightcurve_api.services import gaia_motion

TODAY = date(2026, 1, 1)  # ten years after the Gaia epoch


def _row(pmra, pmdec, err=0.05):
    return SimpleNamespace(
        oid_catalog=3835994828618241920, ra=150.685, dec=1.743, pmra=pmra, pmdec=pmdec, pmra_error=err, pmdec_error=err
    )


def test_decimal_year():
    assert gaia_motion.decimal_year(date(2026, 1, 1)) == 2026.0
    assert gaia_motion.decimal_year(date(2026, 7, 2)) == pytest.approx(2026.5, abs=0.01)


def test_a_fast_star_moves_from_its_gaia_position():
    motion = gaia_motion.motion_from_row(_row(-118.2, 9.2), TODAY)

    assert motion["gaia_id"] == "3835994828618241920"  # a string: it doesn't fit in a JavaScript number
    assert motion["pm"] == pytest.approx(118.56, abs=0.01)
    assert motion["drift"] == pytest.approx(1.1856, abs=1e-3)  # arcsec in ten years
    assert (motion["epoch"], motion["until"]) == (2016.0, 2026.0)
    assert motion["pm_error"] == pytest.approx(0.05, abs=1e-3)


def test_nothing_to_draw_for_a_slow_star():
    # 15 mas/yr over ten years: 0.15″, hidden under the markers
    assert gaia_motion.motion_from_row(_row(15.0, 0.0), TODAY) is None


def test_nothing_to_draw_for_an_uncertain_motion():
    # 30 ± 10 mas/yr: three standard errors
    assert gaia_motion.motion_from_row(_row(30.0, 0.0, err=10.0), TODAY) is None


def test_nothing_to_draw_without_a_motion():
    assert gaia_motion.motion_from_row(None, TODAY) is None
    assert gaia_motion.motion_from_row(_row(None, None), TODAY) is None  # a Gaia source with position only
