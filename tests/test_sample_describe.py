"""Search by description and descriptor tags for the sample finder."""

from __future__ import annotations

import pytest

from audiotheca import sample_similarity
from test_review_features_rest_2026_11_28 import _library, stores  # noqa: F401 - fixture


def test_parse_description_maps_synonyms_and_keeps_other_words():
    known, other = sample_similarity.parse_description("Warm, plucky one-shot KICK")
    assert known == ["dark", "decaying", "one-shot"]
    assert other == ["kick"]


def test_describe_ranks_by_descriptor_words(stores, tmp_path):  # noqa: F811
    lib = tmp_path / "lib"
    _library(lib)
    sample_similarity.index_samples([str(lib)])

    noisy = sample_similarity.search_description("noisy short", limit=3)
    assert [r["name"][:3] for r in noisy["results"]] == ["hat", "hat", "hat"]
    assert noisy["words"] == ["noisy", "short"] and noisy["method"] == "descriptors"

    long_tonal = sample_similarity.search_description("long tonal", limit=3)
    assert [r["name"][:3] for r in long_tonal["results"]] == ["pad", "pad", "pad"]
    assert "long" in long_tonal["results"][0]["tags"]

    # Other words filter by path; "under" limits to a folder.
    only_kicks = sample_similarity.search_description("kick", limit=10)
    assert sorted(r["name"] for r in only_kicks["results"]) == ["kick0.wav", "kick1.wav", "kick2.wav"]
    assert sample_similarity.search_description("long", under=str(lib / "hats"))["results"] == []

    tags = sample_similarity.describe(str(lib / "hats" / "hat0.wav"))["tags"]
    assert "noisy" in tags and "long" not in tags


def test_describe_uses_text_embedding_from_the_index_extension(stores, tmp_path, monkeypatch):  # noqa: F811
    lib = tmp_path / "lib"
    _library(lib)
    monkeypatch.setattr(sample_similarity, "_embedders",
                        lambda: [("fake", lambda p: [1.0, 0.0] if "pad" in p else [0.0, 1.0])])
    sample_similarity.index_samples([str(lib)])
    monkeypatch.setattr(sample_similarity, "_text_embedder",
                        lambda name: (lambda text: [1.0, 0.0]) if name == "fake" else None)
    found = sample_similarity.search_description("lush evolving texture", limit=3)
    assert found["method"] == "embedding (fake)"
    assert [r["name"][:3] for r in found["results"]] == ["pad", "pad", "pad"]


def test_api_describe_and_tags(stores, client, tmp_path, monkeypatch):  # noqa: F811
    lib = tmp_path / "lib"
    _library(lib)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    sample_similarity.index_samples([str(lib)])
    body = client.get("/api/samples/similarity/describe", params={"q": "noisy", "limit": 2}).json()
    assert [r["name"][:3] for r in body["results"]] == ["hat", "hat"]
    assert client.get("/api/samples/similarity/describe",
                      params={"q": "noisy", "under": str(tmp_path / "elsewhere")}).status_code in (400, 403)
    tags = client.get("/api/samples/similarity/tags", params={"path": str(lib / "pads" / "pad0.wav")}).json()
    assert "long" in tags["tags"]


@pytest.mark.parametrize("word", sorted(sample_similarity.DESCRIPTORS))
def test_every_descriptor_uses_known_features(word):
    assert set(sample_similarity.DESCRIPTORS[word]) <= set(sample_similarity._F)


def test_sound_map_places_families_together(stores, tmp_path):  # noqa: F811
    import math

    lib = tmp_path / "lib"
    _library(lib)
    sample_similarity.index_samples([str(lib)])
    result = sample_similarity.sound_map()
    assert result["total"] == 9 and len(result["points"]) == 9
    assert all(-1.0 <= p["x"] <= 1.0 and -1.0 <= p["y"] <= 1.0 for p in result["points"])
    by_family: dict[str, list[tuple[float, float]]] = {}
    for p in result["points"]:
        by_family.setdefault(p["name"][:3], []).append((p["x"], p["y"]))
    centres = {k: (sum(x for x, _ in v) / 3, sum(y for _, y in v) / 3) for k, v in by_family.items()}
    spread = max(math.dist(pt, centres[k]) for k, v in by_family.items() for pt in v)
    gap = min(math.dist(centres[a], centres[b]) for a in centres for b in centres if a < b)
    assert spread < gap, (spread, gap)
    # Each family lands in one cluster, and clusters carry descriptor words.
    for fam in by_family:
        assert len({p["cluster"] for p in result["points"] if p["name"].startswith(fam)}) == 1
    assert sum(c["size"] for c in result["clusters"]) == 9 and any(c["tags"] for c in result["clusters"])
    # Same input, same map; "under" narrows it; limit samples it.
    assert sample_similarity.sound_map() == result
    assert sample_similarity.sound_map(under=str(lib / "pads"))["total"] == 3
    assert len(sample_similarity.sound_map(limit=4)["points"]) == 4


def test_sound_map_empty_and_api(stores, client, tmp_path, monkeypatch):  # noqa: F811
    assert sample_similarity.sound_map()["points"] == []
    lib = tmp_path / "lib"
    _library(lib)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    sample_similarity.index_samples([str(lib)])
    body = client.get("/api/samples/similarity/map", params={"under": str(lib / "kicks")}).json()
    assert body["total"] == 3
    assert client.get("/api/samples/similarity/map",
                      params={"under": str(tmp_path / "elsewhere")}).status_code in (400, 403)
