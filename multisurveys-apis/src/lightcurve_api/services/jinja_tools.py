"""Filters for the light curve's templates."""

from datetime import datetime, timedelta

MJD_EPOCH = datetime(1858, 11, 17)


def mjd_to_date(mjd: float | None) -> str:
    """An MJD as an ISO date (2018-11-02), or "" for None."""
    return "" if mjd is None else (MJD_EPOCH + timedelta(days=mjd)).date().isoformat()
