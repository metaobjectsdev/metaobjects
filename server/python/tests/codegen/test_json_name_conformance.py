"""Python lane of ``fixtures/json-name-conformance`` (ADR-0079): loads, generates (entity models,
names, filter allowlists, routers, report export, service routes, security tests, prompts/parsers,
render helpers), lints with ruff, and verifies full-surface ``@jsonName`` behavior across read,
write, nested VOs, TPH, list/filter/sort/cursor pagination on Pydantic model rows, CSV/XML export,
keyed service routes, security-test probes, JSON/XML prompt extract, and Mustache + Jinja render."""
from __future__ import annotations

import csv
import datetime
import importlib
import io
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.output_parser_generator import output_parser_generator
from metaobjects.codegen.generators.output_prompt_generator import output_prompt_generator
from metaobjects.codegen.generators.render_helper_generator import render_helper_generator
from metaobjects.codegen.generators.report_export_generator import (
    ReportExportGenerator,
    report_export_generator,
)
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.generators.trace_helper_generator import trace_helper_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.runtime import extract_schema_emitter as ese
from metaobjects.codegen.runtime import fr010_field_mapping as fm
from metaobjects.codegen.runtime.list_query import decode_marker
from metaobjects.codegen.security_tests_walk import security_tests_plan
from metaobjects.errors import ErrorCode
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_extract import extract_object
from metaobjects.render.extract import FieldKind, Format
from metaobjects.render.filesystem_provider import FilesystemProvider
from metaobjects.render.jinja_render import render_jinja
from metaobjects.render.prompt.output_format_renderer import (
    OutputFormatSpec,
    PromptField,
    PromptOverrides,
    PromptStyle,
    render_output_format,
)
from metaobjects.render.renderer import RenderRequest, render
from metaobjects.shared.base_types import TYPE_OBJECT
from tests.proof import prove_case

CORPUS = Path(__file__).parents[4] / "fixtures" / "json-name-conformance"
PAYLOAD: dict[str, Any] = json.loads((CORPUS / "payload.json").read_text(encoding="utf-8"))
FULL_SURFACE = CORPUS / "full-surface"
FULL_CASES: dict[str, Any] = json.loads((FULL_SURFACE / "cases.json").read_text(encoding="utf-8"))


def _clear_modules(*prefixes: str) -> None:
    for mod_name in list(sys.modules):
        for p in prefixes:
            if mod_name == p or mod_name.startswith(f"{p}."):
                del sys.modules[mod_name]
                break


def _objects_by_name(root: Any) -> dict[str, MetaObject]:
    return {
        c.name: c
        for c in root.children()
        if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    }


def test_loads_generates_compiles_and_round_trips_json_names(tmp_path: Path) -> None:
    model_path = CORPUS / "model" / "meta.json-name.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), names_generator(), filter_allowlist_generator(), router_generator()],
    )

    py_files = sorted(out.rglob("*.py"))
    assert py_files
    ruff = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--select", "F821", str(out)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ruff.returncode == 0, f"ruff failed:\n{ruff.stdout}\n{ruff.stderr}"

    sys.path.insert(0, str(out))
    try:
        env_mod = importlib.import_module("acme.jsonname.ApiEnvelope")
        rec_mod = importlib.import_module("acme.jsonname.ApiRecord")
        importlib.import_module("acme.jsonname.api_record_router")

        # Read and write JSON on ApiEnvelope.
        env = env_mod.ApiEnvelope.model_validate_json(json.dumps(PAYLOAD["ApiEnvelope"]))
        assert json.loads(env.model_dump_json()) == PAYLOAD["ApiEnvelope"]
        assert json.loads(env.model_dump_json(by_alias=True)) == PAYLOAD["ApiEnvelope"]
        env_create = env_mod.ApiEnvelopeCreate.model_validate_json(json.dumps(PAYLOAD["ApiEnvelope"]))
        assert json.loads(env_create.model_dump_json()) == PAYLOAD["ApiEnvelope"]

        # Read and write JSON on ApiRecord (including inherited created_at).
        rec = rec_mod.ApiRecord.model_validate_json(json.dumps(PAYLOAD["ApiRecord"]))
        assert json.loads(rec.model_dump_json()) == PAYLOAD["ApiRecord"]
        assert json.loads(rec.model_dump_json(by_alias=True)) == PAYLOAD["ApiRecord"]

        # Database columns stay derived from model field names (or @column), never @jsonName.
        names_mod = importlib.import_module("acme.jsonname.api_record_names")
        cols_by_field = names_mod.APIRECORD_COLUMNS_BY_FIELD
        for field_name, expected_col in PAYLOAD["expectedColumns"].items():
            assert cols_by_field[field_name] == expected_col

        # Filter allowlist uses @jsonName.
        filter_mod = importlib.import_module("acme.jsonname.api_record_filter_allowlist")
        for field_wire in PAYLOAD["expectedFilterFields"]:
            assert field_wire in filter_mod.APIRECORD_FILTER_FIELDS
        prove_case("json-name-conformance/payload")
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")


def test_rejects_duplicate_json_names_at_load_naming_both_fields() -> None:
    collision_path = CORPUS / "collisions" / "duplicate-json-name.json"
    loaded = load_uris([collision_path.as_uri()])
    errs = [e for e in loaded.errors if e.code == ErrorCode.ERR_JSON_NAME_COLLISION]
    assert errs, f"expected {ErrorCode.ERR_JSON_NAME_COLLISION}, got: {loaded.errors}"
    msg = errs[0].message
    assert "code" in msg and "statusCode" in msg, msg


