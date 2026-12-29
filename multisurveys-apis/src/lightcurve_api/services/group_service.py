"""Object groups in the light curve: which objects are the same source as this one.

A group is a set of objects, possibly from different surveys, linked by pairs that score at least the method's
threshold (0.95). The light curve lists the group's members and a few nearby objects whose pairs scored below
the threshold, all off until the user turns them on. Their photometry is fetched separately, on demand
(see ``multi_object.get_group_photometry``), so the object's own light curve never waits for it.

Every object here is named by its survey and that survey's id, as users name it: the ZTF name or the LSST
numeric id, as a string. ``group_id`` is internal and only shown for reference.
"""

from dataclasses import asdict, dataclass, field
from typing import Iterable

from core.idmapper.idmapper import parse_oid
from core.idmapper.survey_mapper import get_survey_id, get_survey_name
from core.repository.queries import association as association_repository
from core.repository.queries.association import SessionFactory
from lightcurve_api.services.multi_object import SUPPORTED_SIDS, public_oid_of

DEFAULT_THRESHOLD = 0.95
NEARBY_LIMIT = 5


@dataclass
class GroupObject:
    oid: str  # the survey's own id: ZTF name or LSST numeric id
    survey_id: str  # "ztf" or "lsst"
    is_self: bool = False
    in_group: bool = True
    dist: float | None = None  # arcseconds, of the pair shown in `score`
    score: float | None = None
    linked_via: str | None = None  # the other end of that pair, when it isn't the object being viewed
    n_det: int | None = None  # None: the object isn't in the object table
    firstmjd: float | None = None
    lastmjd: float | None = None
    ra: float | None = None  # mean position, degrees: the sky plot of the panel
    dec: float | None = None

    @property
    def key(self) -> str:
        return f"{self.survey_id}:{self.oid}"


@dataclass
class GroupInfo:
    group_id: int | None  # None: the object has no group
    group_version: int | None
    method_version: int
    threshold: float
    members: list[GroupObject] = field(default_factory=list)  # the object being viewed comes first
    nearby: list[GroupObject] = field(default_factory=list)

    def to_dict(self) -> dict:
        data = asdict(self)
        data["members"] = [{**asdict(m), "key": m.key} for m in self.members]
        data["nearby"] = [{**asdict(n), "key": n.key} for n in self.nearby]
        return data


def get_group_info(oid: str, survey_id: str, session_factory: SessionFactory) -> GroupInfo | None:
    """The object's group and nearby objects, in one statement, or None when there is no association data."""
    self_key = (parse_oid(survey_id, oid), get_survey_id(survey_id))
    rows = association_repository.get_group_neighbourhood(session_factory, *self_key)
    if not rows:
        return None
    first = rows[0]
    return build_group_info(
        self_key=self_key,
        members=[(row.oid, row.sid) for row in rows if row.is_member],
        pairs=[row for row in rows if row.oid_b is not None],
        threshold=(first.params or {}).get("groups", {}).get("threshold", DEFAULT_THRESHOLD),
        method_version=first.method_version,
        group_id=first.group_id,
        group_version=first.group_version,
        stats={(row.oid, row.sid): row for row in rows},
    )


def build_group_info(
    self_key: tuple[int, int],
    members: Iterable[tuple[int, int]],
    pairs: Iterable,
    threshold: float,
    method_version: int,
    group_id: int | None = None,
    group_version: int | None = None,
    nearby_limit: int = NEARBY_LIMIT,
    stats: dict | None = None,
) -> GroupInfo:
    """Describe each member by its pair with the viewed object, and pick the strongest nearby non-members.

    ``pairs`` are rows with oid_a, sid_a, oid_b, sid_b, dist and score, each touching at least one member.
    A member that isn't paired with the viewed object directly (it joined through another member) is
    described by its strongest pair inside the group. A nearby object is described by its strongest pair
    with any member. ``stats`` maps (oid, sid) to a row with n_det, firstmjd and lastmjd, and optionally meanra and
    meandec.
    """
    stats = stats or {}
    member_set = set(members) | {self_key}
    direct: dict = {}  # member -> pair with the viewed object
    best_inside: dict = {}  # member -> (pair, the other member)
    best_nearby: dict = {}  # non-member -> (pair, the member it pairs with)

    for pair in pairs:
        a, b = (pair.oid_a, pair.sid_a), (pair.oid_b, pair.sid_b)
        a_in, b_in = a in member_set, b in member_set
        if a_in and b_in:
            if self_key in (a, b):
                direct[b if a == self_key else a] = pair
            for this, other in ((a, b), (b, a)):
                if this not in best_inside or pair.score > best_inside[this][0].score:
                    best_inside[this] = (pair, other)
        elif a_in or b_in:
            member, outsider = (a, b) if a_in else (b, a)
            if outsider[1] not in SUPPORTED_SIDS:
                continue
            if outsider not in best_nearby or pair.score > best_nearby[outsider][0].score:
                best_nearby[outsider] = (pair, member)

    def describe(key, in_group, is_self=False, pair=None, via=None):
        obj = GroupObject(
            oid=public_oid_of(key),
            survey_id=get_survey_name(key[1]),
            is_self=is_self,
            in_group=in_group,
            dist=float(pair.dist) if pair is not None else None,
            score=float(pair.score) if pair is not None else None,
            linked_via=public_oid_of(via) if via not in (None, self_key) else None,
        )
        row = stats.get(key)
        if row is not None:
            obj.n_det, obj.firstmjd, obj.lastmjd = row.n_det, row.firstmjd, row.lastmjd
            obj.ra, obj.dec = getattr(row, "meanra", None), getattr(row, "meandec", None)
        return obj

    others = []
    for key in member_set - {self_key}:
        if key[1] not in SUPPORTED_SIDS:
            continue
        if key in direct:
            pair, via = direct[key], self_key
        else:
            pair, via = best_inside.get(key, (None, None))
        others.append(describe(key, in_group=True, pair=pair, via=via))
    others.sort(key=lambda m: (m.linked_via is not None, -(m.score or 0), m.dist or 0))

    nearby = [describe(key, in_group=False, pair=pair, via=via) for key, (pair, via) in best_nearby.items()]
    nearby.sort(key=lambda n: (-(n.score or 0), n.dist or 0))

    return GroupInfo(
        group_id=group_id,
        group_version=group_version,
        method_version=method_version,
        threshold=threshold,
        members=[describe(self_key, in_group=True, is_self=True), *others],
        nearby=nearby[:nearby_limit],
    )
