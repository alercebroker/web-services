"""The ZTF data release objects near the object being viewed (no database, no network)."""

import pytest

from lightcurve_api.services import ztf_dr

ARCSEC = 1 / 3600


def test_ang_dist_arcsec():
    assert ztf_dr.ang_dist_arcsec(10, 0, 10, ARCSEC) == pytest.approx(1.0)


def test_search_sorts_by_distance_from_the_object(monkeypatch):
    far = {"_id": 2, "filterid": 2, "objra": 10.0, "objdec": 1.2 * ARCSEC}
    near = {"_id": 1, "filterid": 1, "objra": 10.0, "objdec": 0.3 * ARCSEC}
    monkeypatch.setattr(ztf_dr, "fetch_cone", lambda ra, dec: [far, near])

    found = ztf_dr.search(10.0, 0.0)

    assert [f.raw["_id"] for f in found] == [1, 2]
    assert [f.dist for f in found] == pytest.approx([0.3, 1.2])


def test_rows_and_sky_map_name_each_band(monkeypatch):
    obj = {"_id": 7, "filterid": 3, "nepochs": 40, "fieldid": 600, "rcid": 12, "objra": 10.0, "objdec": 0.5 * ARCSEC}
    found = [ztf_dr.FoundObject(raw=obj, dist=0.5)]

    assert ztf_dr.dr_rows(found) == [{"id": "7", "band": "i", "nepochs": 40, "fieldid": 600, "rcid": 12, "dist": 0.5}]
    sky = ztf_dr.sky_map(10.0, 0.0, found)
    assert sky["cones"] == [{"ra": 10.0, "dec": 0.0}]  # one cone, around the object
    assert sky["dr"] == [{"id": "7", "ra": 10.0, "dec": 0.5 * ARCSEC, "band": "i"}]
