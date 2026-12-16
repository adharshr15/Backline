"""Text normalization shared by every retriever, feature and query generator."""
from __future__ import annotations

import re
import unicodedata

_WORD = re.compile(r"[a-z0-9]+")


def fold(s: str) -> str:
    """Lowercase, strip accents and apostrophes ("Young's Café" -> "youngs cafe")."""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return s.lower().replace("'", "").replace("’", "")


def stem(tok: str) -> str:
    """Plural-only stemmer: "bands" -> "band", "amps" -> "amp"; leaves "bass", "gas", "ss"."""
    if len(tok) > 3 and tok.endswith("s") and not tok.endswith(("ss", "us", "is")):
        return tok[:-1]
    return tok


def words(s: str) -> list[str]:
    return _WORD.findall(fold(s))


def tokenize(s: str) -> list[str]:
    return [stem(w) for w in words(s)]
