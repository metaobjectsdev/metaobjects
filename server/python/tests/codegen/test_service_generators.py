"""The ``service`` and ``service-routes`` generators: which declared operations they cover, how
they are mounted, and what they refuse at generation (ADR-0066 §1, ADR-0067 layers 4 and 5).

The HTTP behaviour is the api-contract ``operations/`` lane
(``tests/integration/test_api_contract_operations.py``); this file holds the walk's rules.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.operation_walk import OperationWalkError, packages_of, service_stem
from metaobjects.codegen.runner import run_gen
from metaobjects.rules_settings import RulesSettings

_FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "api-contract-conformance"
_OPERATIONS = json.loads((_FIXTURES / "operations" / "meta.json").read_text())


def _load(tmp_path: Path, doc: dict[str, Any]) -> Any:
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.json").write_text(json.dumps(doc))
    result = MetaDataLoader.from_directory(str(d))
    assert not result.errors, [e.message for e in result.errors]
    return result.root


def _with_operation(op: dict[str, Any]) -> dict[str, Any]:
    """The operations corpus with one more operation in its API."""
    doc = copy.deepcopy(_OPERATIONS)
    api = next(c for c in doc["metadata.root"]["children"] if "api.operational" in c)
    api["api.operational"]["children"].append(op)
    return doc


def _operations(tmp_path: Path, doc: dict[str, Any]) -> dict[str, Any]:
    return {o.name: o for p in packages_of(_load(tmp_path, doc)) for o in p.operations}


def test_the_corpus_operations_are_covered_with_their_routes(tmp_path: Path) -> None:
    ops = _operations(tmp_path, _OPERATIONS)
    assert {n: (o.method, o.path) for n, o in ops.items()} == {
        "noteCount": ("GET", "/noteCount"),
        "searchNotes": ("GET", "/search/notes"),
        "postMessage": ("POST", "/messages"),
        "clearDrafts": ("DELETE", "/drafts"),
        "renameNote": ("PUT", "/notes/{id}/title"),
        # A key list names many rows, so it never binds the one-row address.
        "pinNotes": ("POST", "/notes/pinNotes"),
        "noteDigest": ("GET", "/notes/{id}/noteDigest"),
        "noteRecord": ("GET", "/notes/{id}/noteRecord"),
        "noteRecords": ("GET", "/note-records"),
    }
    assert ops["renameNote"].keyed and ops["renameNote"].input_key_field == "noteId"
    assert ops["noteDigest"].keyed and ops["noteDigest"].input_key_field == "noteId"
    assert not ops["pinNotes"].keyed and ops["pinNotes"].input_key_field is None
    assert ops["noteCount"].permission is None
    assert ops["postMessage"].errors == ("recipient_unknown",)
    assert ops["clearDrafts"].answers_nothing
    assert ops["searchNotes"].input_from_query and not ops["postMessage"].input_from_query


def test_an_undeclared_permission_derives_package_and_name(tmp_path: Path) -> None:
    ops = _operations(tmp_path, _with_operation({"operation.query": {"name": "pinnedCount", "@outputRef": "NoteCount"}}))
    assert ops["pinnedCount"].permission == "acme::notes.pinnedCount"


def test_service_stem_is_the_last_package_segment() -> None:
    assert service_stem("acme::notes") == "Notes"
    assert service_stem("acme::purchase_requests") == "PurchaseRequests"
    assert service_stem("") == "Model"


def test_transitions_are_refused_until_the_python_service_layer_lands(tmp_path: Path) -> None:
    doc = json.loads((_FIXTURES / "rules" / "meta.json").read_text())
    with pytest.raises(OperationWalkError, match=r'operation\.command "decide".*lists @transitions.*Python service layer'):
        packages_of(_load(tmp_path, doc))


def test_a_command_answering_its_target_row_is_refused(tmp_path: Path) -> None:
    unkeyed_dir = tmp_path / "unkeyed"
    unkeyed_dir.mkdir()
    unkeyed = _with_operation({"operation.command": {
        "name": "pinNote", "@outputRef": "Note", "@objectRef": "Note", "@permission": "notes.write",
        "children": [{"binding.rest": {"@method": "POST", "@path": "/notes/pin"}}],
    }})
    with pytest.raises(
        OperationWalkError,
        match=r"addresses no row by key and answers one Note \(@outputRef\); give it a key or answer a value object instead",
    ) as exc:
        packages_of(_load(unkeyed_dir, unkeyed))
    assert "TypeScript or Rust" not in str(exc.value)

    keyed_dir = tmp_path / "keyed"
    keyed_dir.mkdir()
    keyed = _with_operation({"operation.command": {
        "name": "pinNote", "@inputRef": "NoteRef", "@outputRef": "Note", "@permission": "notes.write",
    }})
    with pytest.raises(OperationWalkError, match=r"answers its target's row \(@outputRef \"Note\"\).*Python service layer"):
        packages_of(_load(keyed_dir, keyed))


def test_an_operation_on_a_derived_route_is_refused(tmp_path: Path) -> None:
    doc = _with_operation({"operation.query": {
        "name": "allNotes", "@outputRef": "NoteCount", "@public": True,
        "children": [{"binding.rest": {"@method": "GET", "@path": "/notes"}}],
    }})
    with pytest.raises(OperationWalkError, match=r'Note list and operation "allNotes" are both mounted on GET /notes'):
        packages_of(_load(tmp_path, doc))


def test_a_binding_on_another_operations_derived_route_is_refused(tmp_path: Path) -> None:
    # The loader refuses two bindings on one route; a binding on the path another
    # operation derives (`noteCount` has none, so it is mounted on GET /noteCount) is the
    # walk's to refuse.
    doc = _with_operation({"operation.query": {
        "name": "countAll", "@outputRef": "NoteCount", "@public": True,
        "children": [{"binding.rest": {"@method": "GET", "@path": "/noteCount"}}],
    }})
    with pytest.raises(OperationWalkError, match=r'operation "noteCount" and operation "countAll" are both mounted on GET /noteCount'):
        packages_of(_load(tmp_path, doc))


def test_require_permission_names_refuses_an_operation_that_declares_none(tmp_path: Path) -> None:
    root = _load(tmp_path, _with_operation({"operation.query": {"name": "pinnedCount", "@outputRef": "NoteCount"}}))
    root.rules_settings = RulesSettings(permission_names="require")
    with pytest.raises(OperationWalkError, match=r'"pinnedCount".*declares no @permission.*"acme::notes\.pinnedCount"'):
        packages_of(root)


@pytest.mark.parametrize(
    ("name", "other", "message"),
    [
        ("import", None, r'operation "import" would be generated as the Python keyword "import"'),
        ("getService", None, r'operation "getService" would be generated as "get_service"'),
        ("post_message", None, r'operations "postMessage" and "post_message" are both generated as "post_message"'),
    ],
)
def test_an_operation_name_that_is_not_a_usable_python_name_is_refused(
    tmp_path: Path, name: str, other: str | None, message: str
) -> None:
    doc = _with_operation({"operation.query": {"name": name, "@outputRef": "NoteCount", "@public": True}})
    with pytest.raises(OperationWalkError, match=message):
        packages_of(_load(tmp_path, doc))


def test_a_literal_route_is_declared_before_the_variable_route_that_would_capture_it(tmp_path: Path) -> None:
    # renameNote is PUT /notes/{id}/title and comes first in the model; the literal route is added after it.
    doc = _with_operation({"operation.command": {
        "name": "retitlePinned", "@public": True,
        "children": [{"binding.rest": {"@method": "PUT", "@path": "/notes/pinned/title"}}],
    }})
    pkg = next(p for p in packages_of(_load(tmp_path, doc)) if any(o.name == "retitlePinned" for o in p.operations))
    names = [o.name for o in pkg.operations]
    assert names.index("renameNote") < names.index("retitlePinned")
    source = service_routes_generator().render(pkg)
    assert source.index('"/notes/pinned/title"') < source.index('"/notes/{path_id}/title"')


def test_a_model_with_no_operations_generates_nothing(tmp_path: Path) -> None:
    doc = copy.deepcopy(_OPERATIONS)
    doc["metadata.root"]["children"] = [c for c in doc["metadata.root"]["children"] if "api.operational" not in c]
    root = _load(tmp_path, doc)
    out = tmp_path / "out"
    result = run_gen(GenConfig(out_dir=str(out)), root, generators=[service_generator(), service_routes_generator()])
    assert not [p for p in out.rglob("*.py") if p.name != "__init__.py"], result


def test_the_generated_modules_name_the_service_and_its_protocols(tmp_path: Path) -> None:
    root = _load(tmp_path, _OPERATIONS)
    out = tmp_path / "out"
    run_gen(GenConfig(out_dir=str(out)), root,
            generators=[entity_model(), service_generator(), service_routes_generator()])
    service = (out / "notes_service.py").read_text()
    routes = (out / "notes_service_routes.py").read_text()
    for name in ("class NotesBodies(Protocol[A]):", "class NotesPolicy(Protocol[A]):",
                 "class NotesService(Generic[A]):", "NOTES_PERMISSIONS"):
        assert name in service
    assert 'self._check("notes.write", actor, key, input)' in service
    assert 'BodyContext(actor, key, ("title_unchanged",))' in service
    assert '@router.put("/notes/{path_id}/title")' in routes
    assert '@router.delete("/drafts", status_code=204)' in routes
    assert 'given = {**given, "noteId": path_id}' in routes


def test_regeneration_rewrites_no_unchanged_bytes(tmp_path: Path) -> None:
    root = _load(tmp_path, _OPERATIONS)
    out = tmp_path / "out"
    gens = [entity_model(), service_generator(), service_routes_generator()]
    run_gen(GenConfig(out_dir=str(out)), root, generators=gens)
    stamps = {p: p.stat().st_mtime_ns for p in out.rglob("*.py")}
    run_gen(GenConfig(out_dir=str(out)), root, generators=gens)
    assert {p: p.stat().st_mtime_ns for p in out.rglob("*.py")} == stamps


class _Emits:
    def __init__(self, name: str, content: str) -> None:
        self.name = name
        self._content = content

    def generate(self, ctx: Any) -> list[Any]:
        from metaobjects.codegen.generator import EmittedFile

        return [EmittedFile(path="_runtime/__init__.py", content=self._content)]


def test_identical_shared_runtime_files_collapse_and_conflicting_ones_are_refused(tmp_path: Path) -> None:
    # Owned generators each emit the shared `_runtime/` package: the same bytes are one file.
    root = _load(tmp_path, _OPERATIONS)
    out = tmp_path / "out"
    run_gen(GenConfig(out_dir=str(out)), root, generators=[_Emits("a", "# x\n"), _Emits("b", "# x\n")])
    assert (out / "_runtime" / "__init__.py").read_text() == "# x\n"
    with pytest.raises(ValueError, match="Output path collision"):
        run_gen(GenConfig(out_dir=str(tmp_path / "out2")), root,
                generators=[_Emits("a", "# x\n"), _Emits("b", "# y\n")])


def test_service_runtime_answers_401_without_actor_and_403_with_actor() -> None:
    from metaobjects.codegen.runtime.service_runtime import ServiceRefusal

    anon = ServiceRefusal.permission_denied(None)
    assert anon.status == 401
    assert anon.body == {"error": "unauthenticated"}
    identified = ServiceRefusal.permission_denied("ann")
    assert identified.status == 403
    assert identified.body == {"error": "forbidden"}


def test_service_emits_policy_for_routed_packages_under_api_guard_required(tmp_path: Path) -> None:
    from metaobjects.api_settings import GUARD_REQUIRED, ApiSettings

    doc = copy.deepcopy(_OPERATIONS)
    doc["metadata.root"]["children"] = [c for c in doc["metadata.root"]["children"] if "api.operational" not in c]
    root = _load(tmp_path, doc)
    root.api = ApiSettings(guard=GUARD_REQUIRED)
    out = tmp_path / "out"
    run_gen(GenConfig(out_dir=str(out)), root, generators=[service_generator()])
    service = (out / "notes_service.py").read_text()
    assert "class NotesPolicy(Protocol[A]):" in service
    assert "NOTES_PERMISSIONS" in service
    assert '"acme::notes.Note.list"' in service
    assert '"acme::notes.Note.delete"' in service
    assert "NotesBodies" not in service
    assert "NotesService" not in service


def test_service_combines_operations_and_crud_permissions_under_api_guard_required(tmp_path: Path) -> None:
    from metaobjects.api_settings import GUARD_REQUIRED, ApiSettings

    root = _load(tmp_path, _OPERATIONS)
    root.api = ApiSettings(guard=GUARD_REQUIRED)
    out = tmp_path / "out"
    run_gen(GenConfig(out_dir=str(out)), root, generators=[entity_model(), service_generator()])
    service = (out / "notes_service.py").read_text()
    assert "class NotesBodies(Protocol[A]):" in service
    assert "class NotesPolicy(Protocol[A]):" in service
    assert "class NotesService(Generic[A]):" in service
    assert "ServiceRefusal.permission_denied(actor)" in service
    assert '"messages.post"' in service
    assert '"notes.write"' in service
    assert '"acme::notes.Note.list"' in service
    assert '"acme::notes.Note.update"' in service


def test_derived_crud_permissions_are_exempt_from_require_permission_names(tmp_path: Path) -> None:
    """ADR-0066 Amendment 1 §2: derived CRUD names are exempt from ``rules.permissions.names: require``."""
    from metaobjects.api_settings import GUARD_REQUIRED, ApiSettings

    doc = copy.deepcopy(_OPERATIONS)
    doc["metadata.root"]["children"] = [c for c in doc["metadata.root"]["children"] if "api.operational" not in c]
    root = _load(tmp_path, doc)
    root.api = ApiSettings(guard=GUARD_REQUIRED)
    root.rules_settings = RulesSettings(permission_names="require")
    out = tmp_path / "out"
    run_gen(GenConfig(out_dir=str(out)), root, generators=[service_generator()])
    assert (out / "notes_service.py").is_file()
