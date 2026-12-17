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
