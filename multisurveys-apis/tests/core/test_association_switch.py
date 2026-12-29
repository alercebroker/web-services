"""The configuration that turns the association features on and off (core/association.py)."""

import pytest

from core import association


@pytest.mark.parametrize("value", ["False", "false", " FALSE ", "no", "off", "0"])  # YAML's false arrives as "False"
def test_values_that_turn_it_off(value):
    assert not association.is_on(value)


@pytest.mark.parametrize("value", [None, "", "True", "true", "1"])
def test_it_is_on_by_default(value):
    assert association.is_on(value)


@pytest.mark.parametrize(
    "enabled, schema, expected",
    [(True, "association", True), (False, "association", False), (True, None, False), (False, None, False)],
)
def test_it_needs_the_schema_and_the_switch(monkeypatch, enabled, schema, expected):
    monkeypatch.setattr(association, "ASSOCIATION_ENABLED", enabled)
    monkeypatch.setattr(association, "ASSOCIATION_SCHEMA", schema)
    assert association.association_enabled() is expected
