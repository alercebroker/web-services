"""The panel "Other light curves" of the light curve widget, and what the side panel shows only when it matters."""

import json
import re

import pytest
from db_plugins.db.sql.models_pipeline import GaiaDR3_source, Xmatch, ZtfDetection, ZtfObject
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from core import association as association_setting
from core.idmapper.idmapper import decode_masterid, parse_oid
from lightcurve_api.services import gaia_motion, ztf_dr
from lightcurve_api.services.ztf_dr import FoundObject

OID = "ZTF20aaelulu"


@pytest.fixture
def ztf_object(db_setup, populate_database):
    """A ZTF object with detections and its row in ztf_object, which the widget looks up: its public id."""
    populate_database(4)
    with db_setup.session() as session:
        oid = session.execute(select(ZtfDetection.oid).limit(1)).scalar_one()
        session.add(ZtfObject(oid=oid, stellar=False, corrected=True))
        session.commit()
    yield decode_masterid(oid)[1]
    with db_setup.session() as session:
        session.execute(text("DELETE FROM ztf_object"))
        session.commit()


def _widget(client: TestClient, oid: str) -> str:
    response = client.get("/htmx/lightcurve", params={"oid": oid, "survey_id": "ztf"})
    assert response.status_code == 200
    return response.text


def test_the_panel_is_there_without_association_and_starts_folded(client: TestClient, ztf_object, monkeypatch):
    monkeypatch.setattr(association_setting, "ASSOCIATION_SCHEMA", None)
    html = _widget(client, ztf_object)

    # Folded: other objects never come before the object's own light curve
    assert re.search(r'<details id="sources-panel" class="lc-section lc-group-off">', html)
    # Without association it lists this object and the ZTF DR rows, which load when it's opened
    assert 'data-key="self"' in html and 'id="dr-rows"' in html
    assert "group.objects[]" not in html


def test_band_rows_only_for_the_surveys_there_are(client: TestClient, ztf_object, monkeypatch):
    monkeypatch.setattr(association_setting, "ASSOCIATION_SCHEMA", None)
    html = _widget(client, ztf_object)

    assert 'name="bands.ztf[]"' in html
    assert 'name="bands.lsst[]"' not in html  # a ZTF object with no LSST object listed
    # The ZTF DR band row is there, hidden until ZTF DR objects are drawn; the old switch is gone
    assert re.search(r'id="ztf-dr-band-row" class="lc-row tw-hidden"', html)
    assert "external_sources.enabled" not in html


def test_fold_details_hidden_while_fold_is_off(client: TestClient, ztf_object):
    html = _widget(client, ztf_object)

    assert re.search(r'name="period"[^>]*class="[^"]*lc-fold-detail tw-hidden"', html)
    assert re.search(r'class="lc-fold-details lc-fold-detail tw-hidden"', html)


def test_dr_rows_list_each_release_object_unticked(client: TestClient, db_setup, monkeypatch):
    raw = {
        "_id": 6890203400012345,
        "filterid": 2,
        "nepochs": 412,
        "fieldid": 689,
        "rcid": 34,
        "objra": 10.0,
        "objdec": 20.0,
    }
    monkeypatch.setattr(ztf_dr, "search", lambda ra, dec: [FoundObject(raw=raw, dist=0.42)])

    response = client.get(
        "/htmx/external_sources", params={"oid": OID, "survey_id": "ztf", "meanra": 10.0, "meandec": 20.0}
    )

    assert response.status_code == 200
    html = response.text
    # Unticked and locked: lightcurve-app.js ticks the chosen ones and unlocks them when the switch is on
    assert re.search(r'<input type="checkbox" name="dr.objects\[\]" value="6890203400012345" disabled>', html)
    assert 'data-band="r"' in html and "0.42″" in html
    sky = json.loads(re.search(r'<script type="application/json" id="dr-sky-data">(.*?)</script>', html, re.S).group(1))
    assert sky["dr"] == [{"id": "6890203400012345", "ra": 10.0, "dec": 20.0, "band": "r"}]
    assert len(sky["cones"]) == 1


def test_dr_rows_say_when_nothing_was_found(client: TestClient, db_setup, monkeypatch):
    monkeypatch.setattr(ztf_dr, "search", lambda ra, dec: [])

    response = client.get(
        "/htmx/external_sources", params={"oid": OID, "survey_id": "ztf", "meanra": 10.0, "meandec": 20.0}
    )

    assert response.status_code == 200
    assert "No ZTF DR object within 1.5″" in response.text


GAIA_ID = 3835994828618241920


@pytest.fixture
def gaia_match(db_setup):
    """OID cross-matched to a Gaia DR3 star moving 118 mas/yr, mostly westward. Catalogue 1 is GaiaDR3_source in
    catalog_id_lut, which db-plugins fills when it creates the database."""

    def _add(pmra=-118.2, pmdec=9.2):
        with db_setup.session() as session:
            session.add(Xmatch(oid=parse_oid("ztf", OID), sid=0, catid=1, dist=1.2, oid_catalog=str(GAIA_ID)))
            session.add(
                GaiaDR3_source(
                    oid_catalog=GAIA_ID,
                    ra=10.0003,
                    ra_error=0.05,
                    dec=20.0,
                    dec_error=0.05,
                    pmra=pmra,
                    pmra_error=0.06,
                    pmdec=pmdec,
                    pmdec_error=0.06,
                    astrometric_excess_noise=0.0,
                    astrometric_excess_noise_sig=0.0,
                    phot_g_n_obs=300,
                    phot_bp_n_obs=30,
                    phot_rp_n_obs=30,
                    phot_variable_flag="NOT_AVAILABLE",
                    in_qso_candidates=False,
                    in_galaxy_candidates=False,
                    non_single_star=0,
                    has_epoch_photometry=False,
                )
            )
            session.commit()

    yield _add
    with db_setup.session() as session:
        for table in ("xmatch", "gaiadr3_source"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


def _sky(client: TestClient) -> dict:
    response = client.get(
        "/htmx/external_sources", params={"oid": OID, "survey_id": "ztf", "meanra": 10.0, "meandec": 20.0}
    )
    assert response.status_code == 200
    return json.loads(
        re.search(r'<script type="application/json" id="dr-sky-data">(.*?)</script>', response.text, re.S).group(1)
    )


def test_the_sky_plot_gets_the_motion_of_a_moving_star(client: TestClient, gaia_match, monkeypatch):
    monkeypatch.setattr(ztf_dr, "search", lambda ra, dec: [])
    gaia_match()

    motion = _sky(client)["motion"]

    assert motion["gaia_id"] == str(GAIA_ID)
    assert (motion["ra"], motion["dec"], motion["epoch"]) == (10.0003, 20.0, 2016.0)
    assert (motion["pmra"], motion["pmdec"]) == (-118.2, 9.2)
    assert motion["pm"] == pytest.approx(118.56, abs=0.01)


def test_no_motion_for_a_slow_star_or_without_a_gaia_match(client: TestClient, gaia_match, monkeypatch):
    monkeypatch.setattr(ztf_dr, "search", lambda ra, dec: [])
    assert _sky(client)["motion"] is None  # no Gaia match

    gaia_match(pmra=1.3, pmdec=-0.8)
    assert _sky(client)["motion"] is None


def test_a_failed_gaia_lookup_only_leaves_the_motion_out(client: TestClient, monkeypatch):
    monkeypatch.setattr(ztf_dr, "search", lambda ra, dec: [])

    def broken(*args):
        raise RuntimeError("permission denied for table gaiadr3_source")

    monkeypatch.setattr(gaia_motion, "get_motion", broken)

    assert _sky(client)["motion"] is None