def _make_template_root(tmp_path: Path) -> Path:
    """Copy the fixture mustache templates so ``FilesystemProvider`` resolves
    ``@textRef: "prompts/summarize.mustache"`` (which already carries ``.mustache``)."""
    tpl_root = tmp_path / "tpl"
    prompts_dir = tpl_root / "prompts"
    prompts_dir.mkdir(parents=True, exist_ok=True)
    for src in (FULL_SURFACE / "prompts").glob("*.mustache"):
        (prompts_dir / src.name).write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
        (prompts_dir / f"{src.name}.mustache").write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    return tpl_root


def test_full_surface_crud_autoset_tph_list_cursor_and_csv(tmp_path: Path) -> None:
    fastapi = pytest.importorskip("fastapi")
    testclient = pytest.importorskip("fastapi.testclient")

    model_path = FULL_SURFACE / "model" / "meta.json-name-full.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    tpl_root = _make_template_root(tmp_path)
    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[
            entity_model(),
            names_generator(),
            filter_allowlist_generator(),
            report_export_generator(),
            router_generator(),
            service_generator(),
            service_routes_generator(),
            output_parser_generator(),
            output_prompt_generator(),
            render_helper_generator(template_root=str(tpl_root)),
        ],
    )

    ruff = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--select", "F821", str(out)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ruff.returncode == 0, f"ruff failed:\n{ruff.stdout}\n{ruff.stderr}"

    (out / "__init__.py").write_text("", encoding="utf-8")
    sys.path.insert(0, str(tmp_path))
    try:
        rec_mod = importlib.import_module("gen.acme.jsonnamefull.Record")
        rec_router_mod = importlib.import_module("gen.acme.jsonnamefull.record_router")
        grp_router_mod = importlib.import_module("gen.acme.jsonnamefull.grouped_record_router")
        importlib.import_module("gen.acme.jsonnamefull.Asset")
        bridge_mod = importlib.import_module("gen.acme.jsonnamefull.BridgeAsset")
        tunnel_mod = importlib.import_module("gen.acme.jsonnamefull.TunnelAsset")
        asset_router_mod = importlib.import_module("gen.acme.jsonnamefull.asset_router")

        Record = rec_mod.Record
        BridgeAsset = bridge_mod.BridgeAsset
        TunnelAsset = tunnel_mod.TunnelAsset

        created_dtos: list[dict[str, Any]] = []
        updated_dtos: list[dict[str, Any]] = []
        list_queries: list[Any] = []
        records_store: list[Any] = []

        class RecordRepo:
            def create(self, dto: dict[str, Any]) -> Any:
                created_dtos.append(dict(dto))
                row_data = dict(dto)
                row_data.setdefault("id", len(records_store) + 1)
                row_data.setdefault("statusCode", 200)
                row_data.setdefault("orderState", "draft")
                row = Record.model_validate(row_data, by_name=True, by_alias=False)
                records_store.append(row)
                return row

            def find_by_id(self, pk: int) -> Any:
                return next((r for r in records_store if r.id == pk), None)

            def update(self, pk: int, dto: dict[str, Any]) -> Any:
                updated_dtos.append(dict(dto))
                existing = self.find_by_id(pk)
                if existing is None:
                    return None
                merged = existing.model_dump(by_alias=False)
                merged.update(dto)
                updated = Record.model_validate(merged, by_name=True, by_alias=False)
                for idx, item in enumerate(records_store):
                    if item.id == pk:
                        records_store[idx] = updated
                return updated

            def list_query(self, query: Any) -> list[Any]:
                list_queries.append(query)
                rows = list(records_store)
                if query.sort:
                    primary = query.sort[0]
                    rev = primary.order == "desc"
                    if primary.field == "id":
                        rows.sort(key=lambda r: r.id, reverse=rev)
                    elif primary.field == "statusLabel":
                        rows.sort(key=lambda r: r.statusLabel or "", reverse=rev)
                if query.after is not None:
                    vals = decode_marker(query.after, query.sort, rec_router_mod._IDENTITY)
                    after_id = vals[0]
                    rows = [r for r in rows if r.id < after_id]
                offset = query.offset or 0
                limit = query.limit if query.limit is not None else len(rows)
                return rows[offset : offset + limit]

            def count_query(self, query: Any) -> int:
                return len(records_store)

        class GroupedRepo:
            def create(self, dto: dict[str, Any]) -> dict[str, Any]:
                return {"id": 1, **dto}

        tph_create_dtos: list[tuple[str, dict[str, Any]]] = []
        tph_update_dtos: list[tuple[str, int, dict[str, Any]]] = []
        assets_store: dict[int, Any] = {}

        class AssetRepo:
            def create(self, kind: str, dto: dict[str, Any]) -> Any:
                tph_create_dtos.append((kind, dict(dto)))
                pk = len(assets_store) + 1
                payload = {"id": pk, "kind": kind, **dto}
                model = BridgeAsset if kind == "Bridge" else TunnelAsset
                row = model.model_validate(payload, by_name=True, by_alias=False)
                assets_store[pk] = row
                return row

            def update(self, kind: str, pk: int, dto: dict[str, Any]) -> Any:
                tph_update_dtos.append((kind, pk, dict(dto)))
                existing = assets_store.get(pk)
                if existing is None:
                    return None
                merged = existing.model_dump(by_alias=False)
                merged.update(dto)
                model = BridgeAsset if kind == "Bridge" else TunnelAsset
                row = model.model_validate(merged, by_name=True, by_alias=False)
                assets_store[pk] = row
                return row

        app = fastapi.FastAPI()
        app.include_router(rec_router_mod.router)
        app.include_router(grp_router_mod.router)
        app.include_router(asset_router_mod.router)
        app.dependency_overrides[rec_router_mod.get_repository] = RecordRepo
        app.dependency_overrides[grp_router_mod.get_repository] = GroupedRepo
        app.dependency_overrides[asset_router_mod.get_repository] = AssetRepo
        client = testclient.TestClient(app)

        rec_case = FULL_CASES["record"]

        # A swapped pair sent alone binds the one field whose JSON name it is, and leaves the field
        # whose attribute is called `code` unset.
        alone = rec_case["swappedAlone"]
        for model_cls in (rec_mod.RecordCreate, rec_mod.RecordPatch):
            bound = model_cls.model_validate(alone)
            assert (bound.statusLabel, bound.code) == (alone["code"], None), model_cls.__name__
            assert bound.model_fields_set == {"contentType", "atType", "statusLabel"}, model_cls.__name__

        # 1. POST with spoofed created_at (@autoSet onCreate) and omitted @default status-code.
        spoofed_body = {**rec_case["createValid"], "created_at": "1999-01-01T00:00:00Z"}
        r_create = client.post("/api/records", json=spoofed_body)
        assert r_create.status_code == 201, r_create.text
        # #2: _auto_set_stamp_step stamps "createdAt", never "created_at", and overwrites spoofed value.
        assert "createdAt" in created_dtos[-1]
        assert "created_at" not in created_dtos[-1]
        assert isinstance(created_dtos[-1]["createdAt"], datetime.datetime)
        assert created_dtos[-1]["createdAt"].year >= 2026

        body = r_create.json()
        for k in rec_case["expectedReadKeys"]:
            assert k in body, f"missing expected read key {k!r} in {sorted(body)}"
        for k in rec_case["forbiddenReadKeys"]:
            assert k not in body, f"unexpected forbidden read key {k!r} in {sorted(body)}"
        assert body["status-code"] == rec_case["expectedDefaultStatusCode"]
        assert body["api_envelope"]["mime-type"] == "text/plain"
        assert body["line_items"][0]["mime-type"] == "text/csv"
        assert body["meta_labels"]["primary"]["mime-type"] == "text/html"

        # GET single record
        r_get = client.get("/api/records/1")
        assert r_get.status_code == 200, r_get.text
        assert r_get.json()["record_id"] == 1
        assert "secret_key" not in r_get.json()
        assert r_get.json()["class"] == "public-tier"

        # Create a second record for cursor pagination + swapped-field sort tests.
        second_body = {**rec_case["createValid"], "content-type": "text/plain", "code": "zebra-label", "legacy_code": 7}
        assert client.post("/api/records", json=second_body).status_code == 201

        # 2. PATCH only renamed fields + spoofed onCreate created_at (#2 & #3).
        r_patch = client.patch("/api/records/1", json=rec_case["patchOnlyRenamed"])
        assert r_patch.status_code == 200, r_patch.text
        assert "createdAt" not in updated_dtos[-1], f"onCreate @autoSet was not popped: {updated_dtos[-1]}"
        assert "created_at" not in updated_dtos[-1]
        assert "updatedAt" in updated_dtos[-1], f"onUpdate @autoSet was not stamped: {updated_dtos[-1]}"
        assert "updated_at" not in updated_dtos[-1]
        assert updated_dtos[-1]["contentType"] == "application/xml"

        # PATCH null on @required renamed field -> 400.
        r_null = client.patch("/api/records/1", json=rec_case["patchNullRequired"])
        assert r_null.status_code == 400, r_null.text

        # PATCH with model name -> 400 unknown_fields.
        r_model_key = client.patch("/api/records/1", json={"contentType": "text/plain"})
        assert r_model_key.status_code == 400, r_model_key.text
        assert r_model_key.json()["error"] == "unknown_fields"

        # 3. Validation error paths use JSON names (missing required, nested single/array/map, grouped view).
        r_empty = client.post("/api/records", json={})
        assert r_empty.status_code == 400
        missing_paths = [issue["path"] for issue in r_empty.json()["issues"]]
        for expected in rec_case["expectedErrorPaths"]["missingRequired"]:
            assert [expected] in missing_paths, missing_paths

        r_nested = client.post("/api/records", json=rec_case["invalidNested"])
        assert r_nested.status_code == 400
        nested_paths = [issue["path"] for issue in r_nested.json()["issues"]]
        assert rec_case["expectedErrorPaths"]["nestedSingle"] in nested_paths, nested_paths
        assert rec_case["expectedErrorPaths"]["nestedArray"] in nested_paths, nested_paths
        assert rec_case["expectedErrorPaths"]["nestedMap"] in nested_paths, nested_paths

        r_grp = client.post(grp_router_mod.router.prefix, json={"display_name": "ab"})
        assert r_grp.status_code == 400
        grp_paths = [issue["path"] for issue in r_grp.json()["issues"]]
        assert rec_case["expectedErrorPaths"]["groupedCreateView"] in grp_paths, grp_paths

        # 3b. Keyed service-routes directly from meta.json-name-full.json (`archiveRecord` -> `ArchiveResult`).
        svc_routes_mod = importlib.import_module("gen.acme.jsonnamefull.jsonnamefull_service_routes")
        archive_res_mod = importlib.import_module("gen.acme.jsonnamefull.ArchiveResult")

        class FullSvc:
            def archive_record(self, path_id: int, data: Any, actor: Any) -> Any:
                assert data.recordId == path_id
                return archive_res_mod.ArchiveResult(recordId=path_id, archivedAt="2026-12-31T00:00:00Z")

        app.include_router(svc_routes_mod.router)
        app.dependency_overrides[svc_routes_mod.get_service] = FullSvc
        app.dependency_overrides[svc_routes_mod.get_actor] = lambda: None
        r_arch = client.post("/api/records/7/archiveRecord", json=FULL_CASES["keyedOp"]["body"])
        assert r_arch.status_code == 200, r_arch.text
        assert r_arch.json() == {"record_id": 7, "archived_at": "2026-12-31T00:00:00Z"}

        # 4. List filters, swapped-field filter/sort, default sort order, and renamed PK keyset cursor (#4 & #7).
        list_case = rec_case["list"]
        assert client.get(f"/api/records?{list_case['filterValid']}").status_code == 200
        assert client.get(f"/api/records?{list_case['filterSwappedString']}").status_code == 200
        assert client.get(f"/api/records?{list_case['filterSwappedInt']}").status_code == 200
        assert client.get(f"/api/records?{list_case['filterModelNameRejected']}").status_code == 400
        assert client.get(f"/api/records?sort={list_case['sortModelNameRejected']}").status_code == 400

        # Default sort order on created_at -> desc.
        list_queries.clear()
        assert client.get(f"/api/records?sort={list_case['sortDefaultOrder']}").status_code == 200
        assert list_queries[-1].sort[0].field == "createdAt"
        assert list_queries[-1].sort[0].order == list_case["expectedSortDefaultDir"]

        # #4: _IDENTITY names the key the way the repository does.
        assert rec_router_mod._IDENTITY == ("id",)

        # #4 & #7: Keyset pagination with renamed PK over Pydantic Record model rows.
        r_page1 = client.get(f"/api/records?sort={list_case['sortRenamedPk']}&limit=1&withNext=1")
        assert r_page1.status_code == 200, r_page1.text
        page1 = r_page1.json()
        assert len(page1["rows"]) == 1
        assert page1["rows"][0]["record_id"] == 2
        next_token = page1["next"]
        assert next_token is not None
        decoded = decode_marker(next_token, list_queries[-1].sort, rec_router_mod._IDENTITY)
        assert decoded == (2,), f"expected (2,) in cursor, got {decoded}"

        # Follow cursor to page 2.
        r_page2 = client.get(f"/api/records?sort={list_case['sortRenamedPk']}&limit=1&after={next_token}")
        assert r_page2.status_code == 200, r_page2.text
        page2 = r_page2.json()
        assert [row["record_id"] for row in page2["rows"]] == [1]

        # #7 swapped-field check on Pydantic model row: sort=code:asc must encode statusLabel, not code!
        list_queries.clear()
        r_swap_page = client.get(f"/api/records?sort={list_case['sortSwappedString']}&limit=1&withNext=1")
        assert r_swap_page.status_code == 200, r_swap_page.text
        swap_token = r_swap_page.json()["next"]
        assert swap_token is not None
        swap_vals = decode_marker(swap_token, list_queries[-1].sort, rec_router_mod._IDENTITY)
        assert swap_vals[0] == "active-label", f"swapped sort field encoded wrong value: {swap_vals}"

        # 5. CSV export (#1 & review-2): headers use JSON names and cells for renamed fields are populated.
        r_csv = client.get("/api/records?format=csv")
        assert r_csv.status_code == 200, r_csv.text
        rows_csv = list(csv.reader(io.StringIO(r_csv.text)))
        header = rows_csv[0]
        for expected_hdr in rec_case["csv"]["expectedHeaders"]:
            assert expected_hdr in header, f"missing CSV header {expected_hdr!r} in {header}"
        for forbidden_hdr in rec_case["csv"]["forbiddenHeaders"]:
            assert forbidden_hdr not in header, f"forbidden CSV header {forbidden_hdr!r} in {header}"
        assert len(rows_csv) >= 3
        first_row = dict(zip(header, rows_csv[1]))
        assert first_row["record_id"] == "1"
        assert first_row["content-type"] == "application/xml"
        assert first_row["@type"] == "WebhookEvent"
        assert first_row["$tag"] == "v1"
        assert first_row["status-code"] == "200"
        assert first_row["legacy_code"] == "42"
        assert first_row["code"] == "active-label"
        assert first_row["class"] == "public-tier"
        assert first_row["created_at"] != ""

        # 6. TPH discriminator strip on POST (#5) and PATCH (#6).
        tph_case = FULL_CASES["tph"]
        r_bridge = client.post("/api/assets/bridge", json=tph_case["bridgeCreateWithSpoofedKind"])
        assert r_bridge.status_code == 201, r_bridge.text
        assert "kind" not in tph_create_dtos[-1][1], f"@kind was not stripped on POST: {tph_create_dtos[-1]}"
        bridge_body = r_bridge.json()
        assert sorted(bridge_body) == sorted(tph_case["expectedBridgeKeys"])
        assert bridge_body["@kind"] == "Bridge"
        assert bridge_body["bridge_span"] == 120

        r_bridge_patch = client.patch(
            f"/api/assets/bridge/{bridge_body['asset_id']}",
            json={"@kind": "Tunnel", "bridge_span": 150},
        )
        assert r_bridge_patch.status_code == 200, r_bridge_patch.text
        assert "kind" not in tph_update_dtos[-1][2], f"@kind was not stripped on PATCH: {tph_update_dtos[-1]}"
        assert r_bridge_patch.json()["bridge_span"] == 150

        r_tunnel = client.post("/api/assets/tunnel", json=tph_case["tunnelCreate"])
        assert r_tunnel.status_code == 201, r_tunnel.text
        assert sorted(r_tunnel.json()) == sorted(tph_case["expectedTunnelKeys"])
        assert r_tunnel.json()["span"] == 85
        prove_case("json-name-conformance/full-surface/cases")
    finally:
        sys.path.remove(str(tmp_path))
        _clear_modules("gen", "acme")


