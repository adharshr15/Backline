"""One structured-output call to Claude, through either backend:

    cli  Claude Code's `claude -p` with your claude.ai login (no API key; subscription limits)
    api  the Messages API (ANTHROPIC_API_KEY or an `ant auth login` profile)

Both return the parsed JSON object, or None when the model produced nothing usable.
A CLI-level failure (usually a usage limit) raises CliError so callers can stop.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path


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


def cli_argv(exe: str, model: str, schema: dict, system: str, effort: str = "low") -> list[str]:
    """`claude -p` with structured output, no tools and nothing persisted."""
    return [exe, "-p", "--model", model, "--output-format", "json", "--json-schema", json.dumps(schema),
            "--system-prompt", system, "--tools", "", "--effort", effort, "--no-session-persistence"]


def parse_cli_json(stdout: str) -> dict | None:
    try:
        out = json.loads(stdout)
    except json.JSONDecodeError as e:
        raise CliError(f"unreadable CLI output: {stdout[:200]!r}") from e
    if out.get("is_error"):
        raise CliError(str(out.get("result") or out.get("subtype") or "CLI error"))
    structured = out.get("structured_output")
    return structured if isinstance(structured, dict) else None


def api_params(model: str, schema: dict, system: str, prompt: str, effort: str = "low", max_tokens: int = 8000) -> dict:
    return {
        "model": model,
        "max_tokens": max_tokens,
        "system": system,
        "output_config": {"effort": effort, "format": {"type": "json_schema", "schema": schema}},
        "messages": [{"role": "user", "content": prompt}],
    }


def parse_api_message(message) -> dict | None:
    if message.stop_reason in ("refusal", "max_tokens"):
        return None
    text = next((b.text for b in message.content if b.type == "text"), "")
    try:
        out = json.loads(text)
    except json.JSONDecodeError:
        return None
    return out if isinstance(out, dict) else None


class LLM:
    def __init__(self, mode: str = "cli", model: str = "claude-haiku-5-5", effort: str = "low"):
        self.mode, self.model, self.effort = mode, model, effort
        if mode == "cli":
            self.exe = find_claude_cli()
            if not self.exe:
                raise CliError("Claude Code CLI not found: install it or set CLAUDE_CLI to its path.")
        elif mode == "api":
            import anthropic

            self.client = anthropic.Anthropic()
        else:
            raise ValueError(f"unknown LLM mode {mode!r}")

    def json(self, system: str, prompt: str, schema: dict) -> dict | None:
        if self.mode == "cli":
            p = subprocess.run(cli_argv(self.exe, self.model, schema, system, self.effort), input=prompt,
                               capture_output=True, text=True, encoding="utf8", timeout=600)
            if p.returncode != 0 and not p.stdout.strip():
                raise CliError(p.stderr.strip()[:300] or f"exit code {p.returncode}")
            return parse_cli_json(p.stdout)
        return parse_api_message(self.client.messages.create(**api_params(self.model, schema, system, prompt, self.effort)))


def items_schema(item_props: dict[str, dict]) -> dict:
    """{"items": [{id, ...item_props}]} with every property required."""
    item = {"type": "object", "properties": {"id": {"type": "string"}, **item_props},
            "required": ["id", *item_props], "additionalProperties": False}
    return {"type": "object", "properties": {"items": {"type": "array", "items": item}},
            "required": ["items"], "additionalProperties": False}
