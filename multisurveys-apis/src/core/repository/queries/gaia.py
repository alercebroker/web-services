"""Read queries on the Gaia DR3 sources the objects are cross-matched to (xmatch, catalogue GaiaDR3_source)."""

from typing import Callable, ContextManager

from db_plugins.db.sql.models_pipeline import CatalogIdLut, GaiaDR3_source, Xmatch
from sqlalchemy import Row, Text, cast, select
from sqlalchemy.orm import Session

SessionFactory = Callable[..., ContextManager[Session]]

GAIA_DR3_CATALOG = "GaiaDR3_source"  # catalog_id_lut.catalog_name


def get_gaia_dr3_match(session_factory: SessionFactory, oid: int, sid: int) -> Row | None:
    """The Gaia DR3 source an object is cross-matched to, or None: ``oid_catalog``, its position at the Gaia
    epoch (``ra``, ``dec``) and its proper motion (``pmra``, ``pmdec``, with ``pmra_error`` and ``pmdec_error``;
    mas/yr, ``pmra`` already multiplied by cos(dec)). One statement.

    xmatch keeps the Gaia id as text and gaiadr3_source as a number: the join compares them as text, which uses
    gaiadr3_source's index on ``oid_catalog::text``, and never casts another catalogue's id (AllWISE's aren't
    numbers) to a number. The cast must be to TEXT: the index is on ``::text``, and a cast to VARCHAR (SQLAlchemy's
    String) doesn't match it, so Postgres scans all 1.8 billion rows.
    """
    stmt = (
        select(
            GaiaDR3_source.oid_catalog,
            GaiaDR3_source.ra,
            GaiaDR3_source.dec,
            GaiaDR3_source.pmra,
            GaiaDR3_source.pmra_error,
            GaiaDR3_source.pmdec,
            GaiaDR3_source.pmdec_error,
        )
        .select_from(Xmatch)
        .join(CatalogIdLut, CatalogIdLut.catid == Xmatch.catid)
        .join(GaiaDR3_source, cast(GaiaDR3_source.oid_catalog, Text) == Xmatch.oid_catalog)
        .where(Xmatch.oid == oid, Xmatch.sid == sid, CatalogIdLut.catalog_name == GAIA_DR3_CATALOG)
    )
    with session_factory() as session:
        return session.execute(stmt).first()
