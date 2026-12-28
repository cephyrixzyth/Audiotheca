"""Ratings, colour labels, favourites, tags, collections and saved searches on library items."""

from __future__ import annotations

import pytest

from api import library_marks, security


@pytest.fixture(autouse=True)
def library(monkeypatch, tmp_path):
    root = tmp_path / "library"
    (root / "Drums").mkdir(parents=True)
    (root / "Pads").mkdir()
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_MARKS_DB", str(tmp_path / "marks.sqlite3"))
    return root


def test_mark_lookup_and_undo(client, library):
    res = client.patch("/api/library/marks", json={"paths": [str(library / "Drums/kick.wav"), str(library / "Drums/snare.wav")], "rating": 4, "favorite": True, "add_tags": ["Punchy", "punchy ", "dry"]})
    assert res.status_code == 200, res.text
    body = res.json()
    assert [m["rating"] for m in body["before"]] == [0, 0]
    assert body["after"][0]["tags"] == ["punchy", "dry"]
    marks = client.post("/api/library/marks/lookup", json={"paths": [str(library / "Drums/kick.wav"), str(library / "Pads/warm pad.wav")]}).json()["marks"]
    assert set(marks) == {str(library / "Drums/kick.wav")}
    assert marks[str(library / "Drums/kick.wav")]["favorite"] is True and marks[str(library / "Drums/kick.wav")]["rating"] == 4
    # Undo restores the previous (empty) marks, which removes them.
    assert client.put("/api/library/marks/restore", json={"marks": body["before"]}).status_code == 200
    assert client.post("/api/library/marks/lookup", json={"paths": [str(library / "Drums/kick.wav"), str(library / "Drums/snare.wav")]}).json()["marks"] == {}


def test_mark_validation(client, library):
    assert client.patch("/api/library/marks", json={"paths": [str(library / "Drums/kick.wav")], "rating": 9}).status_code == 400
    assert client.patch("/api/library/marks", json={"paths": [str(library / "Drums/kick.wav")], "color": "teal"}).status_code == 400
    assert client.patch("/api/library/marks", json={"paths": [str(library / "Drums/kick.wav")]}).status_code == 400
    assert client.patch("/api/library/marks", json={"paths": ["/etc/passwd"], "rating": 1}).status_code == 403


def test_find_marked_filters(client, library):
    client.patch("/api/library/marks", json={"paths": [str(library / "Drums/kick.wav")], "rating": 5, "color": "red", "add_tags": ["kick"]})
    client.patch("/api/library/marks", json={"paths": [str(library / "Pads/warm pad.wav")], "rating": 2, "favorite": True})
    names = lambda q: [i["name"] for i in client.get("/api/library/marked", params=q).json()["items"]]  # noqa: E731
    assert names({"min_rating": 4}) == ["kick.wav"]
    assert names({"favorite": "true"}) == ["warm pad.wav"]
    assert names({"color": "red"}) == ["kick.wav"]
    assert names({"tag": "KICK"}) == ["kick.wav"]
    assert names({"under": str(library / "Pads")}) == ["warm pad.wav"]
    tags = client.get("/api/library/tags").json()
    assert tags["tags"] == [{"tag": "kick", "count": 1}] and "red" in tags["colors"]


def test_collections_lifecycle(client, library):
    made = client.post("/api/library/collections", json={"name": "Trailer hits", "paths": [str(library / "Drums/kick.wav")]}).json()
    assert made["count"] == 1
    assert client.post("/api/library/collections", json={"name": "trailer HITS"}).status_code == 409
    cid = made["id"]
    added = client.post(f"/api/library/collections/{cid}/items", json={"paths": [str(library / "Drums/kick.wav"), str(library / "Drums/snare.wav")]}).json()
    assert added["added"] == 1 and added["count"] == 2
    items = client.get(f"/api/library/collections/{cid}/items").json()["items"]
    assert {i["name"] for i in items} == {"kick.wav", "snare.wav"}
    member = client.post("/api/library/marks/lookup", json={"paths": [str(library / "Drums/snare.wav"), str(library / "Pads/warm pad.wav")]}).json()["collections"]
    assert member == {str(library / "Drums/snare.wav"): [cid]}
    renamed = client.patch(f"/api/library/collections/{cid}", json={"name": "Hits", "color": "blue"}).json()
    assert renamed["name"] == "Hits" and renamed["color"] == "blue"
    removed = client.post(f"/api/library/collections/{cid}/items/remove", json={"paths": [str(library / "Drums/kick.wav")]}).json()
    assert removed["removed"] == 1 and removed["count"] == 1
    gone = client.delete(f"/api/library/collections/{cid}").json()
    assert [p.endswith("snare.wav") for p in gone["paths"]] == [True]
    assert client.get("/api/library/collections").json()["collections"] == []
    assert client.get(f"/api/library/collections/{cid}/items").status_code == 404


