from datetime import datetime, timezone

import numpy as np
import pytest

from backline_rank import text
from backline_rank.corpus import build_docs
from backline_rank.retrieval.bm25f import BM25F
from backline_rank.retrieval.candidates import candidates
from backline_rank.retrieval.embed import EmbeddingIndex
from backline_rank.retrieval.trigram import TrigramIndex, pg_trigrams

NOW = datetime(2026, 11, 9, 18, tzinfo=timezone.utc)
GENRES = [{"slug": "rock", "name": "Rock"}, {"slug": "shoegaze", "name": "Shoegaze", "parent": "rock"},
          {"slug": "hip-hop", "name": "Hip-Hop", "aliases": ["rap"]}]
CITIES = [{"key": "houston", "name": "Houston", "state": "TX", "lat": 29.76, "lng": -95.37},
          {"key": "austin", "name": "Austin", "state": "TX", "lat": 30.27, "lng": -97.74}]
ENTITIES = [
    {"kind": "USER", "id": "u1", "name": "Willa Duarte", "username": "willaduarte", "city": "houston", "role": "worker",
     "crafts": ["SOUND_ENGINEER"], "bio": "Mixing live rooms since 2015."},
    {"kind": "BAND", "id": "b1", "name": "Mohawk Ghost", "city": "houston", "genres": ["shoegaze"], "popularity": 9.0,
     "bio": "Loud dreamy guitars."},
    {"kind": "BAND", "id": "b2", "name": "Rap Kitchen", "city": "austin", "genres": ["hip-hop"], "popularity": 1.0,
     "bio": "Bars over breakbeats."},
    {"kind": "VENUE", "id": "v1", "name": "Ember Tavern", "city": "houston", "capacity": 160, "bio": "Bar with a stage."},
    {"kind": "SHOW", "id": "s1", "city": "houston", "date": "2026-11-28T00:30:00.000Z", "status": "CONFIRMED",
     "lineup": [{"id": "b1", "name": "Mohawk Ghost"}], "venue": {"id": "v1", "name": "Ember Tavern"}, "notes": "All ages."},
    {"kind": "SHOW", "id": "s_past", "city": "houston", "date": "2026-10-01T00:30:00.000Z", "status": "CONFIRMED",
     "lineup": [{"id": "b1", "name": "Mohawk Ghost"}], "venue": {"id": "v1", "name": "Ember Tavern"}, "notes": "x"},
    {"kind": "LISTING", "id": "l1", "city": "austin", "category": "Amp", "listingKind": "RENT", "price": 40,
     "status": "ACTIVE", "lat": 30.2, "lng": -97.7, "title": "Ampeg bass amp", "description": "Weekend rentals only."},
    {"kind": "LISTING", "id": "l_closed", "city": "austin", "category": "Amp", "listingKind": "SALE", "price": 40,
     "status": "CLOSED", "lat": 30.2, "lng": -97.7, "title": "Old amp", "description": "Gone."},
    {"kind": "POST", "id": "p1", "owner": {"type": "BAND", "id": "b1"}, "city": "houston", "caption": "hi"},
]


@pytest.fixture(scope="module")
def docs():
    return build_docs(ENTITIES, GENRES, CITIES, NOW)


def test_tokenize_folds_case_accents_apostrophes_and_plurals():
    assert text.tokenize("Young's Café BANDS, amps & bass") == ["young", "cafe", "band", "amp", "bass"]
    assert text.tokenize("hip-hop") == ["hip", "hop"]


def test_corpus_applies_api_visibility_and_skips_posts(docs):
    keys = {d.key for d in docs}
    assert keys == {"user:u1", "band:b1", "band:b2", "venue:v1", "show:s1", "listing:l1"}


