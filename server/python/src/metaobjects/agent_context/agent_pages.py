"""The always-on file's pointer at the pages ``metaobjects gen`` writes for a coding agent.

The Python side of TypeScript's ``agent-pages.ts``; ``fixtures/agent-pages-pointer/`` pins both.
The pointer is there only when the pages are: what is wired is read off the committed
``.metaobjects/.gen-state/.hashes/`` (one file per package, keyed by the project-relative path of
every file a run wrote), so a project that wires no agent-pages generator is never told to read a
file that does not exist. The section's template is the stored file the shipped manifest names
(``agentPagesTemplate``).
"""

from __future__ import annotations

import json
from pathlib import Path

#: The file the section is inserted into, relative to the project root.
ALWAYS_ON_PATH = ".metaobjects/AGENTS.md"
#: The heading the section is inserted above: the always-on file's rules.
AGENT_PAGES_ANCHOR = "\n## Rules\n"

#: Each agent page, by the path it ends with, and when to read it. In the order they are listed.
AGENT_PAGES: tuple[tuple[str, str], ...] = (
    ("agent/schema.md", "before you touch persistence: tables, columns, keys and views"),
    ("agent/ui.md", "before you touch a form or a grid"),
    ("agent/requirements.md", "before you add or change a capability"),
    ("AGENT-API.md", "before you call or change the generated API"),
    ("requirements.toon", "the requirement ledger, in the form a tool reads"),
)

_HASHES_DIR = Path(".metaobjects") / ".gen-state" / ".hashes"


def _page_index(path: str) -> int:
    for i, (suffix, _when) in enumerate(AGENT_PAGES):
        if path == suffix or path.endswith("/" + suffix):
            return i
    return -1


def wired_agent_pages(root: Path) -> list[str]:
    """The agent pages the project's last ``gen`` wrote, as project-relative paths, in page
    order and then by path. Empty when nothing records one."""
    directory = root / _HASHES_DIR
    if not directory.is_dir():
        return []
    found: set[str] = set()
    for entry in sorted(directory.iterdir(), key=lambda p: p.name):
        if not entry.name.endswith(".json"):
            continue
        try:
            parsed = json.loads(entry.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue  # an unreadable hashes file is `gen`'s to report, not this pointer's
        if isinstance(parsed, dict):
            found.update(path for path in parsed if _page_index(path) >= 0)
    return sorted(found, key=lambda p: (_page_index(p), p.encode("utf-16-be")))


def render_agent_pages_section(template: str, pages: list[str]) -> str:
    """The section for *pages*, from *template*; ``""`` when there are none."""
    if not pages:
        return ""
    lines = "\n".join(f"- `{p}`: {AGENT_PAGES[_page_index(p)][1]}." for p in pages)
    return template.replace("{{pageList}}", lines)


def with_agent_pages_section(always_on: str, section: str) -> str:
    """*always_on* with *section* inserted above its rules; unchanged for an empty section."""
    if section == "":
        return always_on
    at = always_on.find(AGENT_PAGES_ANCHOR)
    if at < 0:
        raise ValueError(
            f'agent-context: the always-on file has no "{AGENT_PAGES_ANCHOR.strip()}" heading '
            "to place the agent pages above"
        )
    return always_on[: at + 1] + section + always_on[at + 1 :]
