"""JSON about several objects at once, which the light curve widget fetches when the user draws other objects next to
the one being viewed. Nothing here reads the association tables: the caller names the objects."""

from typing import Annotated

from fastapi import APIRouter, Query

from core.config.dependencies import db_dependency

from ...services import multi_object

router = APIRouter()

ObjectsQuery = Annotated[
    str,
    Query(
        description="Comma-separated list of `<survey>:<oid>`, with the survey's own id (the ZTF name or the LSST "
        f"numeric id), at most {multi_object.MAX_OBJECTS_PER_REQUEST}.",
        examples=["ztf:ZTF19aaxlmra,lsst:313853798223069211"],
    ),
]


@router.get(
    "/group_photometry",
    summary="Photometry of several objects, from any survey",
    description=(
        "Detections and forced photometry of the objects named, as the points the light curve plot draws. Each "
        "record carries `oid`, the object it belongs to, and `bjd_tdb`, its barycentric time."
    ),
)
def group_photometry(
    objects: ObjectsQuery,
    db: db_dependency,
    ra: Annotated[
        float | None,
        Query(description="Sky position (ICRS, degrees) for `bjd_tdb`; by default the mean of the detections."),
    ] = None,
    dec: Annotated[float | None, Query(description="See `ra`.")] = None,
):
    return multi_object.get_group_photometry(objects, db.session, ra, dec)


@router.get(
    "/sky_positions",
    summary="Where each detection of several objects was seen",
    description='`{"<survey>:<oid>": [[mjd, ra, dec, band], ...]}`, oldest first.',
)
def sky_positions(objects: ObjectsQuery, db: db_dependency):
    return multi_object.get_sky_positions(objects, db.session)
