"""Naming several objects in one request: ``<survey>:<oid>`` keys."""

import pytest

from core.idmapper import idmapper
from lightcurve_api.services.multi_object import parse_object_keys

ZTF_A = idmapper.catalog_oid_to_masterid("ZTF", "ZTF18abvkqpo").item()
ZTF_B = idmapper.catalog_oid_to_masterid("ZTF", "ZTF19aaxlmra").item()
LSST_X = 313853798223069211


def test_parse_object_keys_gives_the_stored_oids_by_survey():
    assert parse_object_keys(f"ztf:ZTF18abvkqpo, LSST:{LSST_X},ztf:{ZTF_B}") == {
        "ztf": [ZTF_A, ZTF_B],
        "lsst": [LSST_X],
    }
    assert parse_object_keys("") == {}


@pytest.mark.parametrize(
    "objects",
    ["ZTF18abvkqpo", "atlas:1", "ztf:notaname", "lsst:ZTF18abvkqpo", ",".join(f"lsst:{i}" for i in range(21))],
)
def test_parse_object_keys_rejects(objects):
    with pytest.raises(ValueError):
        parse_object_keys(objects)
