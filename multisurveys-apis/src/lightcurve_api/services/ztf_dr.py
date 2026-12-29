"""The ZTF Data Release objects near the object being viewed, for the panel "Other light curves" of the light curve.

One cone of 1.5" around the viewed object's mean position, at the DR API. The release has one object per band and
ZTF field, so a source usually has several. The cone is cached for a few minutes: the panel's rows and the points
drawn ask for the same one.
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass

import httpx

DR_API = "https://api.alerce.online/ztf/dr/v1/light_curve/"
DR_RADIUS_ARCSEC = 1.5
DR_BANDS = {1: "g", 2: "r", 3: "i"}


@dataclass
class FoundObject:
    raw: dict  # the release object, as the DR API returns it
    dist: float  # arcsec from the viewed object


def ang_dist_arcsec(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    h = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(h)))) * 3600


# Shared client (keep-alive) and a short cache: the panel's rows and the light curve ask for the same cone.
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


def search(ra: float, dec: float) -> list[FoundObject]:
    """The release objects within the cone around (ra, dec), closest first."""
    found = [
        FoundObject(raw=obj, dist=ang_dist_arcsec(ra, dec, obj["objra"], obj["objdec"])) for obj in fetch_cone(ra, dec)
    ]
    return sorted(found, key=lambda f: f.dist)


def dr_rows(found: list[FoundObject]) -> list[dict]:
    """One row per release object for the panel's list: its id, band, epochs, field and readout channel, and its
    distance from the viewed object (arcsec)."""
    return [
        {
            "id": str(f.raw["_id"]),
            "band": DR_BANDS.get(f.raw["filterid"], str(f.raw["filterid"])),
            "nepochs": f.raw.get("nepochs"),
            "fieldid": f.raw.get("fieldid"),
            "rcid": f.raw.get("rcid"),
            "dist": f.dist,
        }
        for f in found
    ]


def sky_map(ra: float, dec: float, found: list[FoundObject]) -> dict:
    """Positions for the panel's sky plot: the cone searched and the release objects found, with their band."""
    return {
        "radius": DR_RADIUS_ARCSEC,
        "cones": [{"ra": ra, "dec": dec}],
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