def test_report_export_xml_keeps_model_tags_and_reads_json_keys(tmp_path: Path) -> None:
    """#1 / review-2: CSV headers & lookups use @jsonName; XML keeps valid model tag names
    while reading cell values from wire-keyed dicts."""
    gen = ReportExportGenerator()
    writer_src = gen.render_writer(xml_names=True)
    writer_path = tmp_path / "report_export_writer.py"
    writer_path.write_text(writer_src, encoding="utf-8")

    # Verify ExportColumn + write_csv + write_xml directly for a column whose JSON name differs
    # from its XML/model tag name (e.g. `contentType` with `@jsonName: "content-type"`).
    sys.path.insert(0, str(tmp_path))
    try:
        w = importlib.import_module("report_export_writer")
        cols = [
            w.ExportColumn("content-type", "string", "contentType"),
            w.ExportColumn("total_amount", "scalar", "totalAmount"),
        ]
        wire_rows = [{"content-type": "application/json", "total_amount": 42}]
        assert w.write_csv(cols, wire_rows) == "content-type,total_amount\r\napplication/json,42\r\n"

        xml_out = w.write_xml("SalesSummary", cols, wire_rows)
        root_el = ET.fromstring(xml_out)
        row_el = root_el.find("row")
        assert row_el is not None
        assert row_el.findtext("contentType") == "application/json"
        assert row_el.findtext("totalAmount") == "42"
    finally:
        sys.path.remove(str(tmp_path))
        _clear_modules("report_export_writer")


