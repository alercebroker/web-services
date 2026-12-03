"""The panel "Other light curves" of the light curve widget, and what the side panel shows only when it matters."""

import json
import re

import pytest
from db_plugins.db.sql.models_pipeline import ZtfDetection, ZtfObject
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from core import association as association_setting
from core.idmapper.idmapper import decode_masterid
from lightcurve_api.services import ztf_dr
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