def test_saved_searches(client):
    saved = client.post("/api/library/searches", json={"name": "Dry kicks", "query": {"q": "kick", "kind": "audio"}, "pinned": True}).json()
    assert saved["query"] == {"q": "kick", "kind": "audio"} and saved["pinned"] is True
    again = client.post("/api/library/searches", json={"name": "dry kicks", "query": {"q": "kick 2"}}).json()
    assert again["id"] == saved["id"]
    assert len(client.get("/api/library/searches").json()["searches"]) == 1
    assert client.post("/api/library/searches", json={"name": "x", "query": "nope"}).status_code == 400
    assert client.delete(f"/api/library/searches/{saved['id']}").json() == {"ok": True}
    assert client.delete(f"/api/library/searches/{saved['id']}").status_code == 404


def test_dashboard_pins(client):
    first = client.post("/api/library/pins", json={"name": "High dupes", "route": "/review/duplicates?confidence=HIGH"})
    assert first.status_code == 200, first.text
    second = client.post("/api/library/pins", json={"name": "Kicks", "route": "/library?search=abc"}).json()
    # Pinning the same location again renames it rather than adding a copy.
    again = client.post("/api/library/pins", json={"name": "Sure dupes", "route": "/review/duplicates?confidence=HIGH"}).json()
    assert again["id"] == first.json()["id"]
    pins = client.get("/api/library/pins").json()["pins"]
    assert [p["name"] for p in pins] == ["Sure dupes", "Kicks"]

    moved = client.post(f"/api/library/pins/{second['id']}/move", json={"delta": -1}).json()["pins"]
    assert [p["name"] for p in moved] == ["Kicks", "Sure dupes"]
    assert client.delete(f"/api/library/pins/{second['id']}").status_code == 200
    assert client.delete(f"/api/library/pins/{second['id']}").status_code == 404
    assert [p["name"] for p in client.get("/api/library/pins").json()["pins"]] == ["Sure dupes"]


def test_dashboard_pins_only_take_in_app_locations(client):
    for route in ["https://example.com", "//example.com/x", "javascript:alert(1)", "", "/a\nb"]:
        assert client.post("/api/library/pins", json={"name": "x", "route": route}).status_code == 400, route
    assert client.post("/api/library/pins", json={"name": "", "route": "/library"}).status_code == 400


def test_page_and_folder_boundaries(client, library):
    root = library / "Pads"

    def add(paths, tag):
        response = client.patch("/api/library/marks", json={"paths": paths, "add_tags": [tag]})
        assert response.status_code == 200, response.text

    add([str(root / "old.wav"), str(library / "Pads Extra/other.wav")], "rare")
    add([str(root / f"{i}.wav") for i in range(501)], "common")
    page = client.get("/api/library/marked", params={"under": str(root), "tag": "rare"}).json()
    assert page["total"] == 1 and page["items"][0]["name"] == "old.wav"
    page = client.get("/api/library/marked", params={"under": str(root)}).json()
    assert page["total"] == 502 and page["next_offset"] == 500
    last = client.get("/api/library/marked", params={"under": str(root), "offset": 500}).json()
    assert last["next_offset"] is None and len(last["items"]) == 2
    assert len({r["path"] for r in page["items"] + last["items"]}) == 502
    library_marks.update_marks("mixed", [r"D:\Test%_\Pads/a.wav", r"D:\Test%_\Pads Extra/b.wav"], {"favorite": True})
    assert len(library_marks.find_marked("mixed", under="D:/Test%_/Pads/")) == 1
