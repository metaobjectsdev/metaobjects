"""Report export (``docs/features/api-contract.md``, "Report export"): the shared writers, the
request helper, the ``report-export`` generator, and the rule that the router grows a
``?format=`` branch only when that generator is in the run."""
from __future__ import annotations

import importlib
import importlib.util
import json
import shutil
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator_registry import GeneratorBuildContext, list_generators
from metaobjects.codegen.generators.report_export_generator import (
    ReportExportGenerator,
    report_export_generator,
)
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.runtime import report_export as rt

_CORPUS = Path(__file__).parents[3].parent / "fixtures" / "api-contract-conformance" / "report"


def _module(src: str):
    """A generated module that imports none of its siblings, executed."""
    path = Path(tempfile.mkdtemp()) / f"m_{uuid.uuid4().hex}.py"
    path.write_text(src, encoding="utf-8")
    spec = importlib.util.spec_from_file_location(path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[path.stem] = mod  # dataclasses resolves annotations through sys.modules
    spec.loader.exec_module(mod)
    return mod


def _writer(**opts):
    """The generated shared writer module, imported."""
    return _module(ReportExportGenerator(**opts).render_writer())


# --- shared writer ---------------------------------------------------------------------


def test_csv_quoting_crlf_and_null() -> None:
    w = _writer()
    cols = [w.ExportColumn("a", "string"), w.ExportColumn("n", "scalar")]
    rows = [{"a": 'say "hi"', "n": 1}, {"a": "x,y", "n": None}, {"a": "l1\nl2", "n": True}]
    assert w.write_csv(cols, rows) == 'a,n\r\n"say ""hi""",1\r\n"x,y",\r\n"l1\nl2",true\r\n'
    assert w.write_csv(cols, []) == "a,n\r\n"


@pytest.mark.parametrize("lead", ["=", "+", "-", "@", "\t", "\r"])
def test_injection_guard_prefixes_string_cells_only(lead: str) -> None:
    w = _writer()
    text = w.write_csv([w.ExportColumn("s", "string")], [{"s": lead + "x"}])
    body = text.split("\r\n", 1)[1]
    assert body.startswith("'" + lead) or body.startswith("\"'" + lead)  # CR forces quoting
    # a scalar column is never guarded: a negative number stays a number
    assert w.write_csv([w.ExportColumn("n", "scalar")], [{"n": -5}]) == "n\r\n-5\r\n"


def test_guard_runs_before_quoting() -> None:
    w = _writer()
    assert w.write_csv([w.ExportColumn("s", "string")], [{"s": "=a,b"}]) == "s\r\n\"'=a,b\"\r\n"


def test_bom_constant() -> None:
    assert _writer().EXPORT_CSV_BOM is False
    w = _writer(csv_bom=True)
    assert w.write_csv([w.ExportColumn("a", "scalar")], []).startswith("﻿a\r\n")


def test_json_cells_are_compact_json() -> None:
    w = _writer()
    assert w.wire_text(["a", 1]) == '["a",1]'


def test_xml_escaping_and_empty_vs_nil() -> None:
    cols = lambda w: [w.ExportColumn("a", "string")]  # noqa: E731
    rows = [{"a": "<&>\r\n"}, {"a": None}]
    empty = _writer()
    assert empty.write_xml("R", cols(empty), rows) == (
        "<R><row><a>&lt;&amp;&gt;&#13;&#10;</a></row><row><a/></row></R>"
    )
    nil = _writer(xml_nulls="nil")
    out = nil.write_xml("R", cols(nil), rows)
    assert out.startswith('<R xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">')
    assert '<a xsi:nil="true"/>' in out
    ET.fromstring(out)
    assert nil.write_xml("R", cols(nil), []) == '<R xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>'
    assert empty.write_xml("R", cols(empty), []) == "<R/>"


def test_xml_drops_characters_xml_cannot_carry() -> None:
    w = _writer()
    ET.fromstring(w.write_xml("R", [w.ExportColumn("a", "string")], [{"a": "a\x00b"}]))


def test_options_are_validated() -> None:
    with pytest.raises(ValueError):
        report_export_generator(xml_nulls="null")
    with pytest.raises(ValueError):
        report_export_generator(max_rows=0)
    assert ReportExportGenerator().xml_nulls == "empty"  # Python's own null form
    assert ReportExportGenerator().max_rows == 100_000


# --- request helper --------------------------------------------------------------------


def test_request_helper() -> None:
    assert rt.requested_format({}) is None
    assert rt.requested_format({"format": ""}) == ""
    assert rt.invalid_format_envelope() == {"error": "invalid_format", "expected": ["csv", "json", "xml"]}
    assert rt.export_too_large_envelope(60) == {"error": "export_too_large", "maxRows": 60}
    assert rt.export_with_count_envelope()["error"] == "export_with_count"
    assert rt.content_disposition("export_cells", "csv") == 'attachment; filename="export_cells.csv"'
    assert [rt.is_truthy_flag(v) for v in ("1", "true", "TRUE", "0", "", None)] == [
        True, True, True, False, False, False,
    ]


# --- generator + router wiring ---------------------------------------------------------


def _gen(names: set[str], meta: str | None = None, **export_opts) -> dict[str, str]:
    tmp = Path(tempfile.mkdtemp(prefix="report-export-"))
    if meta is None:
        shutil.copy(_CORPUS / "meta.json", tmp / "meta.json")
    else:
        (tmp / "meta.json").write_text(meta, encoding="utf-8")
    result = MetaDataLoader.from_directory(str(tmp))
    assert not result.errors
    gens = [
        router_generator(60) if e.name == "routes"
        else report_export_generator(**export_opts) if e.name == "report-export"
        else e.factory(GeneratorBuildContext(template_root=str(tmp)))
        for e in list_generators()
        if e.name in names
    ]
    out = tmp / "out"
    run_gen(GenConfig(out_dir=str(out)), result.root, generators=gens)
    return {p.name: p.read_text(encoding="utf-8") for p in out.rglob("*.py")}


_BASE = {"entity", "filter-allowlist", "routes"}


def test_unwired_routes_carry_no_export_branch() -> None:
    files = _gen(_BASE)
    assert "report_export_writer.py" not in files
    assert not any(f.endswith("_export.py") for f in files)
    # A run with an unrelated extra generator writes the same routers byte for byte.
    with_other = _gen(_BASE | {"trace-helper"})
    for name, text in files.items():
        if name.endswith("_router.py"):
            assert with_other[name] == text, name


def test_wired_emits_one_writer_and_one_module_per_served_report() -> None:
    files = _gen(_BASE | {"report-export"}, max_rows=60, xml_nulls="nil")
    writer = _module(files["report_export_writer.py"])
    assert writer.EXPORT_MAX_ROWS == 60
    assert writer.EXPORT_XML_NULLS == "nil"
    exports = sorted(f for f in files if f.endswith("_export.py"))
    assert "export_cells_export.py" in exports and "invoice_days_export.py" not in exports
    unwired = _gen(_BASE)
    # both served reports and entities wire export when report-export is enabled
    assert files["invoice_status_totals_router.py"] != unwired["invoice_status_totals_router.py"]
    assert files["invoice_router.py"] != unwired["invoice_router.py"]
    assert "ENTITY_EXPORT_FORMATS" in files["invoice_router.py"]
    assert "invoice_export.py" in exports


def test_a_report_with_one_exported_column_still_exports() -> None:
    model = json.loads((_CORPUS / "meta.json").read_text(encoding="utf-8"))

    def drop_dimensions(node: object) -> None:
        if isinstance(node, dict):
            if node.get("name") == "ReadingLog":
                node.pop("@dimensions", None)
            for v in node.values():
                drop_dimensions(v)
        elif isinstance(node, list):
            for v in node:
                drop_dimensions(v)

    drop_dimensions(model)
    files = _gen(_BASE | {"report-export"}, meta=json.dumps(model))
    pkg = Path(tempfile.mkdtemp()) / f"pkg_{uuid.uuid4().hex}"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("", encoding="utf-8")
    for name in ("report_export_writer.py", "reading_log_export.py"):
        (pkg / name).write_text(files[name], encoding="utf-8")
    sys.path.insert(0, str(pkg.parent))
    try:
        mod = importlib.import_module(f"{pkg.name}.reading_log_export")
    finally:
        sys.path.remove(str(pkg.parent))
    assert [c.name for c in mod.EXPORT_COLUMNS] == ["readings"]
    assert mod.export_csv([{"readings": 3}]).splitlines() == ["readings", "3"]


def test_list_export_columns_prefers_datagrid_and_hides_credentials() -> None:
    from metaobjects.codegen.generators.report_export_generator import list_export_columns
    from metaobjects.meta.core.object.meta_object import MetaObject
    from metaobjects.shared.base_types import TYPE_OBJECT

    model = {
        "metadata.root": {
            "package": "acme::app",
            "children": [
                {
                    "object.entity": {
                        "name": "WithGrid",
                        "children": [
                            {"source.rdb": {"@table": "with_grid"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "name"}},
                            {"field.string": {"name": "secretToken", "@secret": True}},
                            {"field.string": {"name": "password", "children": [{"view.password": {"name": "pw"}}]}},
                            {"field.int": {"name": "stock"}},
                            {"layout.dataGrid": {"name": "grid", "@columns": ["name", "secretToken", "password", "stock"]}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "NoGrid",
                        "children": [
                            {"source.rdb": {"@table": "no_grid"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "name"}},
                            {"field.string": {"name": "secretToken", "@secret": True}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                        ],
                    }
                },
            ],
        }
    }
    tmp = Path(tempfile.mkdtemp(prefix="export-cols-"))
    try:
        (tmp / "meta.json").write_text(json.dumps(model), encoding="utf-8")
        result = MetaDataLoader.from_directory(str(tmp))
        assert not result.errors
        objs = {c.name: c for c in result.root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)}
        assert [f.name for f in list_export_columns(objs["WithGrid"])] == ["name", "stock"]
        assert [f.name for f in list_export_columns(objs["NoGrid"])] == ["id", "name"]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
