"""Old-vs-new tag diffs before sidecar tags are written, and their undo."""

from __future__ import annotations

import json
from pathlib import Path

from api import security
from prop_inj import inject_properties
from tag_prop import diff_tags, propagate_tags


def _clip(tmp_path: Path, name: str = "clip.wav", tags: dict[str, str] | None = None) -> Path:
    target = tmp_path / name
    target.write_bytes(b"RIFF")
    if tags is not None:
        inject_properties(str(target), tags=tags)
    return target


def _sidecar(target: Path) -> dict[str, str]:
    return json.loads(Path(f"{target}.audiotheca.json").read_text())["tags"]


def test_diff_tags_reports_each_kind_of_change():
    changes = diff_tags({"vendor": "Acme", "bpm": "120", "keep": "x"}, {"vendor": "Acme Audio", "key": "C", "keep": "x"})
    assert changes == [
        {"key": "bpm", "old": "120", "new": None, "change": "removed"},
        {"key": "key", "old": None, "new": "C", "change": "added"},
        {"key": "vendor", "old": "Acme", "new": "Acme Audio", "change": "changed"},
    ]


def test_preview_shows_before_after_and_writes_nothing(tmp_path):
    target = _clip(tmp_path, tags={"vendor": "Acme", "bpm": "120"})
    res = propagate_tags([str(target)], {"vendor": "Acme Audio"}, remove=["bpm"], dry_run=True)
    row = res["results"][0]
    assert res["changed"] == 1 and res["applied"] == 0
    assert row["before"] == {"vendor": "Acme", "bpm": "120"}
    assert row["after"] == {"vendor": "Acme Audio"}
    assert [c["change"] for c in row["changes"]] == ["removed", "changed"]
    assert _sidecar(target) == {"vendor": "Acme", "bpm": "120"}


def test_live_run_skips_files_that_would_not_change(tmp_path):
    same = _clip(tmp_path, "same.wav", tags={"vendor": "Acme"})
    other = _clip(tmp_path, "other.wav")
    res = propagate_tags([str(same), str(other)], {"vendor": "Acme"}, dry_run=False)
    assert res["applied"] == 1 and res["changed"] == 1
    assert res["results"][0]["unchanged"] is True
    assert _sidecar(other) == {"vendor": "Acme"}


def test_api_write_then_restore_puts_old_tags_back(client, monkeypatch, tmp_path):
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path])
    target = _clip(tmp_path, tags={"vendor": "Acme"})
    body = {"paths": [str(target)], "tags": {"pack": "Drums"}, "remove": ["vendor"], "dry_run": False, "confirm_live": True}
    done = client.post("/api/tools/tag-propagate", json=body)
    assert done.status_code == 200, done.text
    previous = done.json()["results"][0]["before"]
    assert _sidecar(target) == {"pack": "Drums"}

    refused = client.post("/api/tools/tag-restore", json={"items": [{"path": str(target), "tags": previous}]})
    assert refused.status_code == 400
    restored = client.post("/api/tools/tag-restore", json={"items": [{"path": str(target), "tags": previous}], "confirm_live": True})
    assert restored.status_code == 200 and restored.json()["restored"] == 1
    assert _sidecar(target) == {"vendor": "Acme"}


def test_api_refuses_a_bad_remove_list(client, monkeypatch, tmp_path):
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path])
    target = _clip(tmp_path)
    res = client.post("/api/tools/tag-propagate", json={"paths": [str(target)], "tags": {}, "remove": "vendor"})
    assert res.status_code == 400
