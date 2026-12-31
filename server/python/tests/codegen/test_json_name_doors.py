"""Python lane of ``fixtures/json-name-conformance/doors`` (ADR-0079): every door a JSON name
passes, driven through the generated routers and service routes of the corpus's one model.

The repository behind the routes is ``ObjectManagerDb`` on SQLite, so rows reach the routes
under the model's names, as they do in an application. What the database holds is written and
read here by the model's own names and columns, never through the generated code: a converter
that is wrong in both directions would agree with itself."""
from __future__ import annotations

import importlib
import json
import sqlite3
import subprocess
import sys
import warnings
from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest

from metaobjects import load_uris
from metaobjects.api_settings import ApiSettings
from metaobjects.codegen import eject as owned
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator_registry import GENERATOR_REGISTRY, GeneratorBuildContext
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.security_tests_walk import security_tests_plan
from metaobjects.runtime.drivers import SqliteDriver
from metaobjects.runtime.object_manager_db import ObjectManagerDb
from metaobjects.runtime.values import column_of
from metaobjects.wire import WireFormat
from tests.proof import prove_case

fastapi = pytest.importorskip("fastapi")
testclient = pytest.importorskip("fastapi.testclient")

ROUTER_FILE_SUFFIX = "_router"
DOORS = Path(__file__).parents[4] / "fixtures" / "json-name-conformance" / "doors"
CORPUS: dict[str, Any] = json.loads((DOORS / "cases.json").read_text(encoding="utf-8"))
CASES: dict[str, dict[str, Any]] = {c["name"]: c for c in CORPUS["cases"]}

#: The generators whose output the cases drive.
GENERATORS = (
    "entity", "names", "filter-allowlist", "report-export", "routes", "service",
    "service-routes", "output-parser", "output-prompt", "render-helper",
)


def _load(unknown_fields: str | None) -> Any:
    loaded = load_uris([(DOORS / "meta.json").as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]
    loaded.root.wire = WireFormat(decimals="string", null_members="omit")
    if unknown_fields is not None:
        loaded.root.api = ApiSettings(unknown_fields=unknown_fields)
    return loaded.root


def _template_root(tmp: Path) -> Path:
    root = tmp / "templates"
    (root / "doors").mkdir(parents=True, exist_ok=True)
    body = (DOORS / "templates" / "describe.mustache").read_text(encoding="utf-8")
    (root / "doors" / "describe.mustache").write_text(body, encoding="utf-8")
    return root


def _lint_and_import(out: Path, parent: Path) -> dict[str, Any]:
    """Every generated module imports, and none names something it never defined."""
    ruff = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--no-cache", "--select", "F821", str(out)],
        capture_output=True, text=True, check=False,
    )
    assert ruff.returncode == 0, ruff.stdout + ruff.stderr
    (out / "__init__.py").write_text("", encoding="utf-8")
    sys.path.insert(0, str(parent))
    modules: dict[str, Any] = {}
    try:
        for path in sorted(out.rglob("*.py")):
            if path.name != "__init__.py":
                dotted = ".".join(path.relative_to(parent).with_suffix("").parts)
                modules[path.stem] = importlib.import_module(dotted)
    finally:
        sys.path.remove(str(parent))
    return modules


