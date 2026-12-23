"""The shared JSON store helpers."""

from __future__ import annotations

from audiotheca.local_storage import read_json, write_json


def test_read_json_fills_defaults_for_missing_and_broken_files(tmp_path):
    defaults = {"version": 1, "items": []}
    path = tmp_path / "store.json"
    assert read_json(path, defaults) == defaults
    for broken in ("{not json", "[1, 2]", '"text"', "\xff\xfe"):
        path.write_text(broken, encoding="latin-1")
        assert read_json(path, defaults) == defaults


def test_read_json_never_shares_the_defaults(tmp_path):
    defaults = {"items": []}
    read_json(tmp_path / "none.json", defaults)["items"].append("x")
    assert defaults == {"items": []}


def test_read_json_keeps_stored_values_and_can_drop_unknown_keys(tmp_path):
    path = tmp_path / "settings.json"
    write_json(path, {"enabled": True, "old_key": 1})
    defaults = {"enabled": False, "host": ""}
    assert read_json(path, defaults) == {"enabled": True, "old_key": 1, "host": ""}
    assert read_json(path, defaults, known_only=True) == {"enabled": True, "host": ""}


def test_stores_survive_a_file_that_is_not_an_object(tmp_path, monkeypatch):
    """A list or a bare value in a store file used to raise instead of starting empty."""
    from audiotheca import scheduler

    monkeypatch.setattr(scheduler, "STORE_PATH", tmp_path / "schedules.json")
    scheduler.STORE_PATH.write_text("[]", encoding="utf-8")
    assert scheduler._load()["schedules"] == []
