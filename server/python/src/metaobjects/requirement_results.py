"""JUnit XML test-results reader for ``metaobjects verify --requirement-results``.

Reads one or more JUnit XML files (root ``<testsuites>`` or ``<testsuite>``) and builds a map
from exact ``<testcase name="...">`` string to outcome (``passed`` | ``failed`` | ``skipped``).
Missing files, unreadable files, malformed XML and non-JUnit XML raise
:class:`RequirementResultsError` naming the offending file.
"""

from __future__ import annotations

from pathlib import Path
import xml.etree.ElementTree as ET

OUTCOME_PASSED = "passed"
OUTCOME_FAILED = "failed"
OUTCOME_SKIPPED = "skipped"


class RequirementResultsError(Exception):
    """Raised when a ``--requirement-results`` file cannot be read or is not valid JUnit XML."""

    def __init__(self, file: str, detail: str) -> None:
        super().__init__(f"requirement results file '{file}' {detail}")
        self.file = file


def merge_test_outcome(existing: str | None, incoming: str) -> str:
    """Combine two outcomes for the same test name: failed beats passed beats skipped."""
    if existing is None:
        return incoming
    if existing == OUTCOME_FAILED or incoming == OUTCOME_FAILED:
        return OUTCOME_FAILED
    if existing == OUTCOME_PASSED or incoming == OUTCOME_PASSED:
        return OUTCOME_PASSED
    return OUTCOME_SKIPPED


def _local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


class _NoDtdTreeBuilder(ET.TreeBuilder):
    """Refuses a document type declaration. Text that only looks like one, in CDATA or a
    comment, is not a declaration and parses."""

    def __init__(self, file: str) -> None:
        super().__init__()
        self._file = file

    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise RequirementResultsError(
            self._file, "is not valid JUnit XML: DTD or declaration is not permitted in JUnit XML"
        )


def parse_junit_xml(xml: bytes, file: str) -> dict[str, str]:
    """Parse one JUnit XML document into ``{testcase_name: outcome}``."""
    try:
        parser = ET.XMLParser(target=_NoDtdTreeBuilder(file))
        parser.feed(xml)
        root = parser.close()
    except (ET.ParseError, LookupError, ValueError) as exc:
        raise RequirementResultsError(file, f"is not valid JUnit XML: {exc}") from exc

    root_tag = _local_tag(root.tag)
    if root_tag not in ("testsuites", "testsuite"):
        raise RequirementResultsError(
            file, f"is not valid JUnit XML: root element must be <testsuites> or <testsuite>, got <{root_tag}>"
        )

    results: dict[str, str] = {}
    for elem in root.iter():
        if _local_tag(elem.tag) != "testcase":
            continue
        name = elem.attrib.get("name", "")
        if not name:
            continue
        has_failure = False
        has_skipped = False
        for child in elem:
            ctag = _local_tag(child.tag)
            if ctag in ("failure", "error"):
                has_failure = True
            elif ctag == "skipped":
                has_skipped = True
        if has_failure:
            outcome = OUTCOME_FAILED
        elif has_skipped:
            outcome = OUTCOME_SKIPPED
        else:
            outcome = OUTCOME_PASSED
        results[name] = merge_test_outcome(results.get(name), outcome)
    return results


def read_junit_results(files: list[str] | tuple[str, ...], cwd: Path | None = None) -> dict[str, str]:
    """Read and merge one or more JUnit XML files. Raises :class:`RequirementResultsError` naming
    the file if any path does not exist, cannot be read, or is not valid JUnit XML."""
    merged: dict[str, str] = {}
    for file in files:
        path = Path(file)
        if cwd is not None and not path.is_absolute():
            path = cwd / path
        try:
            xml = path.read_bytes()
        except FileNotFoundError as exc:
            raise RequirementResultsError(file, "does not exist") from exc
        except OSError as exc:
            raise RequirementResultsError(file, f"could not be read ({exc})") from exc
        parsed = parse_junit_xml(xml, file)
        for name, outcome in parsed.items():
            merged[name] = merge_test_outcome(merged.get(name), outcome)
    return merged