class Database:
    """The tables of the doors model on SQLite, written and read by the model's names."""

    def __init__(self, root: Any) -> None:
        self.root = root
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.objects = {o.name: o for o in root.own_children() if o.type == "object"}
        self.tables = {
            "Item": "items", "Stamp": "stamps", "Asset": "assets", "Bridge": "assets",
            "Tunnel": "assets", "Road": "assets", "Site": "sites", "SiteAsset": "site_assets",
        }
        for table in dict.fromkeys(self.tables.values()):
            columns: dict[str, str] = {}
            for name, owner in self.tables.items():
                if owner != table:
                    continue
                for f in self.objects[name].fields():
                    number = f.sub_type in ("long", "int")
                    columns[column_of(f, "snake_case")] = "INTEGER" if number else "TEXT"
            columns["id"] = "INTEGER PRIMARY KEY AUTOINCREMENT"
            body = ", ".join(f'"{c}" {t}' for c, t in columns.items())
            self.conn.execute(f'CREATE TABLE "{table}" ({body})')
        for view, sql in CORPUS["views"].items():
            self.conn.execute(f'CREATE VIEW "{view}" AS {sql}')

    def reset(self) -> None:
        for table in dict.fromkeys(self.tables.values()):
            self.conn.execute(f'DELETE FROM "{table}"')
            self.conn.execute("DELETE FROM sqlite_sequence WHERE name = ?", (table,))
        for name, rows in CORPUS["seed"].items():
            for row in rows:
                obj = self.objects[row.get("kind", name)]
                cells: dict[str, Any] = {}
                for key, value in row.items():
                    f = obj.find_field(key)
                    if isinstance(value, (dict, list)):
                        value = json.dumps(self._document(f, value, stored=True))
                    cells[column_of(f, "snake_case")] = value
                names = ", ".join(f'"{c}"' for c in cells)
                marks = ", ".join("?" for _ in cells)
                self.conn.execute(
                    f'INSERT INTO "{self.tables[name]}" ({names}) VALUES ({marks})',
                    list(cells.values()),
                )
        self.conn.commit()

    def stored_row(self, name: str, id_value: Any) -> dict[str, Any] | None:
        cursor = self.conn.execute(f'SELECT * FROM "{self.tables[name]}" WHERE id = ?', (id_value,))
        found = cursor.fetchone()
        if found is None:
            return None
        cells = dict(zip([d[0] for d in cursor.description], found))
        out: dict[str, Any] = {}
        for f in self.objects[name].fields():
            value = cells.get(column_of(f, "snake_case"))
            if value is None:
                continue
            if f.sub_type in ("object", "map"):
                value = self._document(f, json.loads(value), stored=False)
            out[f.name] = value
        return out

    def _document(self, f: Any, value: Any, *, stored: bool) -> Any:
        """One stored document keeps its JSON names; ``stored`` writes them, else reads them."""
        ref = f.attrs().get("objectRef")
        if ref is None or value is None:
            return value
        if isinstance(value, list):
            return [self._document(f, v, stored=stored) for v in value]
        obj = self.objects[str(ref).split("::")[-1]]
        if f.sub_type == "map":
            return {k: self._value(obj, v, stored=stored) for k, v in value.items()}
        return self._value(obj, value, stored=stored)

    def _value(self, obj: Any, value: dict[str, Any], *, stored: bool) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for f in obj.fields():
            source, target = f.name, f.effective_json_name
            if not stored:
                source, target = target, source
            if source in value:
                out[target] = self._document(f, value[source], stored=stored)
        return out