def test_corpus_fields_carry_genres_crafts_location_and_never_latent_popularity(docs):
    by = {d.key: d for d in docs}
    band = by["band:b1"]
    assert "Shoegaze" in band.fields["genre"] and "Rock" in band.fields["genre"]  # parent genre included
    assert "Houston" in band.fields["location"] and "Texas" in band.fields["location"]
    assert "rap" in by["band:b2"].fields["genre"]
    assert "sound engineer" in by["user:u1"].fields["craft"]
    assert by["show:s1"].fields["genre"] == band.fields["genre"]
    assert by["show:s1"].names == ("Mohawk Ghost", "Ember Tavern")
    assert by["user:u1"].names == ("Willa Duarte", "willaduarte")
    assert by["listing:l1"].lat == 30.2 and by["band:b1"].lat == 29.76  # city centroid fallback
    assert all("popularity" not in d.meta for d in docs)


def test_bm25f_prefers_name_matches_and_filters_types(docs):
    bm = BM25F(docs)
    top = [docs[i].key for i, _ in bm.search("mohawk ghost", k=3)]
    assert top[0] == "band:b1" and "show:s1" in top
    assert [docs[i].key for i, _ in bm.search("mohawk ghost", k=3, types={"show"})] == ["show:s1"]
    assert docs[bm.search("bass amp for rent")[0][0]].key == "listing:l1"
    assert docs[bm.search("shoegaze bands houston")[0][0]].key == "band:b1"
    assert bm.search("zzzz") == []


def test_bm25f_field_weights_change_the_ranking(docs):
    # Fields left out of `weights` count zero, so a name-only term stops matching.
    assert BM25F(docs, weights={"name": 0.0, "genre": 1.0}).search("kitchen") == []


def test_bm25f_field_scores_are_per_field(docs):
    bm = BM25F(docs)
    idx = [d.key for d in docs].index("band:b1")
    fs = bm.field_scores("mohawk shoegaze", [idx])
    assert fs["name"][0] > 0 and fs["genre"][0] > 0 and fs["bio"][0] == 0


def test_pg_trigrams_match_postgres_show_trgm():
    # SELECT show_trgm('Cat'): {"  c"," ca","at ","cat"}
    assert pg_trigrams("Cat") == {"  c", " ca", "cat", "at "}
    assert pg_trigrams("a-b") == {"  a", " a ", "  b", " b "}


def test_trigram_index_tolerates_typos(docs):
    tri = TrigramIndex(docs)
    hits = tri.search("mohwak", k=5)
    assert docs[hits[0][0]].key in {"band:b1", "show:s1"} and hits[0][1] > 0.2
    assert tri.search("qqqqq") == []


class FakeEncoder:
    """Bag-of-letters vectors: deterministic and good enough to check the plumbing."""

    def __call__(self, texts):
        out = np.zeros((len(texts), 26), dtype=np.float32)
        for i, t in enumerate(texts):
            for ch in t.lower():
                if "a" <= ch <= "z":
                    out[i, ord(ch) - 97] += 1
        return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def test_embedding_index_caches_by_doc_keys(docs, tmp_path):
    enc = FakeEncoder()
    idx = EmbeddingIndex(docs, encoder=enc, cache_dir=tmp_path)
    assert idx.search("ampeg bass amp rentals", k=1)[0][0] == [d.key for d in docs].index("listing:l1")
    calls = []
    EmbeddingIndex(docs, encoder=lambda t: calls.append(t) or enc(t), cache_dir=tmp_path)
    assert len(calls) == 0  # doc vectors came from the cache
    EmbeddingIndex(docs[:3], encoder=lambda t: calls.append(t) or enc(t), cache_dir=tmp_path)
    assert len(calls) == 1  # different corpus -> re-encode


def test_candidates_union_records_each_source_rank(docs):
    bm, tri = BM25F(docs), TrigramIndex(docs)
    cands = candidates("mohwak ghost", bm, tri, None, k_bm25=100, k_trigram=50)
    by = {docs[c.doc].key: c for c in cands}
    assert by["band:b1"].ranks["bm25f"] == 1 and "trigram" in by["band:b1"].ranks
    assert len({c.doc for c in cands}) == len(cands)
