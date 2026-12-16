"""Dense retrieval with all-MiniLM-L6-v2. Document vectors are cached on disk, keyed by
a hash of the model and every doc's key and text, so they are only recomputed when the
corpus changes."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Callable

import numpy as np

from ..corpus import DATA, SearchDoc

MODEL = "sentence-transformers/all-MiniLM-L6-v2"
Encoder = Callable[[list[str]], np.ndarray]


def doc_text(d: SearchDoc) -> str:
    f = d.fields
    parts = [f.get("name", ""), f.get("genre", ""), f.get("craft", ""), f.get("category", ""), d.type,
             f.get("location", ""), f.get("bio", ""), f.get("notes", "")]
    return ". ".join(p for p in parts if p)


def sentence_transformer(model: str = MODEL) -> Encoder:
    # Keep the downloaded model inside the repo's (gitignored) models/ unless HF_HOME says otherwise.
    os.environ.setdefault("HF_HOME", str(Path(__file__).resolve().parents[2] / "models" / "hf"))
    from sentence_transformers import SentenceTransformer

    st = SentenceTransformer(model, device="cpu")
    return lambda texts: st.encode(texts, batch_size=128, normalize_embeddings=True, convert_to_numpy=True,
                                   show_progress_bar=len(texts) > 1000)


class EmbeddingIndex:
    def __init__(self, docs: list[SearchDoc], encoder: Encoder | None = None, cache_dir: Path | None = DATA / "cache",
                 model: str = MODEL):
        self.docs = docs
        self.types = np.array([d.type for d in docs])
        self.encoder = encoder or sentence_transformer(model)
        texts = [doc_text(d) for d in docs]
        h = hashlib.sha256(model.encode())
        for d, t in zip(docs, texts):
            h.update(f"{d.key}\t{t}\n".encode("utf8"))
        path = Path(cache_dir) / f"emb-{h.hexdigest()[:16]}.npy" if cache_dir else None
        if path and path.exists():
            self.vectors = np.load(path)
        else:
            self.vectors = np.asarray(self.encoder(texts), dtype=np.float32)
            if path:
                path.parent.mkdir(parents=True, exist_ok=True)
                np.save(path, self.vectors)

    def encode_query(self, query: str) -> np.ndarray:
        return np.asarray(self.encoder([query]), dtype=np.float32)[0]

    def scores(self, query: str) -> np.ndarray:
        return self.vectors @ self.encode_query(query)

    def search(self, query: str, k: int = 50, types: set[str] | None = None) -> list[tuple[int, float]]:
        s = self.scores(query)
        if types:
            s = np.where(np.isin(self.types, list(types)), s, -np.inf)
        top = np.argsort(-s, kind="stable")[:k]
        return [(int(i), float(s[i])) for i in top if np.isfinite(s[i])]