class Repository:
    """The repository of one generated router, over ``ObjectManagerDb``. A hierarchy's methods
    take the discriminator value first (``None``: the whole table)."""

    def __init__(
        self, db: Database, om: ObjectManagerDb, name: str, columns: dict[str, str], *,
        tph: bool = False,
    ) -> None:
        self.db, self.om, self.name, self.columns, self.tph = db, om, name, columns, tph

    def _split(self, args: tuple[Any, ...]) -> tuple[str | None, tuple[Any, ...]]:
        return (args[0], args[1:]) if self.tph else (None, args)

    def _select(self, subtype: str | None, query: Any, *, count: bool) -> Any:
        from metaobjects.codegen.runtime.list_query_sql import render_list_sql

        sql = render_list_sql(
            query, self.columns, identity=("id",) if "id" in self.columns else (),
            include_after=not count, dialect="sqlite",
        )
        where, params = sql.where, list(sql.params)
        if subtype is not None:
            where = where + (" AND " if where else " WHERE ") + "kind = ?"
            params.append(subtype)
        obj = self.db.objects[self.name]
        table = self.db.tables.get(self.name)
        if table is None:  # a view: a projection or a report
            table = next(c.attrs().get("view") for c in obj.own_children() if c.type == "source")
        if count:
            return self.db.conn.execute(f'SELECT COUNT(*) FROM "{table}"{where}', params).fetchone()[0]
        statement = f'SELECT * FROM "{table}"{where}{sql.order_by}'
        if query.limit is not None:
            statement += " LIMIT ? OFFSET ?"
            params += [query.limit, query.offset or 0]
        cursor = self.db.conn.execute(statement, params)
        names = [d[0] for d in cursor.description]
        cells = [dict(zip(names, row)) for row in cursor.fetchall()]
        if self.name not in self.db.tables:
            by_column = {column: field for field, column in self.columns.items()}
            return [{by_column[c]: v for c, v in row.items() if c in by_column} for row in cells]
        return [self._read(row.get("kind", self.name), row["id"]) for row in cells]

    def _read(self, entity: str, id_value: Any) -> Any:
        return self.om.find_by_id(entity, id_value)

    def list_query(self, *args: Any) -> Any:
        subtype, (query,) = self._split(args)
        return self._select(subtype, query, count=False)

    def count_query(self, *args: Any) -> Any:
        subtype, (query,) = self._split(args)
        return self._select(subtype, query, count=True)

    def find_by_id(self, *args: Any) -> Any:
        subtype, (id_value,) = self._split(args)
        if self.name not in self.db.tables:
            columns = ", ".join(f'"{c}"' for c in self.columns.values())
            obj = self.db.objects[self.name]
            view = next(c.attrs().get("view") for c in obj.own_children() if c.type == "source")
            found = self.db.conn.execute(
                f'SELECT {columns} FROM "{view}" WHERE id = ?', (id_value,)
            ).fetchone()
            return None if found is None else dict(zip(self.columns, found))
        cells = self.db.conn.execute(
            f'SELECT * FROM "{self.db.tables[self.name]}" WHERE id = ?', (id_value,)
        )
        names = [d[0] for d in cells.description]
        row = cells.fetchone()
        if row is None:
            return None
        kind = dict(zip(names, row)).get("kind", self.name)
        if subtype is not None and kind != subtype:
            return None
        return self._read(kind, id_value)

    def create(self, *args: Any) -> Any:
        subtype, (dto,) = self._split(args)
        return self.om.create(subtype or self.name, dict(dto))

    def update(self, *args: Any) -> Any:
        subtype, (id_value, dto) = self._split(args)
        return self.om.update(subtype or self.name, id_value, dict(dto))

    def delete(self, *args: Any) -> Any:
        subtype, (id_value,) = self._split(args)
        return self.om.delete(subtype or self.name, id_value)

    def find_related_assets(self, id_value: int, limit: int, offset: int) -> Any:
        rows = self.db.conn.execute(
            "SELECT a.id, a.kind FROM site_assets s JOIN assets a ON a.id = s.asset_id "
            "WHERE s.site_id = ? ORDER BY a.id LIMIT ? OFFSET ?",
            (id_value, limit, offset),
        ).fetchall()
        return [self._read(kind, asset_id) for asset_id, kind in rows]


def _always(value: Any) -> Any:
    def provide() -> Any:
        return value

    return provide


