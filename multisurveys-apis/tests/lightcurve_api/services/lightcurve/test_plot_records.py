"""The plot records reach the browser as JSON, where every number is a double: integers past 2**53 lose their
last digits there. LSST measurement ids are about 3e17, so they must travel as strings, or the hover shows a
rounded id (313897384128020482 showed as 313897384128020500)."""

import json

import pytest

from lightcurve_api.models.detections import LsstDetection
from lightcurve_api.models.force_photometry import LsstForcedPhotometry
from lightcurve_api.services.lightcurve_plot_service.service import (
    detection_plot_record,
    forced_photometry_plot_record,
)

# Earliest detection of LSST object 313897384128020482
MEASUREMENT_ID = 313897384128020482
assert MEASUREMENT_ID > 2**53


def _lsst_detection() -> LsstDetection:
    return LsstDetection(
        oid=313897384128020482,
        survey_id="lsst",
        measurement_id=MEASUREMENT_ID,
        parentDiaSourceId=None,
        diaObjectId=None,
        psfFlux=100.0,
        psfFluxErr=2.0,
        psfFlux_flag=0,
        psfFlux_flag_edge=0,
        psfFlux_flag_noGoodPixels=0,
        scienceFlux=150.0,
        scienceFluxErr=3.0,
        mjd=59000.0,
        ra=10.0,
        dec=20.0,
        band=1,
        has_stamp=False,
        visit=1,
        detector=1,
        x=1.0,
        y=1.0,
        timeProcessedMjdTai=1.0,
    )


def _lsst_forced_photometry() -> LsstForcedPhotometry:
    return LsstForcedPhotometry(
        oid=313897384128020482,
        survey_id="lsst",
        measurement_id=MEASUREMENT_ID,
        mjd=59000.0,
        ra=10.0,
        dec=20.0,
        band=1,
        visit=1,
        detector=1,
        psfFlux=100.0,
        psfFluxErr=2.0,
        scienceFlux=150.0,
        scienceFluxErr=3.0,
    )


def _as_the_browser_reads_it(record: dict) -> dict:
    # JSON.parse reads every number as a double; parse_int=float does the same here
    return json.loads(json.dumps(record), parse_int=float)


@pytest.mark.parametrize(
    "record",
    [
        pytest.param(lambda: detection_plot_record(_lsst_detection()), id="detection"),
        pytest.param(lambda: forced_photometry_plot_record(_lsst_forced_photometry()), id="forced_photometry"),
    ],
)
def test_measurement_id_survives_json_in_the_browser(record):
    assert _as_the_browser_reads_it(record())["measurement_id"] == "313897384128020482"
