"""The JUnit XML reader behind ``metaobjects verify --requirement-results``."""

from __future__ import annotations

from pathlib import Path

import pytest

from metaobjects.requirement_results import RequirementResultsError, read_junit_results


def _write(tmp_path: Path, data: bytes) -> str:
    path = tmp_path / "results.xml"
    path.write_bytes(data)
    return str(path)


def test_the_encoding_the_xml_declaration_names_is_used(tmp_path: Path) -> None:
    xml = '<?xml version="1.0" encoding="ISO-8859-1"?><testsuite><testcase name="café"/></testsuite>'
    assert read_junit_results([_write(tmp_path, xml.encode("iso-8859-1"))]) == {"café": "passed"}


def test_doctype_text_inside_cdata_and_comments_is_not_a_declaration(tmp_path: Path) -> None:
    xml = (
        b"<testsuite><!-- <!ENTITY x 'y'> --><testcase name='t'>"
        b"<system-out><![CDATA[<!DOCTYPE html>]]></system-out></testcase></testsuite>"
    )
    assert read_junit_results([_write(tmp_path, xml)]) == {"t": "passed"}


def test_a_document_type_declaration_is_refused_naming_the_file(tmp_path: Path) -> None:
    file = _write(tmp_path, b'<!DOCTYPE testsuite [<!ENTITY a "b">]><testsuite><testcase name="&a;"/></testsuite>')
    with pytest.raises(RequirementResultsError, match="DTD or declaration is not permitted") as raised:
        read_junit_results([file])
    assert raised.value.file == file


def test_bytes_that_are_not_in_the_declared_encoding_are_refused_naming_the_file(tmp_path: Path) -> None:
    file = _write(tmp_path, b'<testsuite><testcase name="caf\xe9"/></testsuite>')
    with pytest.raises(RequirementResultsError, match="not valid JUnit XML") as raised:
        read_junit_results([file])
    assert raised.value.file == file