class Api:
    """The generated routers and service routes of the doors model, mounted on one app."""

    def __init__(self, tmp: Path, package: str, unknown_fields: str | None) -> None:
        root = self.root = _load(unknown_fields)
        self.tpl_root = _template_root(tmp)
        out = tmp / package
        context = GeneratorBuildContext(template_root=str(self.tpl_root))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            run_gen(
                GenConfig(out_dir=str(out), output_layout="package"), root,
                generators=[GENERATOR_REGISTRY[n].factory(context) for n in GENERATORS],
            )
        self.modules = _lint_and_import(out, tmp)
        self.db = Database(root)
        self.om = ObjectManagerDb(root, SqliteDriver(self.db.conn))
        self.received: dict[str, Any] = {}
        self.app = fastapi.FastAPI()
        hierarchy = ("Asset", "Bridge", "Tunnel", "Road")
        for stem, module in self.modules.items():
            if not stem.endswith(ROUTER_FILE_SUFFIX) and not stem.endswith("_service_routes"):
                continue
            self.app.include_router(module.router)
            if not stem.endswith(ROUTER_FILE_SUFFIX):
                continue
            snake = stem.removesuffix(ROUTER_FILE_SUFFIX)
            name = "".join(part.title() for part in snake.split("_"))
            columns: dict[str, str] = {}
            for member in hierarchy if name == "Asset" else (name,):
                snake_member = snake if member == name else member.lower()
                columns.update(getattr(
                    self.modules[f"{snake_member}_names"], f"{member.upper()}_COLUMNS_BY_FIELD"
                ))
            repo = Repository(self.db, self.om, name, columns, tph=name == "Asset")
            self.app.dependency_overrides[module.get_repository] = _always(repo)
        self._mount_service()
        self.client = testclient.TestClient(self.app, raise_server_exceptions=False)
        self.called: set[tuple[str, str]] = set()

    def _mount_service(self) -> None:
        received = self.received
        result = self.modules["RelabelResult"].RelabelResult

        class Bodies:
            def relabel(self, input: Any, ctx: Any) -> Any:
                received["relabel"] = input.model_dump(by_alias=False, exclude_none=True)
                return result.model_validate(received["relabel"], by_alias=False, by_name=True)

            def search_labels(self, input: Any, ctx: Any) -> Any:
                received["searchLabels"] = input.model_dump(by_alias=False, exclude_none=True)
                return result.model_validate(received["searchLabels"], by_alias=False, by_name=True)

        routes = self.modules["doors_service_routes"]
        service = self.modules["doors_service"].DoorsService(Bodies())
        self.app.dependency_overrides[routes.get_service] = lambda: service
        self.app.dependency_overrides[routes.get_actor] = lambda: None

    def routes(self) -> list[Any]:
        return [r for r in self.app.routes if type(r).__name__ == "APIRoute"]

    def reset(self) -> None:
        self.received.clear()
        self.db.reset()

    def send(self, method: str, path: str, body: Any = None) -> Any:
        from starlette.routing import Match

        bare = path.split("?")[0]
        scope = {"type": "http", "method": method, "path": bare, "root_path": "", "headers": []}
        for route in self.routes():
            if route.matches(scope)[0] is Match.FULL:
                self.called.add((method, route.path))
                break
        kwargs = {} if body is None else {"json": body}
        return self.client.request(method, path, **kwargs)


@pytest.fixture(scope="module")
def apis(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Any]:
    tmp = tmp_path_factory.mktemp("doors")
    built: dict[str | None, Api] = {}

    def of(unknown_fields: str | None = None) -> Api:
        if unknown_fields not in built:
            built[unknown_fields] = Api(tmp, f"doors_{unknown_fields or 'default'}", unknown_fields)
        return built[unknown_fields]

    yield of
    for name in [n for n in sys.modules if n.startswith("doors_")]:
        del sys.modules[name]


def _normal(value: Any, expected: Any) -> Any:
    """A null member may be written or left out, and ``$any`` takes whatever is there."""
    if expected == "$any" and value is not None:
        return "$any"
    if isinstance(value, list):
        wanted = expected if isinstance(expected, list) else []
        return [_normal(v, wanted[i] if i < len(wanted) else None) for i, v in enumerate(value)]
    if not isinstance(value, dict):
        return value
    wanted = expected if isinstance(expected, dict) else {}
    return {k: _normal(v, wanted.get(k)) for k, v in value.items() if v is not None}


def _members_of(value: Any, wanted: Any) -> Any:
    """The members of an object, or of each row of a list, that the case names."""
    if isinstance(value, list) and isinstance(wanted, list) and len(value) == len(wanted):
        return [_members_of(v, w) for v, w in zip(value, wanted, strict=True)]
    return {k: value.get(k) for k in wanted} if isinstance(value, dict) and isinstance(wanted, dict) else value


