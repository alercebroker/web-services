"""Where to search the ZTF data release when group members are drawn on the light curve.

The release is searched with 1.5" cones around the viewed object and every group member drawn on the light curve
(only the viewed object while the group is off), and the results are merged by release id. ``DrMode`` chooses how
the drawn objects are searched:
- ``each`` (default): one cone around every drawn object;
- ``centre``: one cone around their plain mean position (no 1/sigma^2 weights: LSST's tiny errors would put the
  centre on the LSST object).

The two differ only for wide groups, such as bright stars ZTF split into objects a few arcseconds apart, where a
single cone around the centre can miss release objects.
"""

from __future__ import annotations

import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Callable, Iterable, Literal

import httpx

from core.association import association_enabled, safe_lookup
from core.idmapper.idmapper import public_oid
from core.idmapper.survey_mapper import get_survey_id, get_survey_name
from core.repository.queries import association as association_repository
from lightcurve_api.services import group_service

DR_API = "https://api.alerce.online/ztf/dr/v1/light_curve/"
DR_RADIUS_ARCSEC = 1.5
DrMode = Literal["each", "centre"]


@dataclass(frozen=True)
class SearchPoint:
    label: str  # the drawn object's public id
    ra: float
    dec: float
    survey: str = ""  # the drawn object's survey ("ztf", "lsst"); empty for a centre


@dataclass
class FoundObject:
    raw: dict  # the release object, as the DR API returns it
    near: list[tuple[str, float]] = field(default_factory=list)  # (search point label, distance in arcsec)

    @property
    def closest(self) -> tuple[str, float]:
        return min(self.near, key=lambda n: n[1])


def ang_dist_arcsec(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    h = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(h)))) * 3600


def drawn_objects(viewed: SearchPoint, drawn_members: Iterable[SearchPoint]) -> list[SearchPoint]:
    """The viewed object first, then each drawn member once (the viewed object is never repeated)."""
    points, seen = [viewed], {viewed.label}
    for p in drawn_members:
        if p.label not in seen:
            points.append(p)
            seen.add(p.label)
    return points


def centre(points: list[SearchPoint]) -> SearchPoint:
    """Plain mean position of the points, in a flat frame around the first one (they are arcseconds apart),
    so it is safe across RA 0/360."""
    ra0, dec0 = points[0].ra, points[0].dec
    dra = sum(((p.ra - ra0 + 540.0) % 360.0) - 180.0 for p in points) / len(points)
    ddec = sum(p.dec - dec0 for p in points) / len(points)
    return SearchPoint("centre", (ra0 + dra) % 360.0, dec0 + ddec)


def search_points(
    viewed: SearchPoint, drawn_members: Iterable[SearchPoint], mode: DrMode = "each"
) -> list[SearchPoint]:
    """Where to put the cones: around each drawn object, or once around their centre. With nothing drawn but
    the viewed object, both are the viewed object."""
    drawn = drawn_objects(viewed, drawn_members)
    if mode == "centre" and len(drawn) > 1:
        return [centre(drawn)]
    return drawn


def merge_cones(points: list[SearchPoint], cone: Callable[[float, float], Iterable[dict]]) -> list[FoundObject]:
    """Query one cone per point and merge by release id, keeping which points found each object and how far
    it is from them. Sorted by distance to the closest point."""
    found: dict[str, FoundObject] = {}
    for p in points:
        for obj in cone(p.ra, p.dec):
            key = str(obj["_id"])
            entry = found.setdefault(key, FoundObject(raw=obj))
            entry.near.append((p.label, ang_dist_arcsec(p.ra, p.dec, obj["objra"], obj["objdec"])))
    return sorted(found.values(), key=lambda f: f.closest[1])


# Shared client (keep-alive) and a short cache: the picker and the light curve ask for the same cones.
_client = httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0))
CACHE_SECONDS = 600
CACHE_MAX = 512
_cache: dict[tuple[float, float], tuple[float, list[dict]]] = {}
_cache_lock = threading.Lock()


def fetch_cone(ra: float, dec: float) -> list[dict]:
    """The release objects within DR_RADIUS_ARCSEC of a position, from the DR API (cached)."""
    key = (round(ra, 7), round(dec, 7))
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
    if hit and now - hit[0] < CACHE_SECONDS:
        return hit[1]
    resp = _client.get(DR_API, params={"ra": ra, "dec": dec, "radius": DR_RADIUS_ARCSEC})
    resp.raise_for_status()
    rows = resp.json()
    with _cache_lock:
        if len(_cache) >= CACHE_MAX:
            for old in sorted(_cache, key=lambda k: _cache[k][0])[: CACHE_MAX // 4]:
                del _cache[old]
        _cache[key] = (now, rows)
    return rows


# The cones of one search are fetched together, up to 4 at a time (each takes about a second and a half at the DR
# API, and every API pod shares it).
_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="dr-cone")


def search(points: list[SearchPoint]) -> list[FoundObject]:
    rows = dict(zip([(p.ra, p.dec) for p in points], _pool.map(lambda p: fetch_cone(p.ra, p.dec), points)))
    return merge_cones(points, lambda ra, dec: rows[(ra, dec)])


def drawn_search_points(
    oid: str, survey_id: str, ra: float, dec: float, objects: str, session_factory, mode: DrMode = "each"
) -> tuple[list[SearchPoint], list[SearchPoint]]:
    """The cones, and the objects drawn: the viewed object first, then the group members drawn on the light curve
    (``objects``, as ``/group_photometry`` takes them: ``ztf:<oid>,lsst:<oid>``). Falls back to the viewed object
    alone if the members can't be read."""
    viewed = SearchPoint(public_oid(survey_id, oid), ra, dec, survey_id.lower())
    if not objects or not association_enabled():
        return [viewed], [viewed]

    def lookup() -> list[SearchPoint]:
        keys = [
            (stored, get_survey_id(survey))
            for survey, stored_oids in group_service.parse_object_keys(objects).items()
            for stored in stored_oids
        ]
        rows = association_repository.get_object_positions(session_factory, keys)
        return [
            SearchPoint(
                public_oid(get_survey_name(row.sid), row.oid), row.meanra, row.meandec, get_survey_name(row.sid)
            )
            for row in rows
        ]

    members = safe_lookup(lookup, [], f"the positions of {objects}")
    return search_points(viewed, members, mode), drawn_objects(viewed, members)


DR_BANDS = {1: "g", 2: "r", 3: "i"}


def sky_map(drawn: list[SearchPoint], points: list[SearchPoint], found: list[FoundObject]) -> dict:
    """Positions for the picker's sky map: the objects drawn (the viewed one first), the cones searched and the
    release objects found, with their band."""
    return {
        "radius": DR_RADIUS_ARCSEC,
        "objects": [{"label": p.label, "survey": p.survey, "ra": p.ra, "dec": p.dec} for p in drawn],
        "cones": [{"ra": p.ra, "dec": p.dec} for p in points],
        "dr": [
            {
                "id": str(f.raw["_id"]),
                "ra": f.raw["objra"],
                "dec": f.raw["objdec"],
                "band": DR_BANDS.get(f.raw["filterid"]),
            }
            for f in found
        ],
    }
