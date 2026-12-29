"""The switch for the multisurvey object association tables, shared by the light curve, Aladin and object APIs.

The feature is experimental: everything that reads the tables is off unless ``ASSOCIATION_SCHEMA`` names the
schema that holds them, which can still change. ``ASSOCIATION_ENABLED: false`` turns it all off and leaves the schema
in the configuration, to hide the feature without a release. A failed lookup is logged and only leaves its part of the
page out (``safe_lookup``).
"""

import logging
import os
from typing import Callable, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

# Read once at import, like every model's schema (core/repository/association_models.py).
ASSOCIATION_SCHEMA = os.getenv("ASSOCIATION_SCHEMA") or None


def is_on(value: str | None) -> bool:
    """Whether the value of ``ASSOCIATION_ENABLED`` leaves the features on: anything but false, no, off or 0."""
    return (value or "").strip().lower() not in ("false", "no", "off", "0")


ASSOCIATION_ENABLED = is_on(os.getenv("ASSOCIATION_ENABLED"))


def association_enabled() -> bool:
    return ASSOCIATION_ENABLED and ASSOCIATION_SCHEMA is not None


def safe_lookup(lookup: Callable[[], T], fallback: T, what: str) -> T:
    """``lookup()``, or ``fallback`` if it fails: the page is shown without what it would have added."""
    try:
        return lookup()
    except Exception:
        logger.warning("Could not read %s", what, exc_info=True)
        return fallback
