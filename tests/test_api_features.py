from __future__ import annotations

import pytest

import gen_archive_delete_candidates as candidates
from api import decisions, report_loader
from audiotheca import archive_feedback

STAMP = "20260611_0208"


@pytest.fixture
def archive_reports(tmp_path, monkeypatch):
    monkeypatch.setattr(report_loader, "REPORT_DIR", tmp_path)
    monkeypatch.setattr(archive_feedback, "GLOBAL_PATH", tmp_path / "feedback.json")
    folder = tmp_path / "Sample pack"
    folder.mkdir()
    parts = [tmp_path / f"Sample pack.part{i:02}.rar" for i in range(1, 13)]
    for part in parts:
        part.write_bytes(b"x" * 131072)
    other = tmp_path / "unmatched.zip"
    other.touch()
    peek = tmp_path / f"Archive_Peek_{STAMP}.csv"
    candidates.write_plan_csv(peek, [
        {"archive_path": str(parts[0]), "archive_name": parts[0].name,
         "extracted_folder": str(folder), "verdict": "MATCHES_EXTRACTED_FOLDER"},
        {"archive_path": str(other), "archive_name": other.name, "extracted_folder": "", "verdict": "PEEK_ONLY"},
    ])
    candidates.write_plan_csv(tmp_path / f"Archive_Delete_Candidates_{STAMP}.csv", candidates.load_matches(peek))
    return parts


def test_archive_peek_loader(archive_reports):
    items, total = report_loader.load_archive_peek(STAMP, verdict="MATCHES_EXTRACTED_FOLDER")
    assert total == len(items) == 1
    assert items[0].archive_path == str(archive_reports[0])
    for item in items:
        assert item.verdict == "MATCHES_EXTRACTED_FOLDER"


def test_archive_delete_candidates(archive_reports):
    rows = report_loader.load_archive_delete_candidates(STAMP)
    assert len(rows) == 12
    assert [row.archive_path for row in rows] == [str(part) for part in archive_reports]
    assert all(row.multipart_group == "sample pack" for row in rows)


def test_decisions_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path)
    plan = decisions.build_plan_from_decisions(STAMP, {})
    path = decisions.save_plan(plan)
    assert path.is_file()
    loaded = decisions.load_plan(STAMP)
    assert loaded is not None
    assert loaded.stamp == STAMP


def test_archive_peek_endpoint(client, archive_reports):
    res = client.get(f"/api/runs/{STAMP}/archive-peek?verdict=MATCHES_EXTRACTED_FOLDER")
    assert res.status_code == 200
    data = res.json()
    assert data["total"] == 1
    assert data["delete_candidate_files"] == len(archive_reports)
    assert data["delete_candidate_mb"] == 1.2


def test_decisions_endpoint(client, tmp_path, monkeypatch):
    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path)
    res = client.get(f"/api/runs/{STAMP}/decisions")
    assert res.status_code == 200
    assert res.json()["saved"] is False

    save = client.post(
        f"/api/runs/{STAMP}/decisions",
        json={"decisions": {}},
    )
    assert save.status_code == 200


def test_jobs_list(client):
    res = client.get("/api/jobs")
    assert res.status_code == 200
    assert isinstance(res.json(), list)


def test_duplicate_reject_and_manual(client, tmp_path, monkeypatch):
    from audiotheca import duplicate_feedback as df
    from api import security

    lib = tmp_path / "lib"
    path_a = lib / "a" / "Missed"
    path_b = lib / "b" / "Missed"
    path_a.mkdir(parents=True)
    path_b.mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [lib])

    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path / "decisions")
    monkeypatch.setattr(df, "FEEDBACK_DIR", tmp_path / "feedback")
    monkeypatch.setattr(df, "GLOBAL_FEEDBACK_PATH", tmp_path / "feedback" / "duplicate_feedback.json")

    reject = client.post(
        f"/api/runs/{STAMP}/duplicates/reject",
        json={
            "dedup_key": "test|product",
            "paths": [str(path_a.parent / "P"), str(path_b.parent / "P")],
            "reason": "bad_match",
            "note": "not dupes",
        },
    )
    assert reject.status_code == 200

    manual = client.post(
        f"/api/runs/{STAMP}/duplicates/manual",
        json={
            "path_a": str(path_a),
            "path_b": str(path_b),
            "note": "same files",
        },
    )
    assert manual.status_code == 200

    state = client.get(f"/api/runs/{STAMP}/decisions").json()
    assert len(state["rejections"]) == 1
    assert len(state["manual_findings"]) == 1


def test_duplicate_execute_requires_plan(client, tmp_path, monkeypatch):
    monkeypatch.setattr(decisions, "DECISIONS_DIR", tmp_path / "decisions")
    res = client.post(f"/api/runs/{STAMP}/duplicates/execute", json={"dry_run": True})
    assert res.status_code == 200
    assert res.json()["ok"] is False
