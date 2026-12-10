"""Duplicate review warns about copies that indexed DAW projects still use."""

from __future__ import annotations

import gzip
from pathlib import Path

import pytest

from api import decisions
from api.duplicate_execute import stage_approved_duplicates
from audiotheca import daw_projects

ALS = """<?xml version="1.0" encoding="UTF-8"?>
<Ableton><LiveSet><Tracks><AudioTrack><DeviceChain>
<SampleRef><FileRef><Path Value="{kick}"/></FileRef></SampleRef>
<SampleRef><FileRef><Name Value="vox.wav"/>
  <RelativePathElement Dir="Samples"/><RelativePathElement Dir="Recorded"/></FileRef></SampleRef>
</DeviceChain></AudioTrack></Tracks></LiveSet></Ableton>"""

RPP = """<REAPER_PROJECT 0.1 "7.0"
  <TRACK
    <ITEM
      <SOURCE WAVE
        FILE "{snare}"
      >
    >
    <ITEM
      <SOURCE WAVE
        FILE "../Shared/Loops/loop.wav"
      >
    >
  >
>"""


@pytest.fixture
def index(tmp_path, monkeypatch):
    monkeypatch.setattr(daw_projects, "INDEX_PATH", tmp_path / "daw_project_index.json")
    library = tmp_path / "library"
    packs = library / "Packs"
    projects = tmp_path / "projects"
    (projects / "Song A Project").mkdir(parents=True)
    (projects / "Song B").mkdir(parents=True)
    kick = packs / "Drums A" / "Kicks" / "kick01.wav"
    snare = packs / "Drums B" / "snare02.wav"
    (projects / "Song A Project" / "Song A.als").write_bytes(
        gzip.compress(ALS.format(kick=kick).encode()))
    (projects / "Song B" / "Song B.rpp").write_text(RPP.format(snare=snare))
    daw_projects.index_projects([str(projects)])
    return {"library": library, "packs": packs, "projects": projects, "kick": kick, "snare": snare}


def test_usage_for_paths_matches_files_and_folders(index):
    packs = index["packs"]
    result = daw_projects.usage_for_paths([
        str(index["kick"]),
        str(packs / "Drums A"),
        str(packs),
        str(packs / "Drums C"),
        str(packs / "Drums"),  # a sibling prefix that is not a parent folder
    ])
    usage = result["usage"]
    assert result["indexed"] is True and result["project_count"] == 2
    assert usage[str(index["kick"])] == {"count": 1, "projects": ["Song A"]}
    assert usage[str(packs / "Drums A")]["count"] == 1
    assert usage[str(packs)] == {"count": 2, "projects": ["Song A", "Song B"]}
    assert str(packs / "Drums C") not in usage
    assert str(packs / "Drums") not in usage


def test_usage_resolves_relative_references_against_the_project(index):
    projects = index["projects"]
    recorded = projects / "Song A Project" / "Samples" / "Recorded" / "vox.wav"
    shared = projects / "Shared" / "Loops"
    usage = daw_projects.usage_for_paths([str(recorded), str(shared)])["usage"]
    assert usage[str(recorded)]["projects"] == ["Song A"]
    assert usage[str(shared)]["projects"] == ["Song B"]
    assert [p["name"] for p in daw_projects.projects_using_path(str(shared))] == ["Song B"]


def test_usage_is_case_and_separator_insensitive(index):
    windows_style = str(index["kick"]).upper().replace("/", "\\")
    assert daw_projects.usage_for_paths([windows_style])["usage"][windows_style]["count"] == 1


def test_usage_without_index(tmp_path, monkeypatch):
    monkeypatch.setattr(daw_projects, "INDEX_PATH", tmp_path / "missing.json")
    result = daw_projects.usage_for_paths(["/lib/a.wav"])
    assert result == {"indexed": False, "indexed_at": None, "project_count": 0, "usage": {}}


def test_usage_batch_api(client, index):
    res = client.post("/api/daw-projects/usage-batch", json={"paths": [str(index["packs"])]})
    assert res.status_code == 200
    assert res.json()["usage"][str(index["packs"])]["count"] == 2
    assert client.post("/api/daw-projects/usage-batch", json={"paths": "nope"}).status_code == 400
    assert client.post("/api/daw-projects/usage-batch", json={"paths": ["x"] * 2001}).status_code == 400


def test_duplicate_staging_preview_flags_project_usage(index, tmp_path, monkeypatch):
    library = index["library"]
    keeper = index["packs"] / "Drums A Copy"
    keeper.mkdir(parents=True)
    (keeper / "kick01.wav").write_bytes(b"k")
    index["kick"].parent.mkdir(parents=True)
    index["kick"].write_bytes(b"k")
    discard = index["packs"] / "Drums A"
    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path / "decisions")
    monkeypatch.setattr("api.security.library_roots", lambda: [library])

    row = type("Row", (), {"dedup_key": "drums|a", "keeper_path": str(keeper),
                           "discard_paths": [str(discard)]})()
    row.identities = decisions.approval_identities([str(keeper), str(discard)])

    class Plan:
        stamp = "usage_stamp"
        duplicate_decisions = [row]

    monkeypatch.setattr("api.duplicate_execute.load_plan", lambda _stamp: Plan())
    res = stage_approved_duplicates("usage_stamp", dry_run=True, root=str(library))
    assert res["ok"] is True
    assert res["in_projects"] == 1
    assert res["results"][0]["used_by_projects"] == 1
    assert res["results"][0]["projects"] == ["Song A"]
    assert Path(discard).exists()