def _check(where: str, request: dict[str, Any], status: int, text: str) -> None:
    assert status == request["status"], f"{where}: {status} {text}"
    if "text" in request:
        assert text.replace("\r\n", "\n") == request["text"].replace("\r\n", "\n"), where
    for part in request.get("textHas", []):
        assert part in text, f"{where}: {text}"
    if "text" in request or "textHas" in request or not text:
        return
    body = json.loads(text)
    if "anyOrder" in request:
        body = sorted(body, key=lambda r: r[request["anyOrder"]])
    if "reply" in request:
        got = _normal(body, request["reply"])
        if request.get("partial"):
            got = _members_of(got, request["reply"])
        assert got == request["reply"], where
    for member, value in request.get("notReply", {}).items():
        assert body.get(member) != value, where
    for row in body if isinstance(body, list) else [body]:
        assert not set(row) & set(request.get("absent", [])), f"{where}: {row}"
    for i, absent in enumerate(request.get("absentPerRow", [])):
        assert not set(body[i]) & set(absent), f"{where} row {i}: {body[i]}"
    if "ids" in request:
        key, values = request["ids"]
        assert [r[key] for r in body] == values, where
    if "envelope" in request:
        key, values = request["envelope"]["ids"]
        assert [r[key] for r in body["rows"]] == values, f"{where}: {text}"
        if "total" in request["envelope"]:
            assert body["total"] == request["envelope"]["total"], where
    if "paths" in request:
        assert body["error"] == "validation", f"{where}: {text}"
        for path in request["paths"]:
            assert path in [issue["path"] for issue in body["issues"]], f"{where}: {text}"


def _run_http(api: Api, case: dict[str, Any]) -> None:
    api.reset()
    marker = ""
    for request in case["requests"]:
        path = request["path"].replace("$next", quote(marker, safe=""))
        where = f"{case['name']}: {request['method']} {path}"
        response = api.send(request["method"], path, request.get("body"))
        _check(where, request, response.status_code, response.text)
        if request.get("keepNext"):
            marker = response.json()["next"]
        if "stored" in request:
            want = request["stored"]["row"]
            got = api.db.stored_row(request["stored"]["object"], want["id"])
            assert got == want, f"{where}: stored"
        if "received" in request:
            got = api.received.get(request["received"]["operation"])
            assert got == request["received"]["input"], f"{where}: received"


def _without_nulls(value: Any) -> Any:
    if isinstance(value, list):
        return [_without_nulls(v) for v in value]
    if isinstance(value, dict):
        return {k: _without_nulls(v) for k, v in value.items() if v is not None}
    return value


def _run_parse(api: Api, case: dict[str, Any]) -> None:
    stem = "describe" if case["template"] == "Describe" else "describe_xml"
    parser = api.modules[f"{stem}_response_parser"]
    parse = getattr(parser, f"parse_{stem}", None)
    if parse is not None:
        got = parse(case["text"]).model_dump(by_alias=False, exclude_none=True)
    else:  # an XML reply is read by the metadata-driven extractor
        lenient = getattr(parser, f"extract_lenient_{stem}_with_loader")
        got = _without_nulls(asdict(lenient(api.root, case["text"]).data))
    assert got == case["value"]


def _run_output_format(api: Api, case: dict[str, Any]) -> None:
    stem = "describe" if case["template"] == "Describe" else "describe_xml"
    text = getattr(api.modules[f"{stem}_response_format"], f"render_{stem}_format")()
    for part in case["has"]:
        assert part in text, text
    for part in case["hasNot"]:
        assert part not in text, text


