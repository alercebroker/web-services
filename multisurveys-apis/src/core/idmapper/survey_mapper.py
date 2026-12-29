from typing import Annotated, Literal, get_args

from fastapi import Query
from pydantic import BeforeValidator

# Survey ids as stored in the database (table sid_lut, column object.sid). Copied from the pipeline's
# idmapper (libs/idmapper/idmapper/mapper.py) and permanent: every stored row carries one of these values.
# Use these names in code instead of the numbers. "lsst" is the LSST DIA Object, "lsst_ss" the LSST SS Object.
SURVEY_IDS = {
    "ztf": 0,
    "lsst": 1,
    "lsst_ss": 2,
}

DEFAULT_SURVEY = "ztf"


def _lowercase(value):
    return value.lower() if isinstance(value, str) else value


# The surveys the APIs serve, the one place that lists them. Adding one also means a time conversion
# (core/periodogram/barycentric.py), its bands and its marker on the light curve: tests/lightcurve_api/test_surveys.py
# names each place.
Survey = Annotated[Literal["ztf", "lsst"], BeforeValidator(_lowercase)]
SUPPORTED_SURVEYS: tuple[str, ...] = get_args(get_args(Survey)[0])
SurveyQuery = Annotated[
    Survey,
    Query(
        description="Survey the object belongs to. Allowed values: `ztf`, `lsst` (case-insensitive).", examples=["ztf"]
    ),
]


def get_survey_id(survey_name: str):
    """
    Get the survey ID for a given survey name.

    Parameters
    ----------
    survey_name : str
        The name of the survey (e.g., "ztf", "lsst").

    Returns
    -------
    int
        The survey ID.

    Raises
    ------
    ValueError
        If the survey name is not supported.
    """
    survey_name = survey_name.lower()

    if survey_name not in SURVEY_IDS:
        raise ValueError(f"Unsupported survey: {survey_name}")

    return SURVEY_IDS[survey_name]


def get_survey_name(survey_id: int):
    """
    Get the survey name for a given survey ID.

    Parameters
    ----------
    survey_id : int
        The ID of the survey (e.g., 0 for "ztf", 1 for "lsst").

    Returns
    -------
    str
        The survey name.

    Raises
    ------
    ValueError
        If the survey ID is not supported.
    """
    for name, id in SURVEY_IDS.items():
        if id == survey_id:
            return name

    raise ValueError(f"Unsupported survey ID: {survey_id}")
