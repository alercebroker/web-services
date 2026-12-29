"""Every survey the APIs serve has what the light curve needs to show it. ``Survey`` in core/idmapper/survey_mapper.py
lists the surveys; each test names a place to fill in when one is added. "ztf dr" is drawn but isn't an object's
survey: ZTF Data Release objects come from the ZTF DR API, never from the database."""

import pathlib
import re

import pytest

from core.idmapper.survey_mapper import SUPPORTED_SURVEYS
from core.periodogram.barycentric import bjd_tdb
from lightcurve_api.models.detections import LsstDetection, ZtfDataReleaseDetection, ztfDetection
from lightcurve_api.routes.htmx.parsers import ConfigState
from lightcurve_api.services.period.service import BANDS_PER_SURVEY

DRAWN = (*SUPPORTED_SURVEYS, "ztf dr")
DETECTION_MODELS = {"ztf": ztfDetection, "lsst": LsstDetection, "ztf dr": ZtfDataReleaseDetection}
STYLE_JS = pathlib.Path(__file__).resolve().parents[2] / "src" / "static" / "lightcurve" / "style.js"


def band_map(survey: str) -> dict[int, str]:
    return DETECTION_MODELS[survey].model_fields["band_map"].default


@pytest.mark.parametrize("survey", DRAWN)
def test_times_convert_to_bjd_tdb(survey):
    """core/periodogram/barycentric.py, _SURVEY_TIMES: the time scale of the survey's raw times."""
    assert len(bjd_tdb([60000.0], survey, 10.0, 20.0)) == 1


@pytest.mark.parametrize("survey", DRAWN)
def test_band_toggles_default_to_every_band(survey):
    """routes/htmx/parsers.py, BandConfig: one field per survey, "_" for spaces, defaulting to all its bands. The
    widget reads it as cfg.bands (static/lightcurve/chart-options.js, form.js)."""
    assert getattr(ConfigState().bands, survey.replace(" ", "_")) == list(band_map(survey).values())


@pytest.mark.parametrize("survey", SUPPORTED_SURVEYS)
def test_band_numbers_fit_the_periodogram_band_keys(survey):
    """period/service.py, band_key: survey id × BANDS_PER_SURVEY + band keeps each survey's bands apart."""
    assert max(band_map(survey)) < BANDS_PER_SURVEY


@pytest.mark.parametrize("survey", DRAWN)
def test_the_light_curve_has_a_marker_for_it(survey):
    """static/lightcurve/style.js, SURVEY_SYMBOLS: the marker says the survey (band_toggles.html.jinja shows it)."""
    symbols = re.search(r"export const SURVEY_SYMBOLS = \{([^}]*)\}", STYLE_JS.read_text()).group(1)
    assert f"'{survey}':" in symbols