def _run_render(api: Api, case: dict[str, Any]) -> None:
    from metaobjects.render.filesystem_provider import FilesystemProvider

    reply = api.modules["Reply"].Reply
    payload = reply.model_validate(case["payload"], by_alias=False, by_name=True)
    provider = FilesystemProvider(api.tpl_root)
    for template, stem in zip(case["templates"], ("describe", "describe_xml", "notice"), strict=True):
        render = getattr(api.modules[f"{stem}_render_helper"], f"render_{stem}")
        assert render(payload, provider) == case["text"], template


def _run_api_pages(api: Api, case: dict[str, Any], tmp: Path) -> None:
    out = tmp / "pages"
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        run_gen(
            GenConfig(out_dir=str(out)), _load(None),
            generators=[GENERATOR_REGISTRY["api-docs"].factory(GeneratorBuildContext())],
        )
    pages = [p for p in out.rglob("*") if p.is_file() and case["object"].lower() in p.stem.lower()]
    assert pages, sorted(str(p.relative_to(out)) for p in out.rglob("*"))
    lines = [line for p in pages for line in p.read_text(encoding="utf-8").splitlines()]
    for model, wire in case["names"]:
        assert any(model in line.split("`") and wire in line.split("`") for line in lines), (model, wire)


def _run_security_tests(api: Api, case: dict[str, Any]) -> None:
    plan = security_tests_plan(_load(None), surface="all")
    create = next(r for r in plan.routes if r.method == "POST" and r.path == "/api/items")
    assert sorted(json.loads(create.sample_body_json or "{}")) == sorted(case["createBodyKeys"])


def _run_copied_generators(api: Api, case: dict[str, Any], tmp: Path) -> None:
    project = tmp / "project"
    project.mkdir()
    ejectable = {entry.name for entry in owned.ejectable()}
    names = [n for n in GENERATORS if n in ejectable]
    assert owned.eject(names, project).code == 0
    context = GeneratorBuildContext(template_root=str(api.tpl_root))
    generators = []
    for name in GENERATORS:
        if name not in ejectable:
            generators.append(GENERATOR_REGISTRY[name].factory(context))
            continue
        spec = owned.owned_token(GENERATOR_REGISTRY[name])
        generator, error = owned.build_owned(spec, project, context)
        assert generator is not None, error
        generators.append(generator)
    out = tmp / "doors_copied"
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        run_gen(GenConfig(out_dir=str(out), output_layout="package"), _load(None), generators=generators)
    _lint_and_import(out, tmp)


@pytest.mark.parametrize("name", list(CASES))
def test_case(name: str, apis: Any, tmp_path: Path) -> None:
    case = CASES[name]
    kind = case["kind"]
    api = apis(case.get("settings", {}).get("api", {}).get("unknownFields"))
    if kind == "http":
        _run_http(api, case)
    elif kind == "parse":
        _run_parse(api, case)
    elif kind == "output-format":
        _run_output_format(api, case)
    elif kind == "render":
        _run_render(api, case)
    elif kind == "api-pages":
        _run_api_pages(api, case, tmp_path)
    elif kind == "security-tests":
        _run_security_tests(api, case)
    elif kind == "copied-generators":
        _run_copied_generators(api, case, tmp_path)
    else:
        pytest.fail(f"no runner for a case of kind {kind!r}")
    prove_case(f"json-name-conformance/doors/cases#{name}")


def test_every_route_that_exists_is_called_by_a_case(apis: Any) -> None:
    api = apis(None)
    api.called.clear()
    for case in CASES.values():
        if case["kind"] == "http" and "settings" not in case:
            api.reset()
            for request in case["requests"]:
                api.send(request["method"], request["path"].replace("$next", ""), request.get("body"))
    uncalled = []
    for route in api.routes():
        for method in sorted(route.methods):
            if (method, route.path) in api.called:
                continue
            # A verb the object refuses reads no body and answers no row: it has no door.
            path = "/".join("1" if p.startswith("{") else p for p in route.path.split("/"))
            if api.client.request(method, path, json={}).status_code != 405:
                uncalled.append(f"{method} {route.path}")
    assert uncalled == []
