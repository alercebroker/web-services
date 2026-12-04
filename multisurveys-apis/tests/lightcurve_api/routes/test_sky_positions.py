"""/htmx/sky_positions: where each detection was seen, for the sky plot's "Each detection"."""

import pytest
from db_plugins.db.sql.models_pipeline import Detection
from fastapi.testclient import TestClient
from sqlalchemy import delete, event

from core.idmapper.idmapper import parse_oid

ZTF_NAME = "ZTF22abmthkh"
LSST_ID = "314003015209058347"


@pytest.fixture
def detections(db_setup):
    """Two detections of a ZTF object and one of an LSST object, stored out of date order."""
    ztf, lsst = parse_oid("ztf", ZTF_NAME), parse_oid("lsst", LSST_ID)
    rows = [
        Detection(oid=ztf, sid=0, measurement_id=2, mjd=60300.5, ra=150.6849, dec=1.74268, band=2),
        Detection(oid=ztf, sid=0, measurement_id=1, mjd=59900.5, ra=150.6851, dec=1.74266, band=1),
        Detection(oid=lsst, sid=1, measurement_id=3, mjd=61100.2, ra=150.6847, dec=1.74268, band=6),
    ]
    with db_setup.session() as session:
        session.add_all(rows)
        session.commit()
    yield
    with db_setup.session() as session:
        session.execute(delete(Detection).where(Detection.oid.in_([ztf, lsst])))
        session.commit()


def test_each_detection_where_it_was_seen_oldest_first(client: TestClient, detections, db_setup):
    statements = []
    listener = lambda *args: statements.append(args[2])  # noqa: E731  (args[2] is the SQL)
    event.listen(db_setup._engine, "before_cursor_execute", listener)
    try:
        response = client.get("/htmx/sky_positions", params={"objects": f"ztf:{ZTF_NAME},lsst:{LSST_ID}"})
    finally:
        event.remove(db_setup._engine, "before_cursor_execute", listener)

    assert response.status_code == 200
    assert response.json() == {
        # Keyed like the panel's objects (GroupObject.key); [mjd, ra, dec, band]
        f"ztf:{ZTF_NAME}": [[59900.5, 150.6851, 1.74266, "g"], [60300.5, 150.6849, 1.74268, "r"]],
        f"lsst:{LSST_ID}": [[61100.2, 150.6847, 1.74268, "u"]],
    }
    assert len(statements) == 1  # a round trip to a distant database each


def test_an_object_without_detections_is_left_out(client: TestClient, detections):
    response = client.get("/htmx/sky_positions", params={"objects": "ztf:ZTF18aaaaaaa"})

    assert response.status_code == 200
    assert response.json() == {}


@pytest.mark.parametrize(
    "objects",
    ["ztf", "gaia:123", ",".join(f"lsst:{n}" for n in range(1, 22))],  # no id, unknown survey, more than 20
)
def test_invalid_object_lists_are_a_400(client: TestClient, objects):
    assert client.get("/htmx/sky_positions", params={"objects": objects}).status_code == 400
