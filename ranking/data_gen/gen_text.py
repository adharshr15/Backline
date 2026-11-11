"""LLM-written text for the research corpus.

Reads data/entities.jsonl (written by `npm run seed:research -- --export-only`) and
asks Claude for realistic names, bios, show notes and listing text, grounded in each
entity's generated attributes (genres, city, role, gear category...). Results are
appended to data/text_cache.jsonl, keyed by entity id; `npm run seed:research` then
applies them when loading the database. Entities already in the cache are skipped,
so the script is resumable and re-running it costs nothing.

    python -m data_gen.gen_text --estimate               # count requests, no API calls
    python -m data_gen.gen_text --mode sync --limit 20   # quick look at a few per kind
    python -m data_gen.gen_text                          # everything, via Message Batches (50% cheaper)
    python -m data_gen.gen_text --resume                 # collect a batch submitted earlier
    python -m data_gen.gen_text --mode cli               # via Claude Code + claude.ai login, no API key

API modes read credentials from the environment (ANTHROPIC_API_KEY or an `ant auth login`
profile). --mode cli shells out to `claude -p` (found on PATH, in the VS Code extension,
or via CLAUDE_CLI), so it counts against your subscription's usage limits instead.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
ENTITIES = DATA / "entities.jsonl"
CACHE = DATA / "text_cache.jsonl"
BATCH_STATE = DATA / "gen_text_batches.json"

# Bulk, short creative text: the cheap tier is plenty (see plan). Override with --model.
DEFAULT_MODEL = "claude-haiku-5-5"
CHUNK = 25
MAX_TOKENS = 8000

CITY_NAMES = {
    "houston": "Houston, TX", "dallas": "Dallas, TX", "austin": "Austin, TX", "san-antonio": "San Antonio, TX",
    "fort-worth": "Fort Worth, TX", "el-paso": "El Paso, TX", "denton": "Denton, TX",
    "college-station": "College Station, TX", "new-orleans": "New Orleans, LA", "oklahoma-city": "Oklahoma City, OK",
}

SYSTEM = (
    "You write realistic profile text for a synthetic dataset of a local live-music app "
    "(independent bands, venues, fans and music workers in Texas and the US South). "
    "Invent everything: never use the name of a real band, venue, business or person. "
    "Keep the facts you are given (genres, city, role, capacity, gear, lineup) and make "
    "the text vary in tone and length the way real profiles do: some terse, some chatty, "
    "some with slang or emoji, a few with small typos. Return exactly one item per input id."
)


@dataclass(frozen=True)
class Kind:
    """How one entity kind is prompted, and which fields come back."""

    name: str
    fields: tuple[str, ...]
    instructions: str

    def schema(self) -> dict:
        item = {
            "type": "object",
            "properties": {"id": {"type": "string"}, **{f: {"type": "string"} for f in self.fields}},
            "required": ["id", *self.fields],
            "additionalProperties": False,
        }
        return {
            "type": "object",
            "properties": {"items": {"type": "array", "items": item}},
            "required": ["items"],
            "additionalProperties": False,
        }


KINDS: dict[str, Kind] = {
    "BAND": Kind("BAND", ("name", "bio"),
                 "For each band write an original band name that fits its genres, and a 1-3 sentence bio "
                 "that mentions its sound and hometown. Names must all be different."),
    "VENUE": Kind("VENUE", ("name", "bio"),
                  "For each venue write an original venue name and a 1-3 sentence bio (vibe, size, what it books, "
                  "neighborhood feel). Names must all be different."),
    "USER": Kind("USER", ("bio",),
                 "For each person write a short profile bio (under 200 characters) in their own voice that fits "
                 "their role and crafts. Do not repeat their name."),
    "SHOW": Kind("SHOW", ("notes",),
                 "For each show write 1-2 sentences of show notes a promoter would post: who is playing, the "
                 "vibe, and practical details (age limit, cover, doors) when it fits. Use the band and venue "
                 "names exactly as given."),
    "LISTING": Kind("LISTING", ("title", "description"),
                    "For each gear listing write a marketplace title (under 60 characters) and a 1-3 sentence "
                    "description. Keep the item type, category and rent/sale kind; you may add a plausible brand "
                    "detail, condition or pickup note."),
}


def entity_brief(e: dict) -> dict:
    """The attributes the model sees -- never the templated text it replaces."""
    city = CITY_NAMES.get(e.get("city", ""), e.get("city"))
    match e["kind"]:
        case "BAND":
            return {"id": e["id"], "city": city, "genres": e["genres"], "popularity": "well known" if e["popularity"] > 2 else "small"}
        case "VENUE":
            return {"id": e["id"], "city": city, "capacity": e["capacity"]}
        case "USER":
            return {"id": e["id"], "city": city, "role": e["role"], "crafts": e["crafts"]}
        case "SHOW":
            return {"id": e["id"], "city": city, "lineup": [b["name"] for b in e["lineup"]], "venue": e["venue"]["name"],
                    "status": e["status"]}
        case "LISTING":
            return {"id": e["id"], "city": city, "category": e["category"], "kind": e["listingKind"],
                    "price": e["price"], "item": e["title"]}
    raise ValueError(f"unsupported kind {e['kind']}")


def load_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines() if line.strip()]


def plan_requests(entities: list[dict], cached: set[str], kinds: list[str], limit: int | None) -> list[tuple[str, str, list[dict]]]:
    """(custom_id, kind, entities) chunks for every uncached entity of the requested kinds."""
    out = []
    for kind in kinds:
        todo = [e for e in entities if e["kind"] == kind and e["id"] not in cached]
        if limit is not None:
            todo = todo[:limit]
        for i in range(0, len(todo), CHUNK):
            chunk = todo[i:i + CHUNK]
            out.append((f"{kind.lower()}-{chunk[0]['id']}", kind, chunk))
    return out


def request_params(kind: str, chunk: list[dict], model: str) -> dict:
    k = KINDS[kind]
    briefs = json.dumps([entity_brief(e) for e in chunk], ensure_ascii=False)
    return {
        "model": model,
        "max_tokens": MAX_TOKENS,
        "system": SYSTEM,
        "output_config": {"effort": "low", "format": {"type": "json_schema", "schema": k.schema()}},
        "messages": [{"role": "user", "content": f"{k.instructions}\n\n{kind.lower()}s:\n{briefs}"}],
    }


def parse_items(kind: str, chunk: list[dict], message) -> list[dict]:
    """Validated cache rows from one response; ids the model invented or dropped are ignored."""
    if message.stop_reason in ("refusal", "max_tokens"):
        return []
    text = next((b.text for b in message.content if b.type == "text"), "")
    try:
        items = json.loads(text)["items"]
    except (json.JSONDecodeError, KeyError, TypeError):
        return []
    return validate_items(kind, chunk, items)


def validate_items(kind: str, chunk: list[dict], items) -> list[dict]:
    if not isinstance(items, list):
        return []
    wanted = {e["id"] for e in chunk}
    rows = []
    for item in items:
        if isinstance(item, dict) and item.get("id") in wanted and all(isinstance(item.get(f), str) and item[f].strip() for f in KINDS[kind].fields):
            rows.append({"id": item["id"], **{f: item[f].strip() for f in KINDS[kind].fields}})
            wanted.discard(item["id"])
    return rows


def dedupe_names(rows: list[dict], existing: list[dict]) -> list[dict]:
    """Band and venue names must stay unique (exact-name queries depend on it): drop
    the name -- not the bio -- from any row whose name is already taken."""
    taken = {r["name"].lower() for r in existing if r.get("name")}
    out = []
    for r in rows:
        if "name" in r:
            if r["name"].lower() in taken:
                r = {k: v for k, v in r.items() if k != "name"}
            else:
                taken.add(r["name"].lower())
        out.append(r)
    return out


def append_cache(rows: list[dict], existing: list[dict]) -> None:
    rows = dedupe_names(rows, existing)
    with CACHE.open("a", encoding="utf8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    existing.extend(rows)


def run_sync(client, requests, model: str, existing: list[dict]) -> None:
    def call(req):
        custom_id, kind, chunk = req
        return kind, chunk, client.messages.create(**request_params(kind, chunk, model))

    with ThreadPoolExecutor(max_workers=4) as pool:
        for kind, chunk, message in pool.map(call, requests):
            rows = parse_items(kind, chunk, message)
            append_cache(rows, existing)
            print(f"{kind}: {len(rows)}/{len(chunk)} written")


class CliError(RuntimeError):
    """The Claude Code CLI reported an error (often a subscription usage limit)."""


def find_claude_cli() -> str | None:
    """CLAUDE_CLI, then `claude` on PATH, then the newest VS Code extension binary."""
    if os.environ.get("CLAUDE_CLI"):
        return os.environ["CLAUDE_CLI"]
    if found := shutil.which("claude"):
        return found
    exts = Path.home() / ".vscode" / "extensions"
    bins = sorted(exts.glob("anthropic.claude-code-*/resources/native-binary/claude*"), key=lambda p: p.stat().st_mtime)
    return str(bins[-1]) if bins else None


def cli_args(kind: str, chunk: list[dict], model: str, exe: str) -> tuple[list[str], str]:
    """argv + stdin for one `claude -p` structured-output call (no tools, nothing persisted)."""
    params = request_params(kind, chunk, model)
    argv = [exe, "-p", "--model", model, "--output-format", "json",
            "--json-schema", json.dumps(KINDS[kind].schema()), "--system-prompt", SYSTEM,
            "--tools", "", "--effort", "low", "--no-session-persistence"]
    return argv, params["messages"][0]["content"]


def parse_cli_output(kind: str, chunk: list[dict], stdout: str) -> list[dict]:
    try:
        out = json.loads(stdout)
    except json.JSONDecodeError as e:
        raise CliError(f"unreadable CLI output: {stdout[:200]!r}") from e
    if out.get("is_error"):
        raise CliError(str(out.get("result") or out.get("subtype") or "CLI error"))
    structured = out.get("structured_output")
    return validate_items(kind, chunk, structured.get("items")) if isinstance(structured, dict) else []


def run_cli(requests, model: str, existing: list[dict], workers: int) -> int:
    """Generate through the Claude Code CLI, i.e. a claude.ai subscription login. Stops on
    the first CLI error (usually the usage limit); re-run later to continue."""
    exe = find_claude_cli()
    if not exe:
        print("Claude Code CLI not found: install it or set CLAUDE_CLI to its path.", file=sys.stderr)
        return 1

    def call(req):
        _, kind, chunk = req
        argv, stdin = cli_args(kind, chunk, model, exe)
        p = subprocess.run(argv, input=stdin, capture_output=True, text=True, encoding="utf8", timeout=600)
        if p.returncode != 0 and not p.stdout.strip():
            raise CliError(p.stderr.strip()[:300] or f"exit code {p.returncode}")
        return kind, chunk, parse_cli_output(kind, chunk, p.stdout)

    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(call, r) for r in requests]
        try:
            for fut in as_completed(futures):
                kind, chunk, rows = fut.result()
                append_cache(rows, existing)
                done += 1
                print(f"[{done}/{len(requests)}] {kind}: {len(rows)}/{len(chunk)} written")
        except (CliError, subprocess.TimeoutExpired) as e:
            for f in futures:
                f.cancel()
            print(f"Stopped after {done} request(s): {e}\nRe-run the same command to continue.", file=sys.stderr)
            return 1
    return 0


def submit_batch(client, requests, model: str) -> None:
    from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
    from anthropic.types.messages.batch_create_params import Request

    batch = client.messages.batches.create(requests=[
        Request(custom_id=custom_id, params=MessageCreateParamsNonStreaming(**request_params(kind, chunk, model)))
        for custom_id, kind, chunk in requests
    ])
    BATCH_STATE.write_text(json.dumps({"batch_id": batch.id, "requests": {c: [e["id"] for e in ch] for c, _, ch in requests}}))
    print(f"Submitted batch {batch.id} with {len(requests)} requests.")


def collect_batch(client, entities: list[dict], existing: list[dict], poll_seconds: int) -> None:
    state = json.loads(BATCH_STATE.read_text())
    by_id = {e["id"]: e for e in entities}
    while True:
        batch = client.messages.batches.retrieve(state["batch_id"])
        if batch.processing_status == "ended":
            break
        c = batch.request_counts
        print(f"processing={c.processing} succeeded={c.succeeded} errored={c.errored}; checking again in {poll_seconds}s")
        time.sleep(poll_seconds)

    written = failed = 0
    for result in client.messages.batches.results(state["batch_id"]):
        ids = state["requests"].get(result.custom_id, [])
        chunk = [by_id[i] for i in ids if i in by_id]
        if result.result.type != "succeeded" or not chunk:
            failed += 1
            continue
        rows = parse_items(chunk[0]["kind"], chunk, result.result.message)
        append_cache(rows, existing)
        written += len(rows)
    BATCH_STATE.unlink()
    print(f"Wrote {written} cache rows; {failed} request(s) failed (re-run to retry the missing entities).")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mode", choices=["batch", "sync", "cli"], default="batch",
                    help="cli = Claude Code CLI with your claude.ai login (no API key)")
    ap.add_argument("--workers", type=int, default=2, help="parallel CLI calls in --mode cli")
    ap.add_argument("--kinds", default="BAND,VENUE,USER,SHOW,LISTING")
    ap.add_argument("--limit", type=int, default=None, help="max uncached entities per kind")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--estimate", action="store_true", help="print the request plan and exit")
    ap.add_argument("--resume", action="store_true", help="collect the batch recorded in data/gen_text_batches.json")
    ap.add_argument("--poll", type=int, default=60)
    args = ap.parse_args(argv)

    entities = load_jsonl(ENTITIES)
    if not entities:
        print(f"{ENTITIES} is missing: run `npm run seed:research -- --export-only` in backend/ first.", file=sys.stderr)
        return 1
    existing = load_jsonl(CACHE)
    kinds = [k.strip().upper() for k in args.kinds.split(",") if k.strip()]
    unknown = [k for k in kinds if k not in KINDS]
    if unknown:
        print(f"Unknown kind(s): {', '.join(unknown)}", file=sys.stderr)
        return 1

    if args.resume or BATCH_STATE.exists():
        if not args.resume:
            print(f"A batch is pending ({BATCH_STATE}); pass --resume to collect it.", file=sys.stderr)
            return 1
        import anthropic
        collect_batch(anthropic.Anthropic(), entities, existing, args.poll)
        return 0

    requests = plan_requests(entities, {r["id"] for r in existing}, kinds, args.limit)
    n_entities = sum(len(ch) for _, _, ch in requests)
    print(f"{len(requests)} request(s) covering {n_entities} uncached entities ({', '.join(kinds)}), model {args.model}.")
    if args.estimate or not requests:
        return 0
    if args.mode == "cli":
        return run_cli(requests, args.model, existing, args.workers)

    import anthropic
    client = anthropic.Anthropic()
    if args.mode == "sync":
        run_sync(client, requests, args.model, existing)
    else:
        submit_batch(client, requests, args.model)
        collect_batch(client, entities, existing, args.poll)
    return 0


if __name__ == "__main__":
    sys.exit(main())
