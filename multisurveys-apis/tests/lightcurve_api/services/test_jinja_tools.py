from lightcurve_api.services.jinja_tools import mjd_to_date


def test_mjd_to_date():
    assert mjd_to_date(51544.5) == "2000-01-01"  # J2000.0
    assert mjd_to_date(None) == ""
