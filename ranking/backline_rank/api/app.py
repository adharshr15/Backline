"""Backline ranking service. Returns ranked (type, id, score) only; the Express backend
authenticates, authorizes, re-checks visibility and hydrates. Bind it to localhost.

    uvicorn backline_rank.api.app:create_default --factory --port 8700
    RANKING_EMBED=0 ...   # skip MiniLM (faster start; semantic features become missing)

Endpoints
    GET  /health
    POST /search  {q, viewer?, types?, city?, state?, limit, offset} -> {results, total, counts, model}
    POST /feed    {viewer, pool, expand, limit}                      -> {results, model}
    POST /reload  rebuild the feed snapshot at the corpus time (dev)
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from backline_rank.serving import FeedRanker, SearchRanker

ROOT = Path(__file__).resolve().parents[2]
PROFILE = Literal["user", "band", "venue"]
DOC_TYPE = Literal["user", "band", "venue", "show", "listing"]
KEY_PATTERN = r"^(post|show):[A-Za-z0-9_-]{1,64}$"


class Viewer(BaseModel):
    type: PROFILE
    id: str = Field(min_length=1, max_length=64)
    city: str | None = Field(default=None, max_length=80)


class SearchRequest(BaseModel):
    q: str = Field(max_length=200)
    viewer: Viewer | None = None
    types: list[DOC_TYPE] | None = Field(default=None, max_length=5)
    city: str | None = Field(default=None, max_length=80)
    state: str | None = Field(default=None, max_length=40)
    limit: int = Field(default=20, ge=1, le=100)
    offset: int = Field(default=0, ge=0, le=1000)


class FeedRequest(BaseModel):
    viewer: Viewer
    pool: list[str] = Field(default_factory=list, max_length=1000)
    expand: bool = True
    limit: int | None = Field(default=None, ge=1, le=1000)


def create_app(search: SearchRanker | None, feed: FeedRanker | None, info: dict | None = None) -> FastAPI:
    app = FastAPI(title="Backline ranking", docs_url=None, redoc_url=None)
    info = info or {}

    @app.get("/health")
    def health():
        return {"ok": True, "search": search is not None, "feed": feed is not None, **info}

    @app.post("/search")
    def do_search(req: SearchRequest):
        if search is None:
            raise HTTPException(503, "search model not loaded")
        hits, total, counts = search.search(req.q, req.viewer.model_dump() if req.viewer else None,
                                    set(req.types) if req.types else None, req.city, req.state, req.limit,
                                    req.offset)
        return {"results": [h.__dict__ for h in hits], "total": total, "counts": counts,
                "model": info.get("search_model")}

    @app.post("/feed")
    def do_feed(req: FeedRequest):
        if feed is None:
            raise HTTPException(503, "feed model not loaded")
        bad = [k for k in req.pool if not re.match(KEY_PATTERN, k)]
        if bad:
            raise HTTPException(422, "pool keys must look like post:<id> or show:<id>")
        hits = feed.rank(f"{req.viewer.type}:{req.viewer.id}", req.pool, req.expand, req.limit)
        return {"results": [h.__dict__ for h in hits], "model": info.get("feed_model")}

    @app.post("/reload")
    def reload():
        if feed is None:
            raise HTTPException(503, "feed model not loaded")
        feed.reload(feed.world.now)
        return {"ok": True, "asOf": feed.state.as_of.isoformat()}

    return app


def load_rankers(data_dir: Path = ROOT / "data", models_dir: Path = ROOT / "models",
                 embed: bool = True) -> tuple[SearchRanker | None, FeedRanker | None, dict]:
    import lightgbm as lgb

    from backline_rank.corpus import load_corpus, load_jsonl
    from backline_rank.features import Featurizer
    from backline_rank.feed.world import World
    from backline_rank.retrieval.embed import EmbeddingIndex
    from backline_rank.signals import Signals
    from backline_rank.systems import Systems

    info: dict = {}
    search = feed = None
    manifest = json.loads((data_dir / "manifest.json").read_text(encoding="utf8"))
    now = datetime.fromisoformat(manifest["now"].replace("Z", "+00:00"))
    if (models_dir / "search_lambdamart.txt").exists():
        meta = json.loads((models_dir / "search_model.json").read_text(encoding="utf8"))
        docs = load_corpus(data_dir)
        systems = Systems(docs, EmbeddingIndex(docs) if embed else None)
        featurizer = Featurizer(docs, systems.bm25f, systems.trigram, systems.embed,
                                Signals(load_jsonl(data_dir / "interactions.jsonl"), now),
                                json.loads((data_dir / "cities.json").read_text(encoding="utf8")), now)
        search = SearchRanker(systems, featurizer, lgb.Booster(model_file=str(models_dir / "search_lambdamart.txt")),
                              meta["features"])
        info["search_model"] = "lambdamart"
    if (models_dir / "feed_lgbm.txt").exists():
        meta = json.loads((models_dir / "feed_model.json").read_text(encoding="utf8"))
        feed = FeedRanker(World.load(data_dir), lgb.Booster(model_file=str(models_dir / "feed_lgbm.txt")),
                          meta["features"])
        info["feed_model"] = "lgbm_binary"
    info["asOf"] = now.isoformat()
    return search, feed, info


def create_default() -> FastAPI:
    search, feed, info = load_rankers(embed=os.environ.get("RANKING_EMBED", "1") != "0")
    return create_app(search, feed, info)