def test_full_surface_flattened_vo_nested_json_names(tmp_path: Path) -> None:
    model_path = FULL_SURFACE / "model" / "meta.json-name-flattened.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), names_generator()],
    )

    sys.path.insert(0, str(out))
    try:
        order_mod = importlib.import_module("acme.jsonnameflat.FlatOrder")
        payload = {
            "order_id": 10,
            "billTo": {"street_line": "1 Main St", "city": "Boston"},
            "ship_to": {"street_line": "2 Oak Ave", "city": "Austin"},
        }
        order = order_mod.FlatOrder.model_validate_json(json.dumps(payload))
        dumped = json.loads(order.model_dump_json())
        assert dumped == payload
        for key in FULL_CASES["flattened"]["nestedPortsExpectedKeys"]:
            assert key in dumped
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")


def test_keyed_service_routes_injects_json_name_path_key(tmp_path: Path) -> None:
    """#8: keyed service-routes injects path key under @jsonName (inherited via extends),
    not logical field name, so _read_input does not fail with 400 unknown_fields."""
    fastapi = pytest.importorskip("fastapi")
    testclient = pytest.importorskip("fastapi.testclient")

    model = {
        "metadata.root": {
            "package": "acme::ops",
            "children": [
                {
                    "object.entity": {
                        "name": "Record",
                        "children": [
                            {"source.rdb": {"@table": "records"}},
                            {"field.long": {"name": "id", "@jsonName": "record_id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"field.string": {"name": "secretToken", "@jsonName": 'sec"ret', "@secret": True}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                },
                {
                    "object.value": {
                        "name": "ArchiveInput",
                        "children": [
                            {"field.long": {"name": "recordId", "extends": "Record.id"}},
                            {"field.string": {"name": "reason", "@jsonName": "archive_reason", "@required": True}},
                        ],
                    }
                },
                {
                    "object.value": {
                        "name": "ArchiveOutput",
                        "children": [
                            {"field.string": {"name": "summary", "@jsonName": "archive_summary"}},
                        ],
                    }
                },
                {
                    "api.operational": {
                        "name": "RecordApi",
                        "children": [
                            {
                                "operation.command": {
                                    "name": "archiveRecord",
                                    "@inputRef": "ArchiveInput",
                                    "@outputRef": "ArchiveOutput",
                                    "@public": True,
                                }
                            },
                            {
                                "operation.query": {
                                    "name": "inspectRecord",
                                    "@inputRef": "ArchiveInput",
                                    "@outputRef": "Record",
                                    "@public": True,
                                }
                            },
                        ],
                    }
                },
            ],
        }
    }
    model_path = tmp_path / "meta.ops.json"
    model_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), service_generator(), service_routes_generator()],
    )

    sys.path.insert(0, str(out))
    try:
        routes_mod = importlib.import_module("acme.ops.ops_service_routes")
        out_mod = importlib.import_module("acme.ops.ArchiveOutput")
        rec_mod = importlib.import_module("acme.ops.Record")
        captured: list[tuple[int, Any]] = []

        class ServiceImpl:
            def archive_record(self, path_id: int, data: Any, actor: Any) -> Any:
                captured.append((path_id, data))
                return out_mod.ArchiveOutput(summary=f"{path_id}:{data.reason}")

            def inspect_record(self, path_id: int, data: Any, actor: Any) -> Any:
                return rec_mod.Record(id=path_id, title=data.reason, secretToken="nope")

        app = fastapi.FastAPI()
        app.include_router(routes_mod.router)
        app.dependency_overrides[routes_mod.get_service] = ServiceImpl
        app.dependency_overrides[routes_mod.get_actor] = lambda: None

        client = testclient.TestClient(app)
        resp = client.post(
            "/api/records/42/archiveRecord",
            json={"archive_reason": "obsolete"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"archive_summary": "42:obsolete"}
        assert captured[0][0] == 42
        assert captured[0][1].recordId == 42
        assert captured[0][1].reason == "obsolete"

        # Query returning entity strips @secret field whose @jsonName contains a quote.
        q_resp = client.get("/api/records/42/inspectRecord?archive_reason=check")
        assert q_resp.status_code == 200, q_resp.text
        assert q_resp.json() == {"record_id": 42, "title": "check"}
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")


def test_security_tests_walk_uses_json_names_for_payloads_and_queries(tmp_path: Path) -> None:
    """#9: security_tests_walk emits @jsonName keys for entity bodies, op bodies, and op queries."""
    model_path = FULL_SURFACE / "model" / "meta.json-name-full.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    plan = security_tests_plan(loaded.root, surface="all")
    post_record = next(r for r in plan.routes if r.method == "POST" and r.path == "/api/records")
    assert post_record.sample_body_json is not None
    rec_body = json.loads(post_record.sample_body_json)
    assert "content-type" in rec_body and "contentType" not in rec_body
    assert "@type" in rec_body and "atType" not in rec_body

    post_archive = next(r for r in plan.routes if r.method == "POST" and r.path.endswith("/archiveRecord"))
    assert post_archive.sample_body_json is not None
    op_body = json.loads(post_archive.sample_body_json)
    assert "archive_reason" in op_body and "reason" not in op_body

    # Also check a GET operation query sample with @jsonName.
    q_model = {
        "metadata.root": {
            "package": "acme::qsec",
            "children": [
                {
                    "object.value": {
                        "name": "SearchIn",
                        "children": [
                            {"field.string": {"name": "firstName", "@jsonName": "first_name", "@required": True}},
                        ],
                    }
                },
                {
                    "api.operational": {
                        "name": "SearchApi",
                        "children": [
                            {"operation.query": {"name": "findPeople", "@inputRef": "SearchIn", "@public": True}},
                        ],
                    }
                },
            ],
        }
    }
    q_path = tmp_path / "meta.qsec.json"
    q_path.write_text(json.dumps(q_model), encoding="utf-8")
    q_loaded = load_uris([q_path.as_uri()])
    assert not q_loaded.errors
    q_plan = security_tests_plan(q_loaded.root, surface="routes")
    get_route = next(r for r in q_plan.routes if r.method == "GET" and r.path.endswith("/findPeople"))
    assert get_route.sample_query == (("first_name", "sample"),)


def test_extract_schema_emitter_fr010_mapping_object_extract_and_prompt_renderer(tmp_path: Path) -> None:
    """#10, #11, output_format_renderer escaping, and no plain-name fallback in object_extract."""
    model_path = FULL_SURFACE / "model" / "meta.json-name-full.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    objs = _objects_by_name(loaded.root)
    envelope = objs["Envelope"]
    record = objs["Record"]

    # #10: JSON extract schema uses @jsonName; XML extract schema keeps model names.
    json_lit = ese.schema_literal(envelope, "json", "Envelope")
    assert '"mime-type"' in json_lit and '"mimeType"' not in json_lit
    assert '"@type"' in json_lit and '"atType"' not in json_lit
    assert '"$tag"' in json_lit and '"dollarTag"' not in json_lit

    xml_lit = ese.schema_literal(envelope, "xml", "Envelope")
    assert '"mimeType"' in xml_lit and '"mime-type"' not in xml_lit
    assert '"atType"' in xml_lit and '"@type"' not in xml_lit
    assert '"dollarTag"' in xml_lit and '"$tag"' not in xml_lit

    # #11: fr010_field_mapping.extract_map_call supports JSON @jsonName and XML model name.
    mime_field = next(f for f in envelope.fields() if f.name == "mimeType")
    assert fm.extract_map_call(mime_field) == 'as_string(d, "mime-type")'
    assert fm.extract_map_call(mime_field, is_json=True) == 'as_string(d, "mime-type")'
    assert fm.extract_map_call(mime_field, is_json=False) == 'as_string(d, "mimeType")'

    # Runtime extract_object round-trips JSON (@jsonName) and XML (model names).
    tp = FULL_CASES["templatePrompt"]
    res_json = extract_object(envelope, tp["jsonReply"], Format.JSON)
    assert not res_json.report.has_lost_required()
    assert res_json.data.get("mimeType") == "text/plain"
    assert res_json.data.get("atType") == "Note"
    assert res_json.data.get("dollarTag") == "ok"

    res_xml = extract_object(envelope, tp["xmlReply"], Format.XML)
    assert not res_xml.report.has_lost_required()
    assert res_xml.data.get("mimeType") == "text/plain"
    assert res_xml.data.get("atType") == "Note"
    assert res_xml.data.get("dollarTag") == "ok"

    # No plain-name fallback in object_extract: on Record, `code` -> `legacy_code` and
    # `statusLabel` -> `code`. When `legacy_code` is absent and `code` is present,
    # `code` must populate `statusLabel` ONLY and NOT fall back into `code`!
    swapped_reply = json.dumps({
        "content-type": "text/plain",
        "@type": "Evt",
        "code": "active-label",
    })
    res_swapped = extract_object(record, swapped_reply, Format.JSON)
    assert res_swapped.data.get("statusLabel") == "active-label"
    assert res_swapped.data.get("code") is None

    # output_format_renderer escapes quotes/backslashes in JSON keys.
    spec = OutputFormatSpec(
        format=Format.JSON,
        style=PromptStyle.EXAMPLE_ONLY,
        root_name="Quoted",
        fields=[PromptField(name='a"b\\c', kind=FieldKind.STRING, required=True, example="hi")],
    )
    rendered_fmt = render_output_format(spec, PromptOverrides())
    assert json.loads(rendered_fmt) == {'a"b\\c': "hi"}


def test_trace_helper_extracts_json_name_response_fields(tmp_path: Path) -> None:
    """#10 end-to-end via trace_helper_generator: _RESPONSE_SCHEMA parses @jsonName keys."""
    ai_base = {
        "metadata.root": {
            "package": "metaobjects::ai",
            "children": [
                {
                    "object.entity": {
                        "name": "LlmCallBase",
                        "@isAbstract": True,
                        "children": [
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                }
            ],
        }
    }
    model = {
        "metadata.root": {
            "package": "acme::trc",
            "children": [
                {
                    "object.value": {
                        "name": "TraceReq",
                        "children": [
                            {"field.string": {"name": "text", "@required": True}},
                        ],
                    }
                },
                {
                    "object.value": {
                        "name": "TraceReply",
                        "children": [
                            {"field.string": {"name": "createdAt", "@jsonName": "created_at", "@required": True}},
                            {"field.string": {"name": "atType", "@jsonName": "@type", "@required": True}},
                        ],
                    }
                },
                {
                    "template.prompt": {
                        "name": "Classify",
                        "@payloadRef": "TraceReq",
                        "@textRef": "prompts/classify",
                        "@responseRef": "TraceReply",
                        "@responseFormat": "json",
                    }
                },
                {
                    "object.entity": {
                        "name": "ClassifyTrace",
                        "extends": "metaobjects::ai::LlmCallBase",
                        "children": [
                            {"source.rdb": {"@table": "classify_traces"}},
                            {
                                "template.prompt": {
                                    "name": "prompt",
                                    "@payloadRef": "TraceReq",
                                    "@textRef": "prompts/classify",
                                    "@responseRef": "TraceReply",
                                    "@responseFormat": "json",
                                }
                            },
                        ],
                    }
                },
            ],
        }
    }
    ai_path = tmp_path / "meta.ai.json"
    ai_path.write_text(json.dumps(ai_base), encoding="utf-8")
    model_path = tmp_path / "meta.trc.json"
    model_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = load_uris([ai_path.as_uri(), model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[trace_helper_generator()],
    )
    sys.path.insert(0, str(out))
    try:
        mod = importlib.import_module("acme.trc.record_classify_trace")
        outcome = mod.extract('{"created_at": "2026-12-31", "@type": "Note"}', mod._RESPONSE_SCHEMA)
        assert not outcome.report.has_lost_required(), outcome.report
        assert outcome.data["created_at"] == "2026-12-31"
        assert outcome.data["@type"] == "Note"
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")


def test_mustache_and_jinja_render_keep_model_names_on_pydantic_payload(tmp_path: Path) -> None:
    """#12 & #13: Templates keep MODEL NAMES in Mustache and Jinja when rendering a generated
    Pydantic payload VO whose fields declare @jsonName (and/or Python keyword escapes)."""
    model_path = FULL_SURFACE / "model" / "meta.json-name-full.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    tpl_root = _make_template_root(tmp_path)
    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[
            entity_model(),
            render_helper_generator(template_root=str(tpl_root)),
        ],
    )

    # Also generate a payload VO with a Python keyword field (`from`), a keyword + @jsonName
    # field (`class` -> `secret_class`), and a nested @jsonName VO (`envelope` -> `api_envelope`).
    kw_model = {
        "metadata.root": {
            "package": "acme::kwrender",
            "children": [
                {
                    "object.value": {
                        "name": "Inner",
                        "children": [
                            {"field.string": {"name": "mimeType", "@jsonName": "mime-type", "@required": True}},
                        ],
                    }
                },
                {
                    "object.value": {
                        "name": "KwPayload",
                        "children": [
                            {"field.string": {"name": "from", "@required": True}},
                            {"field.string": {"name": "class", "@jsonName": "secret_class", "@required": True}},
                            {"field.object": {"name": "envelope", "@objectRef": "Inner", "@jsonName": "api_envelope"}},
                        ],
                    }
                },
            ],
        }
    }
    kw_path = tmp_path / "meta.kw.json"
    kw_path.write_text(json.dumps(kw_model), encoding="utf-8")
    kw_loaded = load_uris([kw_path.as_uri()])
    assert not kw_loaded.errors
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        kw_loaded.root,
        generators=[entity_model()],
    )

    tp = FULL_CASES["templatePrompt"]
    provider = FilesystemProvider(str(tpl_root))

    sys.path.insert(0, str(out))
    try:
        payload_mod = importlib.import_module("acme.jsonnamefull.PromptPayload")
        helper_mod = importlib.import_module("acme.jsonnamefull.summarize_json_render_helper")
        payload = payload_mod.PromptPayload(**tp["payload"])

        # #12 Mustache render via generated render helper (which runs runtime verify!).
        rendered_mustache = helper_mod.render_summarize_json(payload, provider)
        assert rendered_mustache.strip() == tp["expectedRendered"]

        # #12 Mustache derived {{#hasContentType}} accessor works on model name too.
        rendered_has = render(
            RenderRequest(
                payload=payload,
                provider=provider,
                template="{{#hasContentType}}{{contentType}}{{/hasContentType}}",
                format="text",
            )
        )
        assert rendered_has == "application/json"

        # #13 Jinja render on generated Pydantic payload with @jsonName.
        rendered_jinja = render_jinja(
            "Type: {{ contentType }} at {{ createdAt }}",
            None,
            payload,
            provider,
            "text",
        )
        assert rendered_jinja == tp["expectedRendered"]

        # Keyword-escaped fields (`from`, `class` + `@jsonName`) and nested `@jsonName` VO.
        kw_mod = importlib.import_module("acme.kwrender.KwPayload")
        inner_mod = importlib.import_module("acme.kwrender.Inner")
        kw_payload = kw_mod.KwPayload(
            from_="alice",
            class_="vip",
            envelope=inner_mod.Inner(mimeType="text/plain"),
        )
        assert (
            render(
                RenderRequest(
                    payload=kw_payload,
                    provider=provider,
                    template="{{from}}|{{class}}|{{envelope.mimeType}}",
                    format="text",
                )
            )
            == "alice|vip|text/plain"
        )
        assert (
            render_jinja(
                "{{ envelope.mimeType }}:{{ from }}",
                None,
                kw_payload,
                provider,
                "text",
            )
            == "text/plain:alice"
        )
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")


def test_renamed_value_object_that_holds_itself(tmp_path: Path) -> None:
    """A value object that holds itself, directly and through another one, keeps its JSON names
    at every depth: on a single type, on the subtype of a hierarchy and on a declared answer."""
    fastapi = pytest.importorskip("fastapi")
    testclient = pytest.importorskip("fastapi.testclient")

    def holds(name: str, target: str, json_name: str | None = None) -> dict[str, Any]:
        field: dict[str, Any] = {"name": name, "@objectRef": target, "@storage": "jsonb"}
        if json_name is not None:
            field["@jsonName"] = json_name
        return {"field.object": field}

    key = [
        {"field.long": {"name": "id"}},
        {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
    ]
    children = [
        {"object.value": {"name": "Comment", "children": [
            {"field.string": {"name": "text", "@jsonName": "body"}},
            {"field.object": {"name": "replies", "@objectRef": "Comment", "isArray": True}},
            {"field.object": {"name": "quote", "@objectRef": "Quote"}},
        ]}},
        {"object.value": {"name": "Quote", "children": [
            {"field.string": {"name": "source", "@jsonName": "from"}},
            {"field.object": {"name": "of", "@objectRef": "Comment"}},
        ]}},
        {"object.entity": {"name": "Post", "children": [
            {"source.rdb": {"@table": "posts"}}, holds("top", "Comment"), *key,
        ]}},
        {"object.entity": {"name": "Node", "@discriminator": "kind", "children": [
            {"source.rdb": {"@table": "nodes"}},
            {"field.enum": {"name": "kind", "@values": ["Leaf"]}}, *key,
        ]}},
        {"object.entity": {"name": "Leaf", "extends": "Node", "@discriminatorValue": "Leaf",
                           "children": [holds("note", "Comment", "the-note")]}},
        {"api.operational": {"name": "Threads", "children": [
            {"operation.query": {"name": "latest", "@outputRef": "Comment", "@public": True,
                                 "children": [{"binding.rest": {"@method": "GET", "@path": "/latest"}}]}},
        ]}},
    ]
    model_path = tmp_path / "meta.rec.json"
    model_path.write_text(
        json.dumps({"metadata.root": {"package": "acme::rec", "children": children}}),
        encoding="utf-8",
    )
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]
    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator(),
                    service_generator(), service_routes_generator()],
    )

    def thread(text: str, source: str) -> dict[str, Any]:
        return {text: "a", "replies": [
            {text: "b", "replies": [{text: "c"}], "quote": {source: "d", "of": {text: "e"}}},
        ]}

    model_side, json_side = thread("text", "source"), thread("body", "from")
    received: list[dict[str, Any]] = []

    class Posts:
        def create(self, dto: dict[str, Any]) -> dict[str, Any]:
            received.append(dto)
            return {"id": 1, **dto}

    class Nodes:
        def find_by_id(self, subtype: str | None, id: int) -> dict[str, Any]:
            return {"id": id, "kind": "Leaf", "note": model_side}

    class Bodies:
        def latest(self, ctx: Any) -> dict[str, Any]:
            return model_side

    sys.path.insert(0, str(out))
    try:
        posts = importlib.import_module("acme.rec.post_router")
        nodes = importlib.import_module("acme.rec.node_router")
        routes = importlib.import_module("acme.rec.rec_service_routes")
        service = importlib.import_module("acme.rec.rec_service").RecService(Bodies())
        app = fastapi.FastAPI()
        for module in (posts, nodes, routes):
            app.include_router(module.router)
        app.dependency_overrides[posts.get_repository] = Posts
        app.dependency_overrides[nodes.get_repository] = Nodes
        app.dependency_overrides[routes.get_service] = lambda: service
        app.dependency_overrides[routes.get_actor] = lambda: None
        client = testclient.TestClient(app)

        created = client.post("/api/posts", json={"top": json_side})
        assert created.status_code == 201, created.text
        stored = received[0]["top"]
        stored = stored if isinstance(stored, dict) else stored.model_dump(exclude_none=True, by_alias=False)
        assert stored == model_side
        assert created.json()["top"] == json_side
        assert client.get("/api/nodes/1").json()["the-note"] == json_side
        assert client.get("/api/latest").json() == json_side
    finally:
        sys.path.remove(str(out))
        _clear_modules("acme")
