"""The proof line a shared test case leaves when it passed (ADR-0077).

Call after the case's last assertion, and never for a case that was skipped or is on a list of
known failures. With ``MO_CI_PROOF_DIR`` unset, as in a hand-run test, nothing is written.
"""
from __future__ import annotations

import hashlib
import os
import uuid
from collections.abc import Callable
from pathlib import Path

PROOF_DIR_VARIABLE = "MO_CI_PROOF_DIR"
_LANGUAGE = "python"
_FIXTURES = "/fixtures/"


def prove_case(shared_case: str) -> None:
    """*shared_case* is its path under ``fixtures/`` without the extension."""
    directory = os.environ.get(PROOF_DIR_VARIABLE)
    if not directory:
        return
    os.makedirs(directory, exist_ok=True)
    fd = os.open(os.path.join(directory, f"{_LANGUAGE}.tsv"), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, f"{_LANGUAGE}\t{shared_case}\n".encode())
    finally:
        os.close(fd)


def prove_file(file: Path | str) -> None:
    """The same for a case known by its file or folder on disk."""
    path = str(file).replace("\\", "/")
    name = path[path.rindex(_FIXTURES) + len(_FIXTURES):]
    for extension in (".json", ".yaml", ".yml"):
        name = name.removesuffix(extension)
    prove_case(name)


def prove_together(shared_case: str, tests: int) -> Callable[[], None]:
    """For one case that several tests assert together: each calls the returned function last.

    pytest-xdist may run those tests in different processes, so they are counted as marker
    files under the proof folder, one folder per test run.
    """

    def passed() -> None:
        directory = os.environ.get(PROOF_DIR_VARIABLE)
        if not directory:
            return
        run = os.environ.get("PYTEST_XDIST_TESTRUNUID") or str(os.getpid())
        key = hashlib.sha256(shared_case.encode()).hexdigest()[:16]
        marks = Path(directory) / ".together" / run / key
        marks.mkdir(parents=True, exist_ok=True)
        (marks / uuid.uuid4().hex).touch()
        if sum(1 for _ in marks.iterdir()) >= tests:
            prove_case(shared_case)

    return passed


def prove_scenario(name: str, *folders: Path) -> None:
    """The same for a scenario run by its ``name:``; the case is the file that declares it."""
    if not os.environ.get(PROOF_DIR_VARIABLE):
        return
    import yaml  # type: ignore[import-untyped]

    files = [
        file
        for folder in folders
        for file in folder.glob("*.yaml")
        if yaml.safe_load(file.read_text(encoding="utf-8"))["name"] == name
    ]
    assert len(files) == 1, f"scenario {name!r} is declared by {files}"
    prove_file(files[0])
