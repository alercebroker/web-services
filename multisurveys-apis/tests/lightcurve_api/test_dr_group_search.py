"""Where the ZTF data release is searched when group members are drawn on the light curve (no database, no network)."""

import pytest

from lightcurve_api.services.dr_group_search import SearchPoint, ang_dist_arcsec, centre, merge_cones, search_points

ARCSEC = 1 / 3600


def test_search_points_are_the_viewed_object_and_the_drawn_members():
    viewed = SearchPoint("ZTF19adcdtdj", 10.0, 0.0)
    a = SearchPoint("170046091691032676", 10.0, 0.2 * ARCSEC)
    b = SearchPoint("313923786331652179", 10.0, 0.6 * ARCSEC)
    assert [p.label for p in search_points(viewed, [])] == ["ZTF19adcdtdj"]  # group off: this object only
    assert [p.label for p in search_points(viewed, [a, b])] == ["ZTF19adcdtdj", a.label, b.label]
    # the viewed object and repeated members are searched once
    assert [p.label for p in search_points(viewed, [viewed, a, a])] == ["ZTF19adcdtdj", a.label]


def test_merge_cones_removes_duplicates_and_keeps_where_each_was_found():
    obj_a = {"_id": 1, "objra": 10.0, "objdec": 0.0}
    obj_b = {"_id": 2, "objra": 10.0, "objdec": 2.2 * ARCSEC}
    cones = {"v": [obj_a], "o": [obj_a, obj_b]}  # the member's cone also finds obj_a
    points = [SearchPoint("v", 10.0, 0.0), SearchPoint("o", 10.0, 2.0 * ARCSEC)]
    found = merge_cones(points, lambda ra, dec: cones["v" if dec == 0.0 else "o"])
    assert [f.raw["_id"] for f in found] == [1, 2]  # merged by id, closest first
    assert [n[0] for n in found[0].near] == ["v", "o"]
    assert found[1].closest[0] == "o" and found[1].closest[1] == pytest.approx(0.2, abs=1e-6)


def test_hiding_a_member_drops_the_release_objects_only_it_found():
    obj_a = {"_id": 1, "objra": 10.0, "objdec": 0.0}
    obj_far = {"_id": 9, "objra": 10.0, "objdec": 3.0 * ARCSEC}  # only near the member, beyond 1.5" of the object
    viewed, member = SearchPoint("v", 10.0, 0.0), SearchPoint("m", 10.0, 2.5 * ARCSEC)

    def cone(ra, dec):
        return [obj_a] if dec == 0.0 else [obj_far]

    shown = merge_cones(search_points(viewed, [member]), cone)
    hidden = merge_cones(search_points(viewed, []), cone)
    assert {f.raw["_id"] for f in shown} == {1, 9}
    assert {f.raw["_id"] for f in hidden} == {1}


def test_ang_dist_arcsec():
    assert ang_dist_arcsec(10, 0, 10, ARCSEC) == pytest.approx(1.0)


def test_centre_is_the_plain_mean_of_the_drawn_objects():
    pts = [SearchPoint("a", 10.0, 0.0), SearchPoint("b", 10.0, 0.9 * ARCSEC), SearchPoint("c", 10.0, 0.3 * ARCSEC)]
    c = centre(pts)
    assert c.label == "centre" and c.ra == pytest.approx(10.0) and c.dec == pytest.approx(0.4 * ARCSEC)


def test_centre_is_safe_across_ra_zero():
    c = centre([SearchPoint("a", 359.9999, 0.0), SearchPoint("b", 0.0001, 0.0)])
    assert min(c.ra, 360 - c.ra) == pytest.approx(0.0, abs=1e-9)


def test_centre_mode_uses_only_the_drawn_objects():
    viewed = SearchPoint("v", 10.0, 0.0)
    shown = SearchPoint("m1", 10.0, 1.0 * ARCSEC)
    assert search_points(viewed, [], "centre") == [viewed]  # nothing else drawn: the object itself
    pts = search_points(viewed, [shown], "centre")
    assert len(pts) == 1 and pts[0].dec == pytest.approx(0.5 * ARCSEC)  # untick m1 and the centre moves back
